/** Tests reading a factory directory: factory.yaml, the triggers and the checks on the chain. Run: pnpm test */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { END, isLabelTrigger, isScheduleTrigger, parseSettings, readFactory, route } from "./factory";

test("settings are key: value lines, with comments, quoted values and flow lists", () => {
  const settings = parseSettings('# a comment\nforeman: triage\n\ncolor: "5319E7"\nrepositories: [a/b, "c/d"]\n', "f.yaml");
  assert.deepEqual(Object.fromEntries(settings), { foreman: "triage", color: "5319E7", repositories: ["a/b", "c/d"] });
});

test("a line that is not key: value, or a key given twice, is refused", () => {
  assert.throws(() => parseSettings("- triage\n", "f.yaml"), /not a "key: value" line/);
  assert.throws(() => parseSettings("foreman: a\nforeman: b\n", "f.yaml"), /given twice/);
});

/** Writes a factory into a temporary directory and returns its path. */
function write(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "factory-test-"));
  const dir = join(root, "demo");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  test.after(() => rmSync(root, { recursive: true, force: true }));
  return dir;
}

const trigger = (label: string, agent: string, next: string) =>
  `on: label\nlabel: ${label}\nagent: ${agent}\nnext: ${next}\ncolor: "0E8A16"\ndescription: Starts ${agent}.\n`;

/** A two-agent factory, with any file replaced or removed (an empty string removes it). */
function demo(changes: Record<string, string> = {}): Record<string, string> {
  const files: Record<string, string> = {
    "factory.yaml": "repositories: [o/r]\nforeman: plan\n",
    "agents/plan/agent.md": "x",
    "agents/build/agent.md": "x",
    "triggers/go/trigger.yaml": trigger("factory:go", "plan", "factory:build"),
    "triggers/go/comment.md": "Planned: {output}\n",
    "triggers/build/trigger.yaml": trigger("factory:build", "build", END),
    "triggers/build/comment.md": "Built {output}.\n",
    "triggers/build/question.md": "Or add `factory:go`.\n",
    ...changes,
  };
  return Object.fromEntries(Object.entries(files).filter(([, text]) => text !== ""));
}

test("a factory's name is its folder, and its triggers carry their comment and question", () => {
  const factory = readFactory(write(demo()));
  assert.equal(factory.name, "demo");
  assert.deepEqual(factory.agents, ["build", "plan"]);
  assert.deepEqual(
    factory.triggers.filter(isLabelTrigger).map(({ name, label, agent, next, question }) => ({ name, label, agent, next, question })),
    [
      { name: "build", label: "factory:build", agent: "build", next: END, question: "Or add `factory:go`.\n" },
      { name: "go", label: "factory:go", agent: "plan", next: "factory:build", question: null },
    ],
  );
  assert.equal(factory.triggers.filter(isLabelTrigger)[1].comment, "Planned: {output}\n");
});

test("a missing or unknown field is refused", () => {
  assert.throws(() => readFactory(write(demo({ "factory.yaml": "repositories: [o/r]\n" }))), /foreman must be a value/);
  assert.throws(() => readFactory(write(demo({ "factory.yaml": "repositories: o/r\nforeman: plan\n" }))), /repositories must be a list/);
  assert.throws(
    () => readFactory(write(demo({ "factory.yaml": "repositories: [o/r]\nforeman: plan\nmodel: opus\n" }))),
    /unknown fields: model/,
  );
  assert.throws(
    () => readFactory(write(demo({ "triggers/go/trigger.yaml": trigger("factory:go", "plan", "factory:build").replace("on: label", "on: webhook") }))),
    /on must be label or schedule/,
  );
  assert.throws(() => readFactory(write(demo({ "triggers/go/comment.md": "" }))), /has no comment.md/);
});

test("a trigger label outside the queue's factory: prefix, or a bad colour, is refused", () => {
  assert.throws(() => readFactory(write(demo({ "triggers/go/trigger.yaml": trigger("go", "plan", "factory:build") }))), /must start with factory:/);
  assert.throws(
    () => readFactory(write(demo({ "triggers/go/trigger.yaml": trigger("factory:go", "plan", "factory:build").replace('"0E8A16"', "green") }))),
    /six hex digits/,
  );
});

test("a trigger that calls an agent with no agent.md is refused", () => {
  assert.throws(() => readFactory(write(demo({ "agents/build/agent.md": "" }))), /calls build, which has no agents\/build\/agent.md/);
});

test("a chain that leads nowhere or loops never reaches a human, so it is refused", () => {
  assert.throws(
    () => readFactory(write(demo({ "triggers/build/trigger.yaml": trigger("factory:build", "build", "factory:done") }))),
    /moves to factory:done, which is neither/,
  );
  assert.throws(
    () => readFactory(write(demo({ "triggers/build/trigger.yaml": trigger("factory:build", "build", "factory:go") }))),
    /loops back/,
  );
});

