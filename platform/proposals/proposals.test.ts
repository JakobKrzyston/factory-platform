/** Tests the proposals parser, the issues agent's Stop hook verdict and the hook's CLI. Run: pnpm test */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { MAX_BLOCKS } from "../gates/stop-hook";
import { MAX_PROPOSALS, parseProposals, proposalsVerdict } from "./proposals";

const body = "Why.\n\n**Acceptance**\n\n- [ ] done\n";
const one = (title: string, text = body) => `### ${title}\n\n${text}\n`;
const section = (...proposals: string[]) => `Some thoughts.\n\n## Proposed issues\n\n${proposals.join("\n")}`;

test("MAX_PROPOSALS is 3", () => {
  assert.equal(MAX_PROPOSALS, 3);
});

test("None. is no proposals and no problems", () => {
  assert.deepEqual(parseProposals("Looked.\n\n## Proposed issues\n\nNone.\n"), { proposals: [], problems: [] });
});

test("a valid proposal is returned with its title and body", () => {
  const { proposals, problems } = parseProposals(section(one("Fix it"), one("Fix more")));
  assert.deepEqual(problems, []);
  assert.deepEqual(proposals.map((p) => p.title), ["Fix it", "Fix more"]);
  assert.equal(proposals[0].body, body.trim());
});

test("four proposals are too many", () => {
  const { problems } = parseProposals(section(one("a"), one("b"), one("c"), one("d")));
  assert.deepEqual(problems, ["there are 4 proposals; at most 3 are allowed"]);
});

test("a body without an acceptance list is a problem, whether the line or the items are missing", () => {
  assert.match(parseProposals(section(one("a", "Just words.\n"))).problems[0], /"a" has no acceptance list/);
  assert.match(parseProposals(section(one("a", "**Acceptance**\n\nNothing listed.\n"))).problems[0], /no acceptance list/);
  assert.match(parseProposals(section(one("a", "**Acceptance**\n"))).problems[0], /no acceptance list/);
});

test("a message with no section is a problem", () => {
  assert.deepEqual(parseProposals("Nothing here.").problems, ["there is no `## Proposed issues` section"]);
});

test("a section that is neither None. nor proposals is a problem", () => {
  assert.equal(parseProposals("## Proposed issues\n\nI have ideas.\n").problems.length, 1);
});

test("an empty title, a title over 100 characters and a duplicate title are problems; 100 is allowed", () => {
  assert.match(parseProposals(section(one(""))).problems[0], /empty title/);
  assert.match(parseProposals(section(one("x".repeat(101)))).problems[0], /101 characters/);
  assert.deepEqual(parseProposals(section(one("x".repeat(100)))).problems, []);
  assert.deepEqual(parseProposals(section(one("same"), one("same"))).problems, ['two proposals have the title "same"']);
});

test("headings inside code fences are text", () => {
  const fenced = "```md\n## Proposed issues\n\n### Not one\n```\n";
  assert.deepEqual(parseProposals(fenced).problems, ["there is no `## Proposed issues` section"]);
  const inBody = section(one("Real", `${body}\n~~~\n### Not a title\n## Not a section\n~~~\n`));
  const { proposals, problems } = parseProposals(inBody);
  assert.deepEqual(problems, []);
  assert.equal(proposals.length, 1);
  assert.match(proposals[0].body, /### Not a title/);
});

test("the last section wins, and it ends at the next ## heading", () => {
  const text = `## Proposed issues\n\nNone.\n\nMore.\n\n## Proposed issues\n\n${one("Real")}\n## Notes\n\n### Not a proposal\n`;
  assert.deepEqual(parseProposals(text).proposals.map((p) => p.title), ["Real"]);
});

test("the verdict passes a valid answer and a QUESTION:", () => {
  assert.deepEqual(proposalsVerdict(section(one("a")), 0), { passed: true, block: false, message: "" });
  assert.deepEqual(proposalsVerdict("QUESTION: which repo?", 0), { passed: true, block: false, message: "" });
});

test("the verdict blocks an answer with problems, naming them, and gives up after MAX_BLOCKS", () => {
  const blocked = proposalsVerdict("nothing", 0);
  assert.equal(blocked.passed, false);
  assert.equal(blocked.block, true);
  assert.match(blocked.message, /no `## Proposed issues` section/);
  assert.equal(proposalsVerdict("nothing", MAX_BLOCKS - 1).block, true);
  const gaveUp = proposalsVerdict("nothing", MAX_BLOCKS);
  assert.deepEqual([gaveUp.passed, gaveUp.block], [false, false]);
  assert.equal(proposalsVerdict(undefined, 0).block, true);
});

const hook = (log: string, message: string) =>
  spawnSync("node", ["--import", "tsx", join(import.meta.dirname, "proposals.ts"), "proposals-hook", log], {
    input: JSON.stringify({ last_assistant_message: message }),
    encoding: "utf8",
  });

test("the hook CLI exits 2 with the problem on stderr, logs each attempt, and exits 0 for a valid answer", () => {
  const log = join(mkdtempSync(join(tmpdir(), "proposals-hook-")), "gates.jsonl");
  const refused = hook(log, section(one("a", "No list.")));
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /"a" has no acceptance list/);
  const ok = hook(log, `${section(one("a"))}\nDISTRESS: gh is missing.\n`);
  assert.equal(ok.status, 0, ok.stderr);
  const lines = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.passed, l.checks]), [
    [false, [{ name: "proposals", ok: false }]],
    [true, [{ name: "proposals", ok: true }]],
  ]);
});

test("the hook CLI lets go after MAX_BLOCKS refusals and records the failed attempt", () => {
  const log = join(mkdtempSync(join(tmpdir(), "proposals-hook-")), "gates.jsonl");
  for (let i = 0; i < MAX_BLOCKS; i++) assert.equal(hook(log, "nothing").status, 2);
  assert.equal(hook(log, "nothing").status, 0);
  const lines = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, MAX_BLOCKS + 1);
  assert.equal(lines.at(-1).passed, false);
});

test("the check command exits 1 naming each problem, and the module imports without argv[1]", () => {
  const dir = mkdtempSync(join(tmpdir(), "proposals-check-"));
  const file = join(dir, "m.md");
  writeFileSync(file, "nothing");
  const checked = spawnSync("node", ["--import", "tsx", join(import.meta.dirname, "proposals.ts"), "check", file], { encoding: "utf8" });
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /no `## Proposed issues` section/);
  assert.equal(existsSync(file), true);
  const imported = spawnSync("node", ["--import", "tsx", "-e", `import(${JSON.stringify(join(import.meta.dirname, "proposals.ts"))}).then(() => process.exit(0))`], { encoding: "utf8" });
  assert.equal(imported.status, 0, imported.stderr);
});
