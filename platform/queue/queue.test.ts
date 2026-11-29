/** Tests the queue's label arithmetic, claim rule and run reports. Run: pnpm test */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { END, type Factory, type LabelTrigger, readFactories, type ScheduleTrigger } from "../factory/factory";
import { MAX_REWORK, STATES, claimRefusal, countReworks, due, labelChanges, mergedFactoryPr, moveRefusal, report } from "./queue";

test("factory:proposed is a state the queue creates, and moving to it replaces the other factory labels", () => {
  assert.equal(STATES["factory:proposed"].description, "Proposed by a factory agent. A person adds factory:ready to queue it.");
  assert.deepEqual(labelChanges(["bug"], "factory:proposed"), { add: ["factory:proposed"], remove: [] });
});

test("a transition swaps the old factory label for the new one and keeps other labels", () => {
  assert.deepEqual(labelChanges(["bug", "factory:ready"], "factory:in-progress"), {
    add: ["factory:in-progress"],
    remove: ["factory:ready"],
  });
});

test("a transition clears every other factory label, so an issue is only ever in one state", () => {
  assert.deepEqual(labelChanges(["factory:ready", "factory:in-progress", "factory:needs-human"], "factory:in-review"), {
    add: ["factory:in-review"],
    remove: ["factory:ready", "factory:in-progress", "factory:needs-human"],
  });
});

test("moving to the state an issue is already in changes nothing", () => {
  assert.deepEqual(labelChanges(["factory:done"], "factory:done"), { add: [], remove: [] });
});

test("a run claims an open issue labelled factory:ready", () => {
  assert.equal(claimRefusal({ state: "open", labels: ["factory:ready"] }, "factory:ready"), null);
});

test("a run that was queued behind another finds the label gone and does not claim", () => {
  assert.match(claimRefusal({ state: "open", labels: ["factory:in-review"] }, "factory:ready") ?? "", /not labelled factory:ready/);
});

test("a run for a closed issue does not claim it", () => {
  assert.match(claimRefusal({ state: "closed", labels: ["factory:ready"] }, "factory:ready") ?? "", /closed/);
});

test("re-adding factory:ready after a crashed run left in-progress lets a new run claim it", () => {
  assert.equal(claimRefusal({ state: "open", labels: ["factory:in-progress", "factory:ready"] }, "factory:ready"), null);
});

test("each stage's run claims only its own label, so a run queued for an earlier stage does nothing", () => {
  assert.equal(claimRefusal({ state: "open", labels: ["factory:review"] }, "factory:review"), null);
  assert.match(claimRefusal({ state: "open", labels: ["factory:review"] }, "factory:spec") ?? "", /not labelled factory:spec/);
});

test("a run that ends after the issue closed does not move it, but merging still moves it to done", () => {
  assert.equal(moveRefusal({ state: "open" }, "factory:review"), null);
  assert.match(moveRefusal({ state: "closed" }, "factory:review") ?? "", /closed/);
  assert.match(moveRefusal({ state: "closed" }, "factory:needs-human") ?? "", /closed/);
  assert.equal(moveRefusal({ state: "closed" }, "factory:done"), null);
});

test("an issue is done only when the factory's own pull request for it merged", () => {
  const pr = (headRefName: string, isCrossRepository = false) => ({ url: `https://x/${headRefName}`, headRefName, isCrossRepository });
  assert.equal(mergedFactoryPr([pr("fix-typo"), pr("factory/issue-12-20261111T000000Z")], "1"), null);
  assert.equal(mergedFactoryPr([pr("factory/issue-1-20261111T000000Z", true)], "1"), null);
  assert.equal(mergedFactoryPr([pr("factory/issue-1-20261111T000000Z")], "1"), "https://x/factory/issue-1-20261111T000000Z");
});

