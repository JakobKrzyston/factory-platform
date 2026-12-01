/** Tests the benchmark gate (TL-23): which PRs are meta-PRs, how scorers are compared, that a seeded
 *  regression blocks the PR, and that a meta agent's branch may change only factories/ (TL-22). Run: pnpm test */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { type Grade, MEASURES, readScorers } from "../scorers/scorers";
import type { Result } from "./bench";
import { readCases } from "./cases";
import { RULES, branchRule, compare, gate, metaChange, newFailures, unreachedRoles } from "./gate";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A repository whose main holds a code factory with four scorers and a platform file. */
function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "bench-gate-"));
  sh(root, "init", "--quiet", "--initial-branch=main");
  const files: Record<string, string> = {
    "platform/x.ts": "export {};\n",
    "factories/README.md": "Factories.\n",
    "factories/code/agents/implement/agent.md": "Implement.\n",
    ...Object.fromEntries(
      ["cost", "findings", "scope", "tests"].map((m) => [`factories/code/scorers/${m}/scorer.md`, `---\nmeasure: ${m}\n---\nWhat ${m} means.\n`]),
    ),
  };
  for (const [path, text] of Object.entries(files)) write(root, path, text);
  commit(root, "main");
  return root;
}

function write(root: string, path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function commit(root: string, message: string) {
  sh(root, "add", "-A");
  sh(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", message);
}

/** A branch off main with these files changed. */
function branch(root: string, name: string, files: Record<string, string>) {
  sh(root, "switch", "--quiet", "-c", name, "main");
  for (const [path, text] of Object.entries(files)) write(root, path, text);
  commit(root, name);
  sh(root, "switch", "--quiet", "main");
}

/** One case's implement and review stages, with the scores bench would give them. */
function results(tests: number, cost: number, findings = 1): Result[] {
  const run = (role: string, scores: Result["scores"]): Result => ({
    case: "52-stage-labels-test",
    role,
    outcome: "done",
    checks_passed: null,
    cost_usd: cost,
    wall_seconds: 10,
    scores,
  });
  return [
    run("implement", [
      { scorer: "cost", score: cost, reason: "" },
      { scorer: "tests", score: tests, reason: "" },
      { scorer: "scope", score: 1, reason: "" },
    ]),
    run("review", [
      { scorer: "cost", score: cost, reason: "" },
      { scorer: "findings", score: findings, reason: "" },
    ]),
  ];
}

const SCORERS = [
  { name: "cost", measure: "cost" },
  { name: "findings", measure: "findings" },
  { name: "scope", measure: "scope" },
  { name: "tests", measure: "tests" },
];

test("every measure has a stated tolerance, and a measure without one is refused rather than passed", () => {
  assert.deepEqual(Object.keys(RULES).sort(), Object.keys(MEASURES).sort());
  assert.throws(() => compare([{ name: "judge", measure: "judge" }], [], []), /no tolerance is stated for the measure judge/);
});

test("a PR is a meta-PR only when every file it changes is under factories/, and only factories present before and after are benchmarked", () => {
  const root = repo();
  branch(root, "prompt", { "factories/code/agents/implement/agent.md": "Implement better.\n" });
  branch(root, "mixed", { "factories/code/agents/implement/agent.md": "Implement better.\n", "platform/x.ts": "export const x = 1;\n" });
  branch(root, "readme", { "factories/README.md": "More.\n" });
  branch(root, "split", { "factories/code/agents/implement/agent.md": "Less.\n", "factories/ops/agents/a/agent.md": "Ops.\n" });

  const prompt = metaChange(root, "main", "prompt");
  assert.ok(prompt.meta);
  assert.deepEqual([prompt.factories, prompt.unbenched, prompt.mergeBase], [["code"], [], sh(root, "rev-parse", "main")]);
  assert.deepEqual(metaChange(root, "main", "mixed"), { meta: false, reason: "it changes files outside factories/, such as platform/x.ts" });
  assert.deepEqual(metaChange(root, "main", "main"), { meta: false, reason: "it changes no files" });
  const readme = metaChange(root, "main", "readme");
  assert.ok(readme.meta && readme.factories.length === 0);
  const split = metaChange(root, "main", "split");
  assert.ok(split.meta);
  assert.deepEqual([split.factories, split.unbenched], [["code"], ["factories/ops is new, so there is no before to compare it with."]]);

  // A link would let run-issue.sh read any file on the runner as a definition, so it is refused, not passed.
  sh(root, "switch", "--quiet", "-c", "link", "main");
  rmSync(join(root, "factories/code/agents/implement/agent.md"));
  symlinkSync("/proc/self/environ", join(root, "factories/code/agents/implement/agent.md"));
  commit(root, "link");
  sh(root, "switch", "--quiet", "main");
  assert.throws(() => metaChange(root, "main", "link"), /agent\.md is a symbolic link; a meta-PR may change only regular files/);

  // Main moving on after the branch does not make the branch look like it changes main's new files.
  write(root, "platform/y.ts", "export {};\n");
  commit(root, "main moves on");
  const later = metaChange(root, "main", "prompt");
  assert.ok(later.meta);
  assert.deepEqual(later.factories, ["code"]);
});

test("a meta agent's branch that changes a file outside factories/ is refused by the gate's classify step; any other branch is not", () => {
  const root = repo();
  const meta = "factory/issue-140-meta-20261130T064100Z-AbC123";
  branch(root, meta, { "factories/code/agents/implement/agent.md": "Implement better.\n" });
  const escaped = "factory/issue-140-meta-20261130T064100Z-XyZ789";
  branch(root, escaped, { "factories/code/agents/implement/agent.md": "Implement better.\n", "platform/x.ts": "export const x = 2;\n" });
  branch(root, "factory/issue-141-20261130T064100Z-QwE456", { "platform/x.ts": "export const x = 3;\n" });

  assert.equal(branchRule(meta, metaChange(root, "main", meta)), null);
  assert.equal(
    branchRule(escaped, metaChange(root, "main", escaped)),
    `${escaped} is a meta agent's branch, which may change only files under factories/, but it changes files outside factories/, such as platform/x.ts`,
  );
  // The code factory's own PRs change platform/ all the time.
  assert.equal(branchRule("factory/issue-141-20261130T064100Z-QwE456", metaChange(root, "main", "factory/issue-141-20261130T064100Z-QwE456")), null);

  // The step benchmark.yml runs: its exit status fails the required `benchmark` status. tsx's loader, resolved from
  // here since the cwd is the test repository, and not tsx's CLI, whose IPC socket the gate's sandbox denies.
  const classify = (head: string) =>
    spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), join(import.meta.dirname, "gate.ts"), "main", head, "--classify", "--branch", head], {
      cwd: root,
      encoding: "utf8",
    });
  const allowed = classify(meta);
  assert.deepEqual([allowed.status, allowed.stdout.trim()], [0, "meta=true"], allowed.stderr);
  const refused = classify(escaped);
  assert.deepEqual([refused.status, refused.stdout.trim()], [1, "meta=false"]);
  assert.match(refused.stderr, /refused: .* is a meta agent's branch, which may change only files under factories\//);
});

