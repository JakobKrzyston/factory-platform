/** The replay harness (TL-15): replays every benchmark case through one factory version, checked out at a git
 *  ref in a clone of its own, scores each result with this checkout's scorers (TL-16), and prints a summary table.
 *  Each run is a row in the run log marked benchmark, and each score a row in `scores`. Exports bench and
 *  formatSummary.
 *
 *  pnpm bench <factory> <git-ref> [--case <id>] [--max-usd <n>]
 *
 *  --case runs one case: its directory name under benchmark/, or its issue number. --max-usd (default 10) stops
 *  starting runs once the benchmark has spent that much; a run can overshoot it by up to its role's budget_usd. */
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

import { openRunLog } from "../runlog/runlog";
import { type Score, formatScore, missingKeys, readScorers, saveScores, scoreResult } from "../scorers/scorers";
import { type Case, readCases } from "./cases";

/** One stage of one case: how its run ended, from its run log row, and what the scorers made of it. */
export type Result = {
  case: string;
  role: string;
  outcome: string;
  checks_passed: boolean | null;
  cost_usd: number | null;
  wall_seconds: number | null;
  scores: Score[];
  /** What a stage that ended `done` hands the next one: its text, or the path of implement's patch. */
  output?: string;
};

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// run-issue.sh's review role finds the spec by this first line.
const SPEC_MARKER = "<!-- factory:spec -->";

/** The head commit of a case's merged PR: the second parent of its merge commit, found locally so a replay
 *  never asks GitHub. */
function prHead(root: string, c: Case): string {
  const merge = git(root, ["log", "--all", "--merges", "--format=%P", `--grep=^Merge pull request #${c.pr} from`]);
  const head = merge.split("\n")[0].split(" ")[1];
  if (!head) throw new Error(`${c.id}: no merge commit for PR #${c.pr}`);
  return head;
}

/** Replays cases through the factory at a ref, one stage at a time, handing each stage's output to the next as
 *  the queue would through GitHub: the triage note and the spec as comments, the implement run's patch as the
 *  PR the reviewer reviews. A review with no implement stage before it reviews the case's merged PR, from
 *  base_sha to the PR's head, and one with no spec stage before it takes the issue as its spec. A stage that
 *  does not end `done` ends its case. Each run is scored by the scorers under this checkout's
 *  `factories/<factory>/scorers/`, not the ref's, so that two refs are graded by the same scorers.
 *
 *  Args:
 *    root: this checkout. Its benchmark/ holds the cases, its repository supplies both the ref and each case's
 *      base_sha, and its .runlog/ receives the run directories and, without DATABASE_URL, the rows.
 *    factory: the directory under factories/ at the ref.
 *    ref: any git ref or commit; the run log records the commit as factory_sha.
 *    cases: the cases to replay.
 *    maxUsd: no run starts once the runs so far cost this much; the rest are `skipped`.
 *    reuse: results of another ref's benchmark to use as they are, instead of running those stages again (#177).
 *  Returns: one result per stage that ran, was reused or was skipped.
 *  Raises: if the ref is unknown, its run-issue.sh cannot replay, or it has no such factory, or a review-only
 *  case's PR has no merge commit in the repository. */
