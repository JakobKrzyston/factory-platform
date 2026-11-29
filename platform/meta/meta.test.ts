/** Tests the meta contract's platform half (TL-22): which metric is worst, where the meta agent may write, the brief
 *  it is given and the Hypothesis its description needs. Run: pnpm test */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { Distress, Run } from "../dashboard/dashboard";
import { type Brief, MIN_SAMPLE, briefMarkdown, makeBrief, measure, pickWorst, scopeFor } from "./meta";
import { hypothesisProblems, scopeProblems } from "./scope";

const NOW = new Date("2026-11-29T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 3600 * 1000);

const run = (changes: Partial<Run>): Run => ({
  factory: "code",
  role: "implement",
  repo: "o/r",
  pr: null,
  started_at: daysAgo(1),
  wall_seconds: 60,
  cost_usd: 0.1,
  checks_passed: null,
  review_findings: null,
  rework: null,
  ...changes,
});

/** `n` review runs, `failing` of them with findings, on PRs numbered from `firstPr`. */
const reviews = (n: number, failing: number, firstPr = 1, changes: Partial<Run> = {}) =>
  Array.from({ length: n }, (_, i) => run({ role: "review", pr: firstPr + i, review_findings: i < failing ? 2 : 0, ...changes }));

/** A factories/ directory with a code factory holding an implement agent and a review agent. */
function factoriesDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "meta-test-"));
  test.after(() => rmSync(dir, { recursive: true, force: true }));
  const agent = (name: string, contract: string) => {
    mkdirSync(join(dir, "code/agents", name), { recursive: true });
    writeFileSync(
      join(dir, "code/agents", name, "agent.md"),
      `---\ndescription: An agent.\ncontract: ${contract}\nmodel: haiku\ntools: Read\nbudget_usd: 1\ntime_limit_seconds: 60\n---\nWork.\n`,
    );
  };
  agent("implement", "pull-request");
  agent("review", "review");
  writeFileSync(join(dir, "code/factory.yaml"), "repositories: [o/r]\nforeman: implement\n");
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "docs/factory.yaml"), "repositories: [o/r]\nforeman: implement\n");
  return dir;
}

test("measure gives each factory's checks and review pass rates per run and its rework rate per PR, as the dashboard does", () => {
  const runs = [
    run({ checks_passed: true }),
    run({ checks_passed: false }),
    run({ role: "review", review_findings: 0 }),
    run({ role: "review", review_findings: 3 }),
    run({ role: "review", review_findings: 1 }),
    // The cross-family review (#113) is not the factory's review, so its findings never count.
    run({ role: "review-xf", review_findings: 5 }),
    // Two runs of one PR carry its rework once.
    run({ pr: 1, rework: true }),
    run({ role: "review", pr: 1, rework: true }),
    run({ pr: 2, rework: false }),
    run({ factory: "docs", checks_passed: true }),
  ];
  assert.deepEqual(measure(runs), [
    { factory: "code", metric: "checks", value: 0.5, bad: 1, sample: 2 },
    { factory: "code", metric: "review", value: 1 / 3, bad: 2, sample: 3 },
    { factory: "code", metric: "rework", value: 0.5, bad: 1, sample: 2 },
    { factory: "docs", metric: "checks", value: 1, bad: 0, sample: 1 },
  ]);
});

test("pickWorst takes the largest share that went wrong among candidates with enough outcomes, and nothing when none went wrong", () => {
  const m = (factory: string, metric: "checks" | "review" | "rework", bad: number, sample: number) => ({ factory, metric, value: 0, bad, sample });
  // docs's one bad review of one is worse but too few to count; code's review is worse than its checks.
  const measured = [m("code", "checks", 3, 10), m("code", "review", 8, 10), m("docs", "review", 1, 1), m("meta", "rework", 10, 10)];
  assert.deepEqual(pickWorst(measured, ["code", "docs"]), m("code", "review", 8, 10));
  // A factory that is not a candidate, such as the meta agent's own, is never picked.
  assert.deepEqual(pickWorst(measured, ["docs"]), null);
  // A tie goes to the earlier metric, then the factory's name.
  assert.deepEqual(pickWorst([m("docs", "review", 5, 10), m("code", "rework", 5, 10), m("code", "review", 5, 10)], ["code", "docs"]), m("code", "review", 5, 10));
  assert.equal(pickWorst([m("code", "checks", 0, 20)], ["code"]), null);
  assert.equal(pickWorst([m("code", "checks", MIN_SAMPLE - 1, MIN_SAMPLE - 1)], ["code"]), null);
});

test("the scope is the target factory's agents, skills and README, minus its review agents only when the target is the review pass rate", () => {
  const dir = factoriesDir();
  const checks = scopeFor(dir, "code", "checks");
  assert.deepEqual(checks, { allowed: ["factories/code/agents/", "factories/code/skills/", "factories/code/README.md"], denied: [] });
  const review = scopeFor(dir, "code", "review");
  assert.deepEqual(review.allowed, checks.allowed);
  assert.deepEqual(review.denied.map((d) => d.path), ["factories/code/agents/review/"]);

  assert.deepEqual(scopeProblems(["factories/code/agents/implement/agent.md", "factories/code/skills/x/SKILL.md", "factories/code/README.md"], review), []);
  const outside = "is outside factories/code/agents/, factories/code/skills/, factories/code/README.md.";
  // The routing and the ruler are out too: a trigger could skip a stage, factory.yaml stop serving the repository,
  // and a scorer change regrade the work.
  const paths = ["platform/gates/stop-hook.ts", "factories/docs/README.md", "factories/codex/agents/a.md", "factories/code/triggers/review/trigger.yaml", "factories/code/factory.yaml", "factories/code/scorers/tests/scorer.md"];
  assert.deepEqual(scopeProblems(paths, review), paths.map((p) => `${p} ${outside}`));
  const [reviewer] = scopeProblems(["factories/code/agents/review/agent.md"], review);
  assert.match(reviewer, /^factories\/code\/agents\/review\/agent\.md is under factories\/code\/agents\/review\/, which you may not change: .*review that looks less/);
});