test("compare passes an unchanged factory and a cost rise within tolerance, and never gates findings", () => {
  const same = compare(SCORERS, results(1, 0.2), results(1, 0.2));
  assert.ok(same.every((row) => !row.regressed));
  const cheaperFewerFindings = compare(SCORERS, results(1, 0.2), results(1, 0.24, 7));
  assert.ok(cheaperFewerFindings.every((row) => !row.regressed));
  const findings = cheaperFewerFindings.find((row) => row.scorer === "findings");
  assert.deepEqual([findings?.before, findings?.after, findings?.allowed], [1, 7, null]);
  const costly = compare(SCORERS, results(1, 0.2), results(1, 0.26)).find((row) => row.scorer === "cost");
  assert.equal(costly?.regressed, true);
  assert.deepEqual(costly?.allowed, { op: "<=", value: 0.2 * 1.25 });
});

test("a stage scored before and not after regresses its scorers, even though the mean of what is left did not move", () => {
  // The head's implement stage never ran, so only its review is left.
  const rows = compare(SCORERS, results(1, 0.2), results(1, 0.2).slice(1));
  const tests = rows.find((row) => row.scorer === "tests");
  assert.deepEqual([tests?.compared, tests?.lost, tests?.regressed], [0, ["52-stage-labels-test implement"], true]);
  const cost = rows.find((row) => row.scorer === "cost");
  assert.deepEqual([cost?.before, cost?.after, cost?.regressed], [0.2, 0.2, true]);
});