test("two triggers on one label are refused", () => {
  assert.throws(
    () => readFactory(write(demo({ "triggers/again/trigger.yaml": trigger("factory:go", "plan", END), "triggers/again/comment.md": "x" }))),
    /two triggers have the label factory:go/,
  );
});

test("the foreman is the agent of the one trigger no other leads to", () => {
  assert.throws(() => readFactory(write(demo({ "factory.yaml": "repositories: [o/r]\nforeman: build\n" }))), /the foreman is build, but the entry trigger factory:go calls plan/);
  assert.throws(
    () => readFactory(write(demo({ "triggers/other/trigger.yaml": trigger("factory:other", "build", END), "triggers/other/comment.md": "x" }))),
    /exactly one trigger that no other leads to; found 2/,
  );
});

test("rework is null when absent, and read when it names another trigger's label", () => {
  assert.equal(readFactory(write(demo())).triggers.filter(isLabelTrigger)[0].rework, null);
  const withRework = (rework: string) =>
    demo({
      "triggers/build/trigger.yaml": trigger("factory:build", "build", "factory:check"),
      "triggers/check/trigger.yaml": `${trigger("factory:check", "build", END)}rework: ${rework}\n`,
      "triggers/check/comment.md": "x",
    });
  const check = readFactory(write(withRework("factory:build"))).triggers.filter(isLabelTrigger).find((t) => t.name === "check");
  assert.equal(check?.rework, "factory:build");
  // Following next still ends at a human: rework is not followed.
  assert.throws(() => readFactory(write(withRework("factory:nowhere"))), /trigger check sends rework to factory:nowhere, which is not another trigger's label/);
  assert.throws(() => readFactory(write(withRework("factory:check"))), /sends rework to its own label/);
});

const scheduled = (changes: Record<string, string> = {}) =>
  demo({
    "triggers/weekly/trigger.yaml": "on: schedule\nevery: week\nlabel: factory:go\ntitle: Weekly check\n",
    "triggers/weekly/issue.md": "Check the docs.\n",
    ...changes,
  });

test("a schedule trigger is read, and neither route, the entry count nor the foreman see it", () => {
  const factory = readFactory(write(scheduled()));
  const found = factory.triggers.filter(isScheduleTrigger);
  assert.deepEqual(found, [
    { name: "weekly", on: "schedule", every: "week", label: "factory:go", title: "Weekly check", issue: "Check the docs.\n" },
  ]);
  assert.equal(route([factory], "o/r", "factory:go")?.trigger.name, "go");
  assert.equal(factory.foreman, "plan");
  // Two schedule triggers may name one label.
  const two = scheduled({ "triggers/daily/trigger.yaml": "on: schedule\nevery: day\nlabel: factory:go\ntitle: Daily\n", "triggers/daily/issue.md": "x" });
  assert.equal(readFactory(write(two)).triggers.filter(isScheduleTrigger).length, 2);
});

test("a schedule trigger with a bad every, an unknown label, no issue.md, or fields it cannot have is refused", () => {
  const yaml = (extra: string) => `on: schedule\nevery: week\nlabel: factory:go\ntitle: Weekly check\n${extra}`;
  const refused = (changes: Record<string, string>, message: RegExp) =>
    assert.throws(() => readFactory(write(scheduled(changes))), message);
  refused({ "triggers/weekly/trigger.yaml": yaml("").replace("week", "month") }, /triggers\/weekly\/trigger.yaml: every must be day or week, not month/);
  refused({ "triggers/weekly/trigger.yaml": yaml("").replace("factory:go", "factory:nowhere") }, /weekly\/trigger.yaml: label factory:nowhere is not the label of a label trigger/);
  refused({ "triggers/weekly/issue.md": "" }, /weekly\/issue.md: a schedule trigger needs an issue.md/);
  refused({ "triggers/weekly/issue.md": " \n\n" }, /weekly\/issue.md: is empty/);
  refused({ "triggers/weekly/trigger.yaml": yaml("agent: plan\n") }, /unknown fields: agent/);
  refused({ "triggers/weekly/trigger.yaml": yaml("next: factory:build\n") }, /unknown fields: next/);
  refused({ "triggers/weekly/comment.md": "x" }, /weekly\/comment.md: a schedule trigger has no comment.md/);
  refused({ "triggers/weekly/question.md": "x" }, /weekly\/question.md: a schedule trigger has no question.md/);
  refused({ "triggers/weekly/trigger.yaml": yaml("").replace("title: Weekly check\n", "") }, /title must be a value/);
});

test("a label routes to the trigger of the factory serving that repository", () => {
  const factory = readFactory(write(demo()));
  assert.equal(route([factory], "o/r", "factory:build")?.trigger.agent, "build");
  assert.equal(route([factory], "o/r", "factory:in-progress"), null);
  assert.equal(route([factory], "someone/else", "factory:build"), null);
  assert.throws(() => route([factory, { ...factory, name: "copy" }], "o/r", "factory:go"), /starts demo and copy/);
});
