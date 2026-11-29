/** Tests the split tooling (TL-21): each cut it allows gives two valid factories, each it refuses names the reason
 *  and leaves the factories tree unchanged. Run: pnpm test */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { END, isLabelTrigger, readFactory } from "./factory";
import { splitFactory } from "./split";
import { validateFactory } from "./validate";

const agent = (contract: string) =>
  `---\ndescription: An agent.\ncontract: ${contract}\nmodel: haiku\ntools: Read\nbudget_usd: 0.5\ntime_limit_seconds: 60\n---\nDo the work.\n`;

const trigger = (label: string, agentName: string, next: string, extra = "") =>
  `on: label\nlabel: ${label}\nagent: ${agentName}\nnext: ${next}\n${extra}color: "0E8A16"\ndescription: Starts ${agentName}.\n`;

/** A chain a -> b -> c of note agents, with any file replaced or removed (an empty string removes it). */
function chain(changes: Record<string, string> = {}): Record<string, string> {
  const files: Record<string, string> = {
    "factory.yaml": "repositories: [o/r]\nforeman: a\n",
    "agents/a/agent.md": agent("note"),
    "agents/b/agent.md": agent("note"),
    "agents/c/agent.md": agent("note"),
    "agents/c/skills/extra/SKILL.md": "Extra.\n",
    "triggers/a/trigger.yaml": trigger("factory:a", "a", "factory:b"),
    "triggers/a/comment.md": "A: {output}\n",
    "triggers/b/trigger.yaml": trigger("factory:b", "b", "factory:c"),
    "triggers/b/comment.md": "B: {output}\n",
    "triggers/c/trigger.yaml": trigger("factory:c", "c", END),
    "triggers/c/comment.md": "C: {output}\n",
    "triggers/c/question.md": "Question.\n",
    "scorers/cost/scorer.md": "---\nmeasure: cost\n---\nWhat it cost.\n",
    "scorers/tests/scorer.md": "---\nmeasure: tests\n---\nTests.\n",
    ...changes,
  };
  return Object.fromEntries(Object.entries(files).filter(([, text]) => text !== ""));
}

/** Writes the factory `demo` into a temporary root and returns the root. */
function write(files: Record<string, string>, name = "demo"): string {
  const root = mkdtempSync(join(tmpdir(), "split-test-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, name, path, ".."), { recursive: true });
    writeFileSync(join(root, name, path), text);
  }
  test.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** Every file under root with its contents, to compare a tree before and after. */
function snapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    files[path.slice(root.length)] = statSync(path).isFile() ? readFileSync(path, "utf8") : "<dir>";
  }
  return files;
}

function refused(root: string, to: string, agents: string[], pattern: RegExp, options: { scorers?: string[] } = {}) {
  const before = snapshot(root);
  assert.throws(() => splitFactory(root, "demo", to, { agents, ...options }), pattern);
  assert.deepEqual(snapshot(root), before);
}

const labels = (root: string, name: string) =>
  Object.fromEntries(readFactory(join(root, name)).triggers.filter(isLabelTrigger).map((t) => [t.name, `${t.label}>${t.next}`]));

test("an end split gives from the head of the chain and to the tail, on a new entry label", () => {
  const root = write(chain());
  splitFactory(root, "demo", "second", { agents: ["c"] });
  assert.deepEqual(validateFactory(join(root, "demo")), []);
  assert.deepEqual(validateFactory(join(root, "second")), []);
  assert.deepEqual(labels(root, "demo"), { a: `factory:a>factory:b`, b: `factory:b>${END}` });
  assert.deepEqual(labels(root, "second"), { c: `factory:second>${END}` });
  assert.equal(readFactory(join(root, "demo")).foreman, "a");
  assert.equal(readFactory(join(root, "second")).foreman, "c");
  assert.deepEqual(readFactory(join(root, "second")).repositories, ["o/r"]);
  assert.ok(existsSync(join(root, "second/agents/c/skills/extra/SKILL.md")));
  assert.ok(existsSync(join(root, "second/triggers/c/question.md")));
  assert.ok(!existsSync(join(root, "demo/agents/c")));
  assert.ok(!existsSync(join(root, "demo/triggers/c")));
});