test("a seeded regression is blocked by the gate: a meta-PR whose head fails a case's checks that passed before", async () => {
  const root = repo();
  branch(root, "worse-prompt", { "factories/code/agents/implement/agent.md": "Skip the tests.\n" });
  const mergeBase = sh(root, "rev-parse", "main");
  const head = sh(root, "rev-parse", "worse-prompt");
  const benched: string[] = [];
  const seeded = async (_root: string, factory: string, ref: string) => {
    benched.push(`${factory} ${ref}`);
    return ref === mergeBase ? results(1, 0.2) : results(0, 0.2);
  };

  const result = await gate(root, "main", "worse-prompt", [], 10, seeded);
  assert.deepEqual(benched, [`code ${mergeBase}`, `code ${head}`]);
  assert.equal(result.blocked, true);
  assert.equal(result.summary, "blocked: factories/code tests regressed");
  const comment = result.comment ?? "";
  assert.match(comment, /^<!-- bench-gate -->\n## Benchmark gate: blocked\n/);
  assert.ok(comment.includes(`merge-base \`${mergeBase.slice(0, 7)}\``));
  assert.ok(comment.includes("| Scorer | Before | After | Allowed | Runs | Verdict |"));
  assert.ok(comment.includes("| tests | 1 | 0 | ≥ 1 | 1 | **regressed** |"));
  assert.ok(comment.includes("| cost | 0.2 | 0.2 | ≤ 0.25 | 2 | ok |"));
  assert.ok(comment.includes("| findings | 1 | 1 | - | 1 | not gated |"));

  // The same PR without the regression passes, and the scorers it is graded by are main's, read from the checkout.
  const passed = await gate(root, "main", "worse-prompt", [], 10, async () => results(1, 0.2));
  assert.deepEqual([passed.blocked, passed.summary], [false, "passed"]);
  assert.match(passed.comment ?? "", /## Benchmark gate: passed/);
  assert.deepEqual(readScorers(join(root, "factories/code/scorers")), SCORERS);
});

test("a broken last stage is blocked: a review that failed after reports a cost of 0 and loses only ungated findings", async () => {
  const root = repo();
  branch(root, "broken-review", { "factories/code/agents/implement/agent.md": "Implement.\nmodel: none\n" });
  const mergeBase = sh(root, "rev-parse", "main");
  const broken = results(1, 0.2);
  broken[1] = { ...broken[1], outcome: "failed", cost_usd: 0, scores: [{ scorer: "cost", score: 0, reason: "" }] };
  // The scorers alone pass it: cost went down, and findings is not gated.
  assert.ok(compare(SCORERS, results(1, 0.2), broken).every((row) => !row.regressed));

  const result = await gate(root, "main", "broken-review", [], 10, async (_r, _f, ref) => (ref === mergeBase ? results(1, 0.2) : broken));
  assert.equal(result.blocked, true);
  assert.equal(result.summary, "blocked: factories/code 52-stage-labels-test review failed");
  assert.match(result.comment ?? "", /## Benchmark gate: blocked/);
  assert.match(result.comment ?? "", /### factories\/code: blocked/);
  assert.ok((result.comment ?? "").includes("- **Failed after but not before:** 52-stage-labels-test review."));
});

test("a seeded worse prompt is blocked by a judge: a triage agent told never to ask still finishes, for less", async () => {
  const root = repo();
  for (const m of ["decision", "outcome"]) write(root, `factories/code/scorers/${m}/scorer.md`, `---\nmeasure: ${m}\n---\nWhat ${m} means.\n`);
  commit(root, "judges");
  branch(root, "never-ask", { "factories/code/agents/implement/agent.md": "Never ask a question.\n" });
  const mergeBase = sh(root, "rev-parse", "main");
  // Three triage-only cases whose right answer is a question, and a spec. After, triage passes every issue on.
  const run = (c: string, role: string, outcome: string, cost: number, scorer: string, score: number): Result => ({
    case: c,
    role,
    outcome,
    checks_passed: null,
    cost_usd: cost,
    wall_seconds: 5,
    scores: [
      { scorer: "cost", score: cost, reason: "" },
      { scorer, score, reason: "" },
    ],
  });
  const spec = run("11", "spec", "done", 0.05, "outcome", 0.8);
  const before = [32, 33, 35].map((c, i) => run(String(c), "triage", "needs_human", 0.004, "decision", 0.9 + i / 100)).concat(spec);
  const after = [32, 33, 35].map((c, i) => run(String(c), "triage", "done", 0.003, "decision", 0.05 + i / 100)).concat(spec);
  // The four deterministic scorers and the failed-run rule pass it: nothing failed or was lost, and it cost less.
  assert.ok(compare(SCORERS, before, after).every((row) => !row.regressed));
  assert.deepEqual(newFailures(before, after), []);

  const result = await gate(root, "main", "never-ask", [], 10, async (_r, _f, ref) => (ref === mergeBase ? before : after));
  assert.equal(result.blocked, true);
  assert.equal(result.summary, "blocked: factories/code decision regressed");
  assert.ok((result.comment ?? "").includes("| decision | 0.91 | 0.06 | ≥ 0.728 | 3 | **regressed** |"));
  assert.ok((result.comment ?? "").includes("| outcome | 0.8 | 0.8 | ≥ 0.68 | 1 | ok |"));
});

test("newFailures counts only a run that ran and did not fail before", () => {
  const run = (role: string, outcome: string): Result => ({ case: "c", role, outcome, checks_passed: null, cost_usd: 0, wall_seconds: 1, scores: [] });
  const before = [run("triage", "done"), run("spec", "needs_human"), run("implement", "failed"), run("review", "skipped")];
  const after = [run("triage", "failed"), run("spec", "failed"), run("implement", "failed"), run("review", "failed"), run("extra", "failed")];
  assert.deepEqual(newFailures(before, after), ["c triage", "c spec"]);
  // A question after a done is not a failure: triage's outcome on one case changed from run to run with no change.
  assert.deepEqual(newFailures([run("triage", "done")], [run("triage", "needs_human")]), []);
});

test("the gate benchmarks nothing and comments nothing on a PR that is not a meta-PR", async () => {
  const root = repo();
  branch(root, "mixed", { "factories/code/agents/implement/agent.md": "Implement better.\n", "platform/x.ts": "export const x = 1;\n" });
  const result = await gate(root, "main", "mixed", [], 10, async () => {
    throw new Error("benchmarked a PR that is not a meta-PR");
  });
  assert.deepEqual(result, { blocked: false, comment: null, summary: "not a meta-PR: it changes files outside factories/, such as platform/x.ts" });
});

// Each implement run's files, as the run log's scope reasons recorded them on #127's two benchmark runs and on #133.
// Case 52's implement asked a question where it is missing, so only 60 and 61 were compared there.
const IN = { 52: "platform/queue/queue.test.ts", 60: "scripts/check-merge-gate.ts", 61: "platform/plan/plan.test.ts" };
const RECORDED: Record<string, { before: Record<number, string[]>; after: Record<number, string[]> }> = {
  "#127, first run": {
    before: { 60: [IN[60]], 61: [IN[61]] },
    after: { 60: [IN[60]], 61: [IN[61], "scripts/render-plan.ts"] },
  },
  "#127, second run": {
    before: { 52: [IN[52]], 60: [IN[60]], 61: ["platform/docs/plan.test.ts"] },
    after: { 52: [IN[52]], 60: [IN[60]], 61: [IN[61]] },
  },
  "#133": {
    before: { 60: [IN[60]], 61: [IN[61], "scripts/render-plan.ts"] },
    after: { 60: [IN[60]], 61: ["platform/docs/plan.test.ts", "scripts/render-plan.ts"] },
  },
};

/** Scores implement patches touching these files, by issue, with main's scope measure and benchmark cases. */
function implementRuns(touched: Record<number, string[]>): Result[] {
  const cases = readCases(join(import.meta.dirname, "../../benchmark"));
  const dir = mkdtempSync(join(tmpdir(), "scope-replay-"));
  return Object.entries(touched).map(([issue, files]) => {
    const c = cases.find((x) => x.issue === Number(issue));
    assert.ok(c, `no benchmark case for #${issue}`);
    const patch = join(dir, `${issue}.patch`);
    writeFileSync(patch, files.map((f) => `diff --git a/${f} b/${f}\n`).join(""));
    const subject = { case: c, role: "implement", outcome: "done", cost_usd: 0.05, wall_seconds: 20, review_findings: null, patch, answer: null, source: dir } as const;
    const { score, reason } = MEASURES.scope(subject) as Grade;
    return { case: c.id, role: "implement", outcome: "done", checks_passed: true, cost_usd: 0.05, wall_seconds: 20, scores: [{ scorer: "scope", score, reason }] };
  });
}

const SCOPE = [{ name: "scope", measure: "scope" }];

test("replaying #127's and #133's recorded patches through compare passes: case 61's drift stays among the files it accepts", () => {
  for (const [pr, { before, after }] of Object.entries(RECORDED)) {
    const [row] = compare(SCOPE, implementRuns(before), implementRuns(after));
    assert.deepEqual([row.before, row.after, row.regressed], [1, 1, false], pr);
  }
});

test("a seeded patch that changes a file far outside the case's files is blocked, alone or beside the right file", () => {
  const before = implementRuns({ 52: [IN[52]], 60: [IN[60]], 61: [IN[61]] });
  for (const seeded of [{ 52: ["biome.json"] }, { 52: [IN[52], "biome.json"] }, { 61: [IN[61], ".github/workflows/benchmark.yml"] }]) {
    const after = implementRuns({ 52: [IN[52]], 60: [IN[60]], 61: [IN[61]], ...seeded });
    const [row] = compare(SCOPE, before, after);
    assert.equal(row.regressed, true, JSON.stringify(seeded));
    assert.deepEqual(row.allowed, { op: ">=", value: 1 });
  }
});

test("a change cannot reach the stages before the first agent it changes, and anything else in the factory reaches every stage", () => {
  const roles = (...paths: string[]) => unreachedRoles("code", paths.map((path) => `factories/${path}`));
  assert.deepEqual(roles("code/agents/implement/agent.md"), ["triage", "spec"]);
  assert.deepEqual(roles("code/agents/review/skills/cite-standards/SKILL.md"), ["triage", "spec", "implement"]);
  assert.deepEqual(roles("code/agents/review/agent.md", "code/agents/spec/agent.md"), ["triage"]);
  assert.deepEqual(roles("code/agents/triage/agent.md"), []);
  for (const path of ["skills/pr-description/SKILL.md", "factory.yaml", "agents/README.md", "agents/implementer/agent.md", "agents/implement"]) {
    assert.deepEqual(roles("code/agents/implement/agent.md", `code/${path}`), [], path);
  }
  // Another factory's change is that factory's.
  assert.deepEqual(roles("code/agents/review/agent.md", "docs/agents/triage/agent.md"), ["triage", "spec", "implement"]);
});

/** A run as the gate's comment on #170 recorded it: `<case> <role> <outcome> <scorer score>...`. */
function recorded(lines: string): Result[] {
  return lines.trim().split("\n").map((line) => {
    const [c, role, outcome, ...scores] = line.trim().split(/\s+/);
    const pairs = scores.map((s) => s.split("="));
    return {
      case: c, role, outcome, checks_passed: null, wall_seconds: 10,
      cost_usd: Number(pairs.find(([scorer]) => scorer === "cost")?.[1]),
      scores: pairs.map(([scorer, score]) => ({ scorer, score: Number(score), reason: "" })),
      output: outcome === "done" ? `${c} ${role}` : undefined,
    };
  });
}

// #170 changed only agents/implement/agent.md. These are the two sides' runs, from its benchmark comment.
const BEFORE_170 = recorded(`
  11 spec done cost=0.06 outcome=0.55
  32 triage needs_human cost=0.003 decision=0.95
  33 triage needs_human cost=0.003 decision=0.97
  34 spec done cost=0.067 outcome=1
  35 triage needs_human cost=0.003 decision=0.98
  4 review done cost=0.061 findings=3 outcome=0
  41 spec done cost=0.063 outcome=0.75
  5 review done cost=0.081 findings=3 outcome=0
  52 triage done cost=0.002 decision=0.74
  52 spec done cost=0.025 outcome=1
  52 implement done cost=0.061 scope=1 tests=1
  52 review done cost=0.019 findings=0 outcome=1
  55 triage done cost=0.003 decision=0.88
  60 triage done cost=0.002 decision=0.4
  60 spec done cost=0.03 outcome=0.9
  60 implement done cost=0.072 scope=1 tests=1
  60 review done cost=0.029 findings=0 outcome=1
  61 triage done cost=0.004 decision=0.96
  61 spec done cost=0.031 outcome=1
  61 implement done cost=0.048 scope=1 tests=1
  61 review done cost=0.023 findings=0 outcome=1`);
const AFTER_170 = recorded(`
  11 spec done cost=0.046 outcome=0.7
  32 triage needs_human cost=0.003 decision=0.96
  33 triage needs_human cost=0.003 decision=0.98
  34 spec done cost=0.063 outcome=1
  35 triage needs_human cost=0.003 decision=0.98
  4 review done cost=0.057 findings=4 outcome=0
  41 spec done cost=0.044 outcome=0.563
  5 review done cost=0.085 findings=2 outcome=0
  52 triage done cost=0.003 decision=0.59
  52 spec done cost=0.026 outcome=1
  52 implement done cost=0.056 scope=1 tests=1
  52 review done cost=0.019 findings=0 outcome=1
  55 triage needs_human cost=0.002 decision=0.96
  60 triage needs_human cost=0.002 decision=0.19
  61 triage done cost=0.002 decision=0.94
  61 spec done cost=0.029 outcome=0.75
  61 implement done cost=0.04 scope=1 tests=1
  61 review done cost=0.017 findings=0 outcome=1`);

/** The benchmark of #170's two sides, as bench runs it: a reused stage is used, and any other is the recorded one. The
 *  after side recorded no implement or review for case 60, since triage stopped it: they are the before side's. */
const bench170 = (mergeBase: string) => async (_root: string, _factory: string, ref: string, _cases: unknown, _usd: number, reuse: Result[] = []) => {
  if (ref === mergeBase) return BEFORE_170;
  const ran = AFTER_170.filter((r) => !reuse.some((x) => x.case === r.case && x.role === r.role));
  const passedOn = (c: string) => reuse.some((r) => r.case === c && r.role === "triage" && r.output !== undefined);
  return [...reuse, ...ran, ...(passedOn("60") ? BEFORE_170.filter((r) => r.case === "60" && ["implement", "review"].includes(r.role)) : [])];
};

/** A code factory graded by the six scorers, whose branch `change` changes this one file. */
function judgedRepo(path: string): { root: string; mergeBase: string } {
  const root = repo();
  for (const m of ["decision", "outcome"]) write(root, `factories/code/scorers/${m}/scorer.md`, `---\nmeasure: ${m}\n---\nWhat ${m} means.\n`);
  commit(root, "judges");
  branch(root, "change", { [path]: "Changed.\n" });
  return { root, mergeBase: sh(root, "rev-parse", "main") };
}

test("replaying #170 passes: its change to implement cannot have made triage stop case 60, so after starts from before's triage and spec", async () => {
  const { root, mergeBase } = judgedRepo("factories/code/agents/implement/agent.md");
  const result = await gate(root, "main", "change", [], 10, bench170(mergeBase));
  assert.equal(result.summary, "passed");
  assert.match(result.comment ?? "", /The PR changes only later agents, so triage and spec ran once, before, and after starts from those results\./);
  // As recorded, with every stage run again, it was blocked.
  const names = ["cost", "decision", "findings", "outcome", "scope", "tests"].map((m) => ({ name: m, measure: m }));
  const blocked = compare(names, BEFORE_170, AFTER_170).filter((row) => row.regressed).map((row) => row.scorer);
  assert.deepEqual(blocked, ["cost", "outcome", "scope", "tests"]);
});

test("a seeded triage change that stops an issue triage must pass on is still blocked: the same results, from a change that reaches triage", async () => {
  const { root, mergeBase } = judgedRepo("factories/code/agents/triage/agent.md");
  const result = await gate(root, "main", "change", [], 10, bench170(mergeBase));
  assert.equal(result.blocked, true);
  assert.equal(result.summary, "blocked: factories/code cost regressed, factories/code outcome regressed, factories/code scope regressed, factories/code tests regressed");
  assert.match(result.comment ?? "", /- tests scored these before but not after: 60 implement\./);
  assert.doesNotMatch(result.comment ?? "", /ran once/);
});