test("makeBrief targets the worst metric of the last four weeks, skips the meta agent's own factory and states the metric and direction", () => {
  const dir = factoriesDir();
  const runs = [
    // Inside the window: 8 of 10 reviews found something, 2 of 6 checks failed.
    ...reviews(10, 8),
    ...Array.from({ length: 6 }, (_, i) => run({ checks_passed: i >= 2 })),
    // Before the window: a month of clean reviews does not dilute it.
    ...reviews(20, 0, 100, { started_at: daysAgo(40) }),
    // The meta agent's own runs are worse, and never its target.
    ...Array.from({ length: 6 }, () => run({ factory: "meta", checks_passed: false })),
    // A factory with runs but no folder in this checkout is not a target.
    ...Array.from({ length: 6 }, () => run({ factory: "gone", checks_passed: false })),
  ];
  const distress: Distress[] = [
    { started_at: daysAgo(2), seq: 0, factory: "code", role: "implement", issue: 7, benchmark: false, text: "pnpm lint was refused.", area: "unsorted" },
    { started_at: daysAgo(1), seq: 0, factory: "code", role: "review", issue: 8, benchmark: true, text: "A replay's line.", area: "unsorted" },
    { started_at: daysAgo(1), seq: 0, factory: "docs", role: "spec", issue: 9, benchmark: false, text: "Another factory's line.", area: "unsorted" },
  ];
  const brief = makeBrief(runs, distress, NOW, "meta", dir) as Brief;
  assert.equal(brief.factory, "code");
  assert.equal(brief.metric, "review");
  assert.equal(brief.direction, "up");
  assert.deepEqual([brief.value, brief.bad, brief.sample, brief.since, brief.until], [0.2, 8, 10, "2026-11-01", "2026-11-29"]);
  assert.equal(brief.title, "Raise the code factory's review pass rate");
  assert.equal(brief.target, "the `code` factory's review pass rate, 20% over 10 reviews in the 28 days to 2026-11-29");
  assert.deepEqual(brief.distress, ["2026-11-27, implement on #7: pnpm lint was refused."]);
  assert.deepEqual(brief.scope.denied.map((d) => d.path), ["factories/code/agents/review/"]);

  const prompt = briefMarkdown(brief);
  assert.match(prompt, /picked the worst metric: the `code` factory's review pass rate, 20% over 10 reviews .* 8 of 10 went wrong\. Higher is better, so your change must move it up\./);
  assert.match(prompt, /Only these: `factories\/code\/agents\/`, `factories\/code\/skills\/`, `factories\/code\/README\.md`\. Not the factory's triggers/);
  assert.match(prompt, /And none of these:\n\n- `factories\/code\/agents\/review\/`: /);
  assert.match(prompt, /\| code \| checks pass rate \| 67% \| 6 \|/);
  // The target is not repeated among the others.
  assert.doesNotMatch(prompt, /\| code \| review pass rate/);
  assert.match(prompt, /- 2026-11-27, implement on #7: pnpm lint was refused\./);

  // A rework rate is lowered.
  const rework = makeBrief(
    Array.from({ length: 5 }, (_, i) => run({ factory: "docs", pr: i + 1, rework: i < 3 })),
    [],
    NOW,
    "meta",
    dir,
  ) as Brief;
  assert.deepEqual([rework.factory, rework.metric, rework.direction, rework.title], ["docs", "rework", "down", "Lower the docs factory's rework rate"]);
  assert.deepEqual(rework.scope.denied, []);
  assert.doesNotMatch(briefMarkdown(rework), /And none of these/);
});

test("makeBrief says why when nothing qualifies", () => {
  const brief = makeBrief(reviews(10, 0), [], NOW, "meta", factoriesDir());
  assert.match((brief as { none: string }).none, /^No metric to improve: in the 28 days to 2026-11-29, no factory other than meta had a /);
});

test("a meta agent's description needs a Hypothesis section of one paragraph", () => {
  assert.deepEqual(hypothesisProblems("## Hypothesis\n\nThe implement agent skips the tests; telling it to run them raises the checks pass rate.\n\n## Risk\n\nx"), []);
  assert.deepEqual(hypothesisProblems("## What was built\n\nA change.\n"), ["There is no Hypothesis section."]);
  assert.deepEqual(hypothesisProblems("## Hypothesis\n\n<!-- one paragraph -->\n\n## Risk\n"), ["The Hypothesis section is empty."]);
  assert.deepEqual(hypothesisProblems("## Hypothesis\n\nOne idea.\n\nAnother idea.\n"), ["The Hypothesis section must be one paragraph."]);
});