export async function bench(root: string, factory: string, ref: string, cases: Case[], maxUsd: number, reuse: Result[] = []): Promise<Result[]> {
  const sha = git(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  const source = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const repo = git(root, ["remote", "get-url", "origin"]).match(/github\.com[:/](.+?)(\.git)?$/)?.[1];
  if (!repo) throw new Error("origin is not a GitHub repository");
  const base = git(root, ["rev-parse", "--abbrev-ref", "origin/HEAD"]).replace(/^origin\//, "");
  const scorers = readScorers(join(root, "factories", factory, "scorers"));
  const missing = missingKeys(scorers);
  if (missing.length) throw new Error(`the scorers' judges need ${missing.join(" and ")} (see .env.example)`);

  // The clone below goes under this checkout, so under the home directory the agents' sandbox denies: it holds
  // benchmark/, with each case's expected outcome, and history past every case's base.
  if (!root.startsWith(`${homedir()}/`)) throw new Error(`run pnpm bench from a checkout under ${homedir()}`);
  mkdirSync(join(root, ".runlog"), { recursive: true });
  const work = mkdtempSync(join(root, ".runlog", "bench-"));
  const factoryDir = join(work, "factory");
  const runlogLink = join(factoryDir, ".runlog");
  try {
    git(work, ["clone", "--quiet", "--no-checkout", source, factoryDir]);
    git(factoryDir, ["switch", "--quiet", "--detach", sha]);
    // A version from before replay existed would fetch the live issue and publish its PR and comments.
    const script = join(factoryDir, "scripts/run-issue.sh");
    if (!existsSync(script) || !readFileSync(script, "utf8").includes("REPLAY")) {
      throw new Error(`${ref} has no replay mode in scripts/run-issue.sh, so it cannot be benchmarked`);
    }
    if (!existsSync(join(factoryDir, "factories", factory))) throw new Error(`${ref} has no factories/${factory}/`);
    // Run directories and SQLite rows land in this checkout's .runlog/, not in the clone deleted below.
    symlinkSync(join(root, ".runlog"), runlogLink);
    execFileSync("pnpm", ["install", "--frozen-lockfile", "--silent"], { cwd: factoryDir, stdio: "inherit" });

    const db = await openRunLog();
    const results: Result[] = [];
    let spent = 0;
    try {
      for (const c of cases) {
        const comments: { user: { login: string }; body: string }[] = [];
        let patch = "";
        const login = process.env.FACTORY_BOT || "factory";
        // The bodies the factory workflow posts, without their run log links.
        const handOn = (role: string, output: string) => {
          if (role === "triage") comments.push({ user: { login }, body: `**Triage**\n\n${output}` });
          if (role === "spec") comments.push({ user: { login }, body: output });
          if (role === "implement") patch = output;
        };
        for (const role of c.stages) {
          const reused = reuse.find((r) => r.case === c.id && r.role === role);
          if (reused) {
            results.push(reused);
            // It ended its case there too.
            if (reused.output === undefined) break;
            handOn(role, reused.output);
            continue;
          }
          if (spent >= maxUsd) {
            results.push({ case: c.id, role, outcome: "skipped", checks_passed: null, cost_usd: null, wall_seconds: null, scores: [] });
            continue;
          }
          if (role === "review" && !comments.some((comment) => comment.body.startsWith(SPEC_MARKER))) {
            comments.push({ user: { login }, body: `${SPEC_MARKER}\n\n# ${c.title}\n\n${c.body}` });
          }
          if (role === "review" && !patch) {
            patch = join(work, `${c.id}-pr.patch`);
            writeFileSync(patch, execFileSync("git", ["diff", "--binary", c.base_sha, prHead(root, c)], { cwd: root }));
          }
          const replay = join(work, `${c.id}-${role}.json`);
          writeFileSync(replay, JSON.stringify({ source, base, base_sha: c.base_sha, title: c.title, body: c.body, comments, patch }));
          const id = randomUUID();
          const run = spawnSync("bash", [script, role, `https://github.com/${repo}/issues/${c.issue}`], {
            env: { ...process.env, FACTORY: factory, REPLAY: replay, RUN_LOG_ID: id },
            stdio: ["ignore", "pipe", "inherit"],
            encoding: "utf8",
          });
          const [row] = await db.query(
            "SELECT status, checks_passed, cost_usd, wall_seconds, review_findings FROM runs WHERE id = ?",
            [id],
          );
          // SQLite returns booleans as 1/0, Postgres numerics as strings.
          const known = (v: unknown) => v !== null && v !== undefined;
          const result: Result = {
            case: c.id,
            role,
            // No row: the script stopped before it could insert one.
            outcome: (row?.status as string) ?? "failed",
            checks_passed: known(row?.checks_passed) ? Boolean(row.checks_passed) : null,
            cost_usd: known(row?.cost_usd) ? Number(row.cost_usd) : null,
            wall_seconds: known(row?.wall_seconds) ? Number(row.wall_seconds) : null,
            scores: [],
          };
          const out = run.stdout.trim();
          // What the judges grade. Exit 3 is a question; a replayed review prints the path of its review.md.
          let answer: string | null = null;
          if (run.status === 3) answer = `QUESTION: ${out}`;
          else if (run.status === 0 && role === "review") answer = readFileSync(out, "utf8");
          else if (run.status === 0 && role !== "implement") answer = out;
          // A run with no row has nothing to store its scores with.
          if (row) {
            result.scores = await scoreResult(scorers, {
              case: c,
              role,
              outcome: result.outcome,
              cost_usd: result.cost_usd,
              wall_seconds: result.wall_seconds,
              review_findings: known(row.review_findings) ? Number(row.review_findings) : null,
              patch: role === "implement" && run.status === 0 ? out : null,
              answer,
              source,
            });
            await saveScores(db, id, result.scores);
          }
          results.push(result);
          spent += result.cost_usd ?? 0;
          if (run.status !== 0) break;
          // The patch's real path, since the link it was printed through is removed with the clone.
          result.output = role === "implement" ? realpathSync(out) : out;
          handOn(role, result.output);
        }
      }
    } finally {
      await db.close();
    }
    return results;
  } finally {
    // Unlinked first, so removing the clone cannot reach this checkout's run log.
    if (existsSync(runlogLink)) unlinkSync(runlogLink);
    rmSync(work, { recursive: true, force: true });
  }
}

/** Formats results as an aligned text table, with a total. Each score is `<scorer> <score>`.
 *  Args: results: from bench.
 *  Returns: the table, one line per result. */
export function formatSummary(results: Result[]): string {
  const rows = results.map((r) => [
    r.case,
    r.role,
    r.outcome,
    r.checks_passed === null ? "-" : r.checks_passed ? "passed" : "failed",
    r.cost_usd === null ? "-" : `$${r.cost_usd.toFixed(2)}`,
    r.wall_seconds === null ? "-" : `${r.wall_seconds}s`,
    r.scores.map((s) => `${s.scorer} ${formatScore(s.score)}`).join(", ") || "-",
  ]);
  const total = results.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0);
  const wall = results.reduce((sum, r) => sum + (r.wall_seconds ?? 0), 0);
  const table = [
    ["case", "role", "outcome", "checks", "cost", "wall time", "scores"],
    ...rows,
    ["total", "", "", "", `$${total.toFixed(2)}`, `${wall}s`, ""],
  ];
  const widths = table[0].map((_, i) => Math.max(...table.map((row) => row[i].length)));
  return table.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd()).join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { case: { type: "string" }, "max-usd": { type: "string", default: "10" } },
  });
  const maxUsd = Number(values["max-usd"]);
  if (positionals.length !== 2 || !(maxUsd > 0)) {
    console.error("usage: pnpm bench <factory> <git-ref> [--case <id>] [--max-usd <n>]");
    process.exit(2);
  }
  const [factory, ref] = positionals;
  const root = process.cwd();
  const cases = readCases(join(root, "benchmark")).filter(
    (c) => values.case === undefined || c.id === values.case || String(c.issue) === values.case,
  );
  if (cases.length === 0) {
    console.error(values.case ? `no benchmark case ${values.case}` : "no cases under benchmark/");
    process.exit(1);
  }
  try {
    console.log(formatSummary(await bench(root, factory, ref, cases, maxUsd)));
  } catch (error) {
    console.error(`bench: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