// A factory of the test's own, so the queue's wording is tested apart from any factory in factories/ (TL-18).
const trigger = (
  name: string,
  label: string,
  agent: string,
  next: string,
  comment: string,
  question: string | null = null,
  rework: string | null = null,
): LabelTrigger => ({
  name,
  on: "label",
  label,
  agent,
  next,
  rework,
  color: "0E8A16",
  description: `Starts ${agent}.`,
  comment,
  question,
});
const go = trigger("go", "factory:go", "plan", "factory:build", "**Plan**\n\n{output}\n\n_The plan agent. [Run log]({run_url})_\n");
const build = trigger(
  "build",
  "factory:build",
  "build",
  "factory:check",
  "The build agent opened {output}. [Run log]({run_url})\n",
  "If your answer changes the plan, add `factory:go` instead.\n",
);
const check = trigger("check", "factory:check", "check", END, "{output}\n");
const demo: Factory = { name: "demo", repositories: ["o/r"], foreman: "plan", agents: ["build", "check", "plan"], triggers: [build, check, go] };
const RUN = "https://github.com/o/r/actions/runs/1";

test("a success posts the trigger's comment, with the output and run filled in, and moves to its next label", () => {
  assert.deepEqual(report(demo, go, 0, "Small docs fix.\n", RUN, 0), {
    to: "factory:build",
    comment: `**Plan**\n\nSmall docs fix.\n\n_The plan agent. [Run log](${RUN})_\n`,
  });
  assert.deepEqual(report(demo, build, 0, "https://github.com/o/r/pull/2\n", RUN, 0), {
    to: "factory:check",
    comment: `The build agent opened https://github.com/o/r/pull/2. [Run log](${RUN})\n`,
  });
});

test("the last trigger's success hands the issue to a human", () => {
  assert.equal(report(demo, check, 0, "https://github.com/o/r/pull/2", RUN, 0).to, END);
});

test("output that looks like a placeholder is posted as written", () => {
  assert.match(report(demo, check, 0, "see {run_url}", RUN, 0).comment, /^see \{run_url\}\n/);
});

test("a question is quoted, says which label to add again, and adds the trigger's question.md if it has one", () => {
  const plan = report(demo, go, 3, "Which file?\n\nOr both?\n", RUN, 0);
  assert.equal(plan.to, "factory:needs-human");
  assert.equal(
    plan.comment,
    `The factory's plan agent stopped to ask a question:\n\n> Which file?\n> \n> Or both?\n\nAnswer in a comment here, then add \`factory:go\` again. [Run log](${RUN})\n`,
  );
  const built = report(demo, build, 3, "Which file?\n", RUN, 0).comment;
  assert.match(built, /add `factory:build` again/);
  assert.match(built, /\n\nIf your answer changes the plan, add `factory:go` instead\.\n$/);
});

test("an incomplete description lists what is missing and names the next trigger", () => {
  const { to, comment } = report(demo, build, 4, "https://github.com/o/r/pull/2\nno Risk section\nno Evidence\n", RUN, 0);
  assert.equal(to, "factory:needs-human");
  assert.match(comment, /^The build agent opened https:\/\/github.com\/o\/r\/pull\/2, but its description is not ready for review:\n\n- no Risk section\n- no Evidence\n\n/);
  assert.match(comment, /add `factory:check` to start the check agent, or merge it\. Or close the pull request and add `factory:build` to run again\./);
});

test("any other exit is a failure that says which label retries it", () => {
  assert.deepEqual(report(demo, go, 1, "", RUN, 0), {
    to: "factory:needs-human",
    comment: `The factory's plan agent failed (exit 1). See the [run log](${RUN}), then add \`factory:go\` to try this step again.\n`,
  });
});

test("factory.yml names no trigger's label outside its comments: which labels start agents is the factories'", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/factory.yml", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
  for (const factory of readFactories()) {
    for (const { label } of factory.triggers) assert.ok(!workflow.includes(label), `factory.yml names ${label}`);
  }
});

const reviewer = trigger("review", "factory:review", "review", END, "{output}\n", null, "factory:build");
const PR = "https://github.com/o/r/pull/2";

