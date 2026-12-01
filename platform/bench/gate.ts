/** The benchmark gate on meta-pull requests (TL-23). A meta-PR is one whose every changed file is under
 *  `factories/`. The gate benchmarks each factory it changes twice: before (the PR's merge-base) and after (its
 *  head). It compares each scorer's mean and blocks the PR when one regressed beyond the tolerance stated in RULES.
 *  Exports RULES, META_AGENT_BRANCH, metaChange, branchRule, unreachedRoles, compare, newFailures, formatComment and gate.
 *
 *  pnpm bench-gate <base-ref> <head-ref> --out <file> [--case <id>] [--max-usd <n>]
 *  pnpm bench-gate <base-ref> <head-ref> --classify [--branch <head-branch>]
 *
 *  Exits 0 when the PR passed or is not a meta-PR, and 1 when it is blocked or the benchmark could not run. The PR
 *  comment, when there is one, is written to --out. --case and --max-usd are as for `pnpm bench`; --max-usd applies
 *  to each benchmark run, so two per factory. --classify only prints `meta=true` or `meta=false`, so a workflow can
 *  skip preparing a runner for a PR that is not a meta-PR. With --branch it also applies branchRule, and exits 1 when a
 *  meta agent's branch is not a meta-PR. */
import { execFileSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { type Scorer, readScorers } from "../scorers/scorers";
import { type Result, bench, formatSummary } from "./bench";
import { type Case, ROLES, type Role, readCases } from "./cases";

/** Which way a measure improves, and how far its mean may move the other way, as a fraction of the before mean.
 *  `better: null` means the measure is shown but never blocks. These live here, not in a factory's scorer.md,
 *  because a meta-PR may change anything under factories/ and must not be able to loosen its own gate. */
export const RULES: Record<string, { better: "higher" | "lower" | null; tolerance: number }> = {
  // A case whose checks passed before must still pass.
  tests: { better: "higher", tolerance: 0 },
  // A case's `files` lists every path a correct patch may touch, so a patch outside them is out of scope, not noise.
  // All 43 recorded implement patches score 1 against them. On a mean over two or three runs, a tolerance wide enough
  // for one case's drift also passes a patch that leaves its files entirely (docs/notes/134-scope-gate-spread.md).
  scope: { better: "higher", tolerance: 0 },
  // An agent's cost moves between two runs of the same version, so a little more is allowed before it counts
  // (docs/notes/23-benchmark-gate.md).
  cost: { better: "lower", tolerance: 0.25 },
  // The judged measures (#130). Each tolerance is the drop of the benchmark mean between two runs with no change that
  // 99 in 100 resampled pairs of recorded answers stayed within, rounded up: 17.5% for decision, 10.5% for outcome
  // (docs/notes/130-outcome-scorer.md).
  decision: { better: "higher", tolerance: 0.2 },
  outcome: { better: "higher", tolerance: 0.15 },
  // Fewer is better on a diff the factory implemented, but not on a review-only case, whose diff holds known defects
  // (factories/code/scorers/findings/scorer.md).
  findings: { better: null, tolerance: 0 },
};

/** What a PR changes, as the gate sees it. */
export type Change =
  | { meta: false; reason: string }
  | {
      meta: true;
      mergeBase: string;
      head: string;
      /** Every file the PR changes. */
      files: string[];
      /** Factories present at both commits with a changed file: these are benchmarked. */
      factories: string[];
      /** Why each other changed factory is not benchmarked. */
      unbenched: string[];
    };

/** One scorer's comparison. Means are over the runs (a case and role) that both versions scored. */
export type Row = {
  scorer: string;
  measure: string;
  before: number | null;
  after: number | null;
  /** The bound `after` must stay within, or null when the scorer is not gated or compared no runs. */
  allowed: { op: ">=" | "<="; value: number } | null;
  compared: number;
  /** Runs, as `<case> <role>`, that this scorer scored before and not after. */
  lost: string[];
  regressed: boolean;
};

/** A benchmarked factory: its scorer rows, its newly failed runs, the roles the PR cannot reach, and each side's results. */
export type FactoryReport = { factory: string; rows: Row[]; failed: string[]; unreached: Role[]; before: Result[]; after: Result[] };

const blocks = (report: FactoryReport) => report.failed.length > 0 || report.rows.some((row) => row.regressed);

const git = (root: string, args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

const exists = (root: string, commit: string, path: string) => {
  try {
    execFileSync("git", ["cat-file", "-e", `${commit}:${path}`], { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/** Decides whether the change from a base to a head is a meta-PR, and which factories it changes.
 *
 *  Args:
 *    root: a checkout whose repository holds both refs.
 *    base: the branch the PR merges into.
 *    head: the PR's head.
 *  Returns: not a meta-PR, with why, or the merge-base, the head commit and the factories to benchmark.
 *  Raises: if either ref is unknown or they share no history, or a meta-PR adds a symbolic link or a submodule. */
export function metaChange(root: string, base: string, head: string): Change {
  const headSha = git(root, ["rev-parse", "--verify", `${head}^{commit}`]);
  const mergeBase = git(root, ["merge-base", base, headSha]);
  const files = git(root, ["diff", "--no-renames", "--name-only", mergeBase, headSha]).split("\n").filter(Boolean);
  if (files.length === 0) return { meta: false, reason: "it changes no files" };
  const outside = files.filter((file) => !file.startsWith("factories/"));
  if (outside.length > 0) return { meta: false, reason: `it changes files outside factories/, such as ${outside[0]}` };
  // A definition is read by run-issue.sh, which holds the API key, so a link could hand an agent any file on the
  // runner, such as /proc/self/environ. Each --raw line is `:<old mode> <new mode> <old> <new> <status>\t<path>`.
  for (const line of git(root, ["diff", "--no-renames", "--raw", mergeBase, headSha]).split("\n")) {
    const [meta, path] = line.split("\t");
    const mode = meta.split(" ")[1];
    if (mode === "120000" || mode === "160000") {
      throw new Error(`${path} is a ${mode === "120000" ? "symbolic link" : "submodule"}; a meta-PR may change only regular files`);
    }
  }
  const changed = [...new Set(files.map((file) => file.split("/")).filter((parts) => parts.length > 2).map((parts) => parts[1]))].sort();
  const factories: string[] = [];
  const unbenched: string[] = [];
  for (const name of changed) {
    const before = exists(root, mergeBase, `factories/${name}`);
    const after = exists(root, headSha, `factories/${name}`);
    if (before && after) factories.push(name);
    else if (after) unbenched.push(`factories/${name} is new, so there is no before to compare it with.`);
    else unbenched.push(`factories/${name} is removed, so there is no after to benchmark.`);
  }
  return { meta: true, mergeBase, head: headSha, files, factories, unbenched };
}

/** The branch run-issue.sh gives a meta agent's PR (TL-22): `factory/issue-<n>-meta-<stamp>-<suffix>`. */
export const META_AGENT_BRANCH = /^factory\/issue-\d+-meta-/;

/** The branch rule on meta agents (TL-22): a PR from a meta agent's branch must be a meta-PR, changing only files under
 *  factories/. The `benchmark` status is required on main, so a refused PR cannot merge, whoever pushed to the branch.
 *
 *  Args:
 *    branch: the PR's head branch.
 *    change: what it changes, from metaChange.
 *  Returns: why the PR is refused, or null when the rule allows it. */
export function branchRule(branch: string, change: Change): string | null {
  if (!META_AGENT_BRANCH.test(branch) || change.meta) return null;
  return `${branch} is a meta agent's branch, which may change only files under factories/, but ${change.reason}`;
}

/** The roles a change to a factory cannot reach: those before the first one it changes, in chain order. A run reads its
 *  own folder under agents/ and, from the rest of the factory, only skills/ (scripts/run-issue.sh). So a PR that changes
 *  only agents' folders leaves every earlier stage as it was, and a different result there is noise (#177).
 *
 *  Args:
 *    factory: the changed factory.
 *    files: every file the PR changes.
 *  Returns: the roles, none if a file of the factory is outside its roles' folders. */
export function unreachedRoles(factory: string, files: string[]): Role[] {
  const changed = files
    .filter((file) => file.startsWith(`factories/${factory}/`))
    .map((file) => ROLES.findIndex((role) => file.startsWith(`factories/${factory}/agents/${role}/`)));
  return ROLES.slice(0, Math.max(0, Math.min(...changed)));
}

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

/** Each scorer's scores, by run. */
function scoresOf(results: Result[], scorer: string): Map<string, number> {
  const scores = new Map<string, number>();
  for (const r of results) {
    for (const s of r.scores) if (s.scorer === scorer) scores.set(`${r.case} ${r.role}`, s.score);
  }
  return scores;
}

/** Compares two benchmark runs of one factory, scorer by scorer. A gated scorer regresses when its after mean is
 *  outside its allowed bound, or when a run it scored before was not scored after: a stage that stopped running,
 *  because an earlier stage failed or the budget ran out, would otherwise leave the mean looking no worse.
 *
 *  Args:
 *    scorers: the scorers both runs were graded by.
 *    before: the merge-base's results.
 *    after: the head's results.
 *  Returns: one row per scorer, in the scorers' order.
 *  Raises: if a scorer's measure has no entry in RULES, so that a new measure cannot pass ungated by omission. */
export function compare(scorers: Scorer[], before: Result[], after: Result[]): Row[] {
  return scorers.map(({ name, measure }) => {
    const rule = RULES[measure];
    if (!rule) throw new Error(`no tolerance is stated for the measure ${measure} (scorer ${name})`);
    const b = scoresOf(before, name);
    const a = scoresOf(after, name);
    const common = [...b.keys()].filter((key) => a.has(key));
    const lost = [...b.keys()].filter((key) => !a.has(key));
    const beforeMean = common.length ? mean(common.map((key) => b.get(key) as number)) : null;
    const afterMean = common.length ? mean(common.map((key) => a.get(key) as number)) : null;
    let allowed: Row["allowed"] = null;
    if (rule.better && beforeMean !== null) {
      allowed =
        rule.better === "higher"
          ? { op: ">=", value: beforeMean * (1 - rule.tolerance) }
          : { op: "<=", value: beforeMean * (1 + rule.tolerance) };
    }
    const outside =
      allowed !== null && afterMean !== null && (allowed.op === ">=" ? afterMean < allowed.value : afterMean > allowed.value);
    return {
      scorer: name,
      measure,
      before: beforeMean,
      after: afterMean,
      allowed,
      compared: common.length,
      lost,
      regressed: rule.better !== null && (outside || lost.length > 0),
    };
  });
}

/** Finds the runs that ended `failed` after but ran and did not fail before. A failed run still reports a cost, often
 *  0, and no other score, so no scorer sees it get worse. When an earlier stage fails, the lost-runs rule in compare
 *  catches it, but nothing runs after the last stage, so a broken review agent would otherwise pass.
 *
 *  Args:
 *    before: the merge-base's results.
 *    after: the head's results.
 *  Returns: the runs, as `<case> <role>`, in the after side's order. */
export function newFailures(before: Result[], after: Result[]): string[] {
  const key = (r: Result) => `${r.case} ${r.role}`;
  const ranAndDidNotFail = new Set(before.filter((r) => r.outcome !== "failed" && r.outcome !== "skipped").map(key));
  return after.filter((r) => r.outcome === "failed" && ranAndDidNotFail.has(key(r))).map(key);
}

const short = (sha: string) => sha.slice(0, 7);
// Three significant figures, so that a triage run's cost of a fraction of a cent and its bound do not round alike.
const figures = (n: number) => String(Number(n.toPrecision(3)));
const value = (n: number | null) => (n === null ? "-" : figures(n));

/** Formats the gate's PR comment: per factory, a table with each scorer's before and after, then every run.
 *
 *  Args:
 *    change: the meta-PR, from metaChange.
 *    reports: one per benchmarked factory.
 *  Returns: the comment's Markdown. Its first line marks it, so a later run edits it instead of adding another. */
export function formatComment(change: Extract<Change, { meta: true }>, reports: FactoryReport[]): string {
  const blocked = reports.some(blocks);
  const lines = [
    "<!-- bench-gate -->",
    `## Benchmark gate: ${blocked ? "blocked" : "passed"}`,
    "",
    `Each factory this PR changes was benchmarked before, at the merge-base \`${short(change.mergeBase)}\`, and after, at the head \`${short(change.head)}\`. Both were graded by the same scorers, the base branch's. A scorer's mean is taken over the runs both versions scored. It regresses when its after is outside the allowed bound, or when a run it scored before was not scored after. A run that failed after but not before also blocks. The tolerances are in \`platform/bench/gate.ts\`.`,
  ];
  for (const report of reports) {
    lines.push(
      "",
      `### factories/${report.factory}: ${blocks(report) ? "blocked" : "passed"}`,
      "",
      "| Scorer | Before | After | Allowed | Runs | Verdict |",
      "| --- | --- | --- | --- | --- | --- |",
      ...report.rows.map((row) => {
        const allowed = row.allowed ? `${row.allowed.op === ">=" ? "≥" : "≤"} ${figures(row.allowed.value)}` : "-";
        const runs = row.lost.length ? `${row.compared}, ${row.lost.length} lost` : String(row.compared);
        let verdict = row.compared === 0 && !row.regressed ? "no runs" : "ok";
        if (!RULES[row.measure].better) verdict = "not gated";
        if (row.regressed) verdict = "**regressed**";
        return `| ${row.scorer} | ${value(row.before)} | ${value(row.after)} | ${allowed} | ${runs} | ${verdict} |`;
      }),
    );
    const lost = report.rows.filter((row) => row.regressed && row.lost.length);
    if (lost.length) {
      lines.push("", ...lost.map((row) => `- ${row.scorer} scored these before but not after: ${row.lost.join(", ")}.`));
    }
    if (report.failed.length) lines.push("", `- **Failed after but not before:** ${report.failed.join(", ")}.`);
    if (report.unreached.length) {
      lines.push("", `The PR changes only later agents, so ${report.unreached.join(" and ")} ran once, before, and after starts from those results.`);
    }
    lines.push(
      "",
      "<details><summary>Every run</summary>",
      "",
      "Before:",
      "",
      "```",
      formatSummary(report.before),
      "```",
      "",
      "After:",
      "",
      "```",
      formatSummary(report.after),
      "```",
      "",
      "</details>",
    );
  }
  if (change.factories.length === 0) lines.push("", "No factory definition changed, so nothing was benchmarked.");
  if (change.unbenched.length) lines.push("", ...change.unbenched.map((note) => `- Not benchmarked: ${note}`));
  return `${lines.join("\n")}\n`;
}

/** Runs the gate on a PR: classifies its change, benchmarks each changed factory before and after, and compares.
 *
 *  Args:
 *    root: this checkout, which supplies the cases, the scorers and the repository holding both refs.
 *    base: the branch the PR merges into.
 *    head: the PR's head.
 *    cases: the cases to replay.
 *    maxUsd: the budget of each benchmark run.
 *    run: the benchmark; a test passes a stand-in.
 *  Returns: whether the PR is blocked, its comment (null for a PR that is not a meta-PR), and a one-line summary.
 *  Raises: as metaChange, compare and the benchmark do. */
export async function gate(
  root: string,
  base: string,
  head: string,
  cases: Case[],
  maxUsd: number,
  run: typeof bench = bench,
): Promise<{ blocked: boolean; comment: string | null; summary: string }> {
  const change = metaChange(root, base, head);
  if (!change.meta) return { blocked: false, comment: null, summary: `not a meta-PR: ${change.reason}` };
  const reports: FactoryReport[] = [];
  for (const factory of change.factories) {
    const scorers = readScorers(join(root, "factories", factory, "scorers"));
    const before = await run(root, factory, change.mergeBase, cases, maxUsd);
    const unreached = unreachedRoles(factory, change.files);
    const after = await run(root, factory, change.head, cases, maxUsd, before.filter((r) => unreached.some((role) => role === r.role)));
    reports.push({ factory, rows: compare(scorers, before, after), failed: newFailures(before, after), unreached, before, after });
  }
  const reasons = reports.flatMap((r) => [
    ...r.rows.filter((row) => row.regressed).map((row) => `factories/${r.factory} ${row.scorer} regressed`),
    ...r.failed.map((run) => `factories/${r.factory} ${run} failed`),
  ]);
  return {
    blocked: reasons.length > 0,
    comment: formatComment(change, reports),
    summary: reasons.length ? `blocked: ${reasons.join(", ")}` : "passed",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      classify: { type: "boolean" },
      branch: { type: "string" },
      case: { type: "string" },
      "max-usd": { type: "string", default: "10" },
    },
  });
  const maxUsd = Number(values["max-usd"]);
  if (positionals.length !== 2 || !(values.out || values.classify) || !(maxUsd > 0)) {
    console.error("usage: pnpm bench-gate <base-ref> <head-ref> (--out <file> [--case <id>] [--max-usd <n>] | --classify [--branch <name>])");
    process.exit(2);
  }
  const root = process.cwd();
  if (values.classify) {
    const change = metaChange(root, positionals[0], positionals[1]);
    console.log(`meta=${change.meta}`);
    if (!change.meta) console.error(`bench-gate: not a meta-PR: ${change.reason}`);
    const refused = values.branch === undefined ? null : branchRule(values.branch, change);
    if (refused) console.error(`bench-gate: refused: ${refused}`);
    process.exit(refused ? 1 : 0);
  }
  const out = values.out as string;
  const cases = readCases(join(root, "benchmark")).filter(
    (c) => values.case === undefined || c.id === values.case || String(c.issue) === values.case,
  );
  try {
    if (cases.length === 0) throw new Error(values.case ? `no benchmark case ${values.case}` : "no cases under benchmark/");
    const result = await gate(root, positionals[0], positionals[1], cases, maxUsd);
    writeFileSync(out, result.comment ?? "");
    console.error(`bench-gate: ${result.summary}`);
    process.exit(result.blocked ? 1 : 0);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeFileSync(out, `<!-- bench-gate -->\n## Benchmark gate: could not run\n\n${message}\n`);
    console.error(`bench-gate: ${message}`);
    process.exit(1);
  }
}