test("a start split gives to the old entry label and foreman, and from the new label", () => {
  const root = write(chain());
  splitFactory(root, "demo", "first", { agents: ["a"] });
  assert.deepEqual(validateFactory(join(root, "demo")), []);
  assert.deepEqual(validateFactory(join(root, "first")), []);
  assert.deepEqual(labels(root, "first"), { a: `factory:a>${END}` });
  assert.equal(readFactory(join(root, "first")).foreman, "a");
  assert.deepEqual(labels(root, "demo"), { b: `factory:demo>factory:c`, c: `factory:c>${END}` });
  assert.equal(readFactory(join(root, "demo")).foreman, "b");
});

test("a selection in the middle is refused, naming the cut", () => {
  const root = write(chain());
  refused(root, "second", ["b"], /cannot cut between b and c/);
  refused(root, "second", ["a", "c"], /cannot cut between b and c/);
});

test("a rework edge across the cut is refused", () => {
  const files = chain({
    "agents/b/agent.md": agent("pull-request"),
    "agents/c/agent.md": agent("review"),
    "skills/pr-description/SKILL.md": "Describe.\n",
    "triggers/c/trigger.yaml": trigger("factory:c", "c", END, "rework: factory:b\n"),
  });
  refused(write(files), "second", ["c"], /rework edge factory:c -> factory:b crosses the cut/);
  // A rework edge inside one half is fine.
  const root = write(files);
  splitFactory(root, "demo", "second", { agents: ["a"] });
  assert.deepEqual(validateFactory(join(root, "demo")), []);
});

test("a taken label, an existing to, an unknown agent and the whole chain are refused", () => {
  const taken = write(chain());
  mkdirSync(join(taken, "other/triggers/x"), { recursive: true });
  writeFileSync(join(taken, "other/factory.yaml"), "repositories: [o/r]\nforeman: x\n");
  writeFileSync(join(taken, "other/triggers/x/trigger.yaml"), trigger("factory:second", "x", END));
  writeFileSync(join(taken, "other/triggers/x/comment.md"), "X\n");
  mkdirSync(join(taken, "other/agents/x"), { recursive: true });
  writeFileSync(join(taken, "other/agents/x/agent.md"), agent("note"));
  refused(taken, "second", ["c"], /factory:second is already a label of other/);

  const root = write(chain());
  mkdirSync(join(root, "second"));
  refused(root, "second", ["c"], /second already exists/);
  refused(root, "third", ["nobody"], /no agent nobody/);
  refused(root, "third", ["a", "b", "c"], /whole chain/);
  refused(root, "third", [], /names no agent/);
});

test("a half that fails validation leaves the tree unchanged", () => {
  const root = write(
    chain({ "agents/a/agent.md": agent("pull-request") }), // a pull-request agent with no skills/pr-description
  );
  refused(root, "second", ["c"], /would leave an invalid factory[\s\S]*pr-description/);
  assert.ok(!existsSync(join(root, "second")));
});

test("only the listed scorers move", () => {
  const root = write(chain());
  splitFactory(root, "demo", "second", { agents: ["c"], scorers: ["cost"] });
  assert.ok(existsSync(join(root, "second/scorers/cost/scorer.md")));
  assert.ok(!existsSync(join(root, "demo/scorers/cost")));
  assert.ok(existsSync(join(root, "demo/scorers/tests/scorer.md")));
  assert.ok(!existsSync(join(root, "second/scorers/tests")));
  refused(write(chain()), "second", ["c"], /has no scorer nope/, { scorers: ["nope"] });
});

test("a schedule trigger follows its label, and is renamed with it", () => {
  const schedule = "on: schedule\nevery: week\nlabel: factory:c\ntitle: Weekly\n";
  const root = write(chain({ "triggers/weekly/trigger.yaml": schedule, "triggers/weekly/issue.md": "Check.\n" }));
  splitFactory(root, "demo", "second", { agents: ["c"] });
  assert.deepEqual(validateFactory(join(root, "demo")), []);
  assert.deepEqual(validateFactory(join(root, "second")), []);
  assert.ok(!existsSync(join(root, "demo/triggers/weekly")));
  assert.match(readFileSync(join(root, "second/triggers/weekly/trigger.yaml"), "utf8"), /^label: factory:second$/m);
});