test("a blocking review goes back to the rework label, marked, until MAX_REWORK rounds are used", () => {
  assert.equal(MAX_REWORK, 2);
  for (const reworks of [0, 1]) {
    const { to, comment } = report(demo, reviewer, 5, `${PR}\n3\n`, RUN, reworks);
    assert.equal(to, "factory:build");
    assert.equal(comment.split("\n")[0], "<!-- factory:rework -->");
    assert.match(comment, /raised 3 blocking findings on https:\/\/github.com\/o\/r\/pull\/2/);
    assert.ok(comment.includes(RUN));
    assert.match(comment, new RegExp(`rework ${reworks + 1} of 2`));
  }
  const last = report(demo, reviewer, 5, `${PR}\n1\n`, RUN, 2);
  assert.equal(last.to, "factory:needs-human");
  assert.match(last.comment, /still has blocking findings.* after 2 rounds of rework/);
  assert.ok(last.comment.includes(PR));
  assert.match(last.comment, /fix it, merge it, or add `factory:build` for another round/);
  assert.doesNotMatch(last.comment, /factory:rework/);
});

test("a blocking review in a factory with no rework trigger goes to a human", () => {
  const { to, comment } = report(demo, check, 5, `${PR}\n1\n`, RUN, 0);
  assert.equal(to, "factory:needs-human");
  assert.match(comment, /no rework trigger/);
  assert.ok(comment.includes(PR));
});

test("only comments from a Bot that start with the marker count as rework rounds", () => {
  const marker = "<!-- factory:rework -->\n\nThe review raised 1 blocking finding.";
  assert.equal(
    countReworks([
      { body: marker, user: { type: "Bot" } },
      { body: marker, user: { type: "User" } },
      { body: `quoting ${marker}`, user: { type: "Bot" } },
      { body: "<!-- factory:spec -->", user: { type: "Bot" } },
      { body: marker, user: null },
      { body: null, user: { type: "Bot" } },
      { body: marker, user: { type: "Bot" } },
    ]),
    2,
  );
});

const schedule = (name: string, every: "day" | "week", title: string): ScheduleTrigger => ({
  name,
  on: "schedule",
  every,
  label: "factory:go",
  title,
  issue: "Do the loop.\n",
});
const sched = (factoryName: string, repositories: string[], triggers: ScheduleTrigger[]): Factory => ({
  ...demo,
  name: factoryName,
  repositories,
  triggers: [...demo.triggers, ...triggers],
});
const names = (found: { factory: Factory; trigger: ScheduleTrigger }[]) => found.map((d) => `${d.factory.name}/${d.trigger.name}`);
const loops = sched("loops", ["o/r"], [schedule("daily", "day", "Daily check"), schedule("weekly", "week", "Weekly check")]);

test("due: a Monday fires day and week triggers, any other day only day triggers", () => {
  assert.deepEqual(names(due([loops], "o/r", "2026-11-30", [])), ["loops/daily", "loops/weekly"]);
  assert.deepEqual(names(due([loops], "o/r", "2026-12-01", [])), ["loops/daily"]);
  assert.deepEqual(names(due([loops], "o/r", "2026-12-06", [])), ["loops/daily"]);
});

test("due: a repository no factory lists, or only another factory lists, gets nothing", () => {
  assert.deepEqual(due([loops], "x/y", "2026-11-30", []), []);
  const other = sched("other", ["x/y"], [schedule("daily", "day", "Other")]);
  assert.deepEqual(names(due([loops, other], "o/r", "2026-12-01", [])), ["loops/daily"]);
});

test("due: an open issue whose title starts with the trigger's title skips it; an unrelated title does not", () => {
  assert.deepEqual(names(due([loops], "o/r", "2026-11-30", ["Daily check (2026-11-23)"])), ["loops/weekly"]);
  assert.deepEqual(names(due([loops], "o/r", "2026-11-30", ["Something else", "A Daily check"])), ["loops/daily", "loops/weekly"]);
});

test("due: two factories each with a schedule trigger both come back, each with its own factory", () => {
  const second = sched("second", ["o/r"], [schedule("nightly", "day", "Nightly")]);
  const found = due([loops, second], "o/r", "2026-12-01", []);
  assert.deepEqual(names(found), ["loops/daily", "second/nightly"]);
  assert.equal(found[1].factory, second);
});
