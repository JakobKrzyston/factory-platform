/** Tests the Verification section's parser and the spec role's Stop hook (#88). Run: pnpm test */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { specVerdict } from "./spec-hook";
import { MAX_BLOCKS } from "./stop-hook";
import { parseVerification } from "./verification";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const spec = (verification: string) => `## Goal\nG\n\n## Tests\nT\n\n${verification}\n\n## Out of scope\nNothing.\n`;
const problems = (text: string) => {
  const result = parseVerification(text);
  assert.ok("problems" in result, JSON.stringify(result));
  return result.problems;
};

test("a fenced block of one line is the command, whatever shell tag it has", () => {
  for (const tag of ["sh", "bash", "shell"]) {
    assert.deepEqual(parseVerification(spec(`## Verification\n\`\`\`${tag}\n  pnpm test  \n\`\`\``)), { command: "pnpm test" });
  }
});

test("None: with a reason is accepted", () => {
  assert.deepEqual(parseVerification(spec("## Verification\nNone: prose only")), { none: "prose only" });
});

test("CRLF line endings pass", () => {
  const text = spec("## Verification\n```sh\npnpm test\n```").replace(/\n/g, "\r\n");
  assert.deepEqual(parseVerification(text), { command: "pnpm test" });
  assert.deepEqual(parseVerification(spec("## Verification\nNone: prose only").replace(/\n/g, "\r\n")), { none: "prose only" });
});

test("a spec with no section is refused", () => {
  assert.match(problems("## Goal\nG\n")[0], /no `## Verification` section/);
});

test("a heading inside a code fence is text, not a section", () => {
  assert.match(problems("## Goal\n```md\n## Verification\n```sh\nx\n```\n```\n")[0], /no `## Verification` section/);
});

test("a block inside a fence nested in another section does not count", () => {
  const text = "## Tests\n````md\n```sh\nx\n```\n````\n\n## Verification\nNone: prose only\n";
  assert.deepEqual(parseVerification(text), { none: "prose only" });
});

test("an empty section is refused", () => {
  assert.match(problems(spec("## Verification\n"))[0], /section is empty/);
});

test("more than one block is refused", () => {
  assert.match(problems(spec("## Verification\n```sh\na\n```\n```sh\nb\n```"))[0], /more than one fenced block/);
});

test("more than one line in the block is refused, blank lines aside", () => {
  assert.match(problems(spec("## Verification\n```sh\na\n\nb\n```"))[0], /has 2 lines/);
  assert.match(problems(spec("## Verification\n```sh\n\n```"))[0], /is empty/);
});

test("both a block and None: is refused", () => {
  assert.match(problems(spec("## Verification\n```sh\na\n```\nNone: why"))[0], /both a fenced block and a `None:` line/);
});

test("a block with another tag, or none, is refused", () => {
  assert.match(problems(spec("## Verification\n```python\na\n```"))[0], /tagged `python`/);
  assert.match(problems(spec("## Verification\n```\na\n```"))[0], /not tagged/);
});

test("None: without text, or prose without either, is refused", () => {
  assert.match(problems(spec("## Verification\nNone:"))[0], /no text after it/);
  assert.match(problems(spec("## Verification\nRun the tests."))[0], /neither a fenced `sh` block nor a `None: <why>` line/);
});

test("the verdict blocks a bad spec until MAX_BLOCKS and a missing message fails closed", () => {
  assert.equal(specVerdict("## Goal\nG", 0).block, true);
  assert.equal(specVerdict(undefined, 0).block, true);
  assert.equal(specVerdict(spec("## Verification\nNone: x"), 0).passed, true);
  assert.deepEqual(specVerdict("## Goal\nG", MAX_BLOCKS), { passed: false, block: false, message: `Gave up after ${MAX_BLOCKS} blocked attempts.` });
});

const made: string[] = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** Starts spec-hook.ts as Claude Code does, with the Stop input on stdin. */
function hook(message: string, earlier = 0) {
  const dir = mkdtempSync(join(tmpdir(), "spec-hook-"));
  made.push(dir);
  const log = join(dir, "gates.jsonl");
  for (let i = 0; i < earlier; i++) appendFileSync(log, `${JSON.stringify({ passed: false })}\n`);
  const run = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "platform/gates/spec-hook.ts"), log], {
    cwd: ROOT,
    input: JSON.stringify({ hook_event_name: "Stop", last_assistant_message: message }),
    encoding: "utf8",
  });
  const lines = (existsSync(log) ? readFileSync(log, "utf8") : "").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { run, lines: lines.slice(earlier) };
}

test("the hook blocks a spec without the section, naming the problem, and logs the attempt", () => {
  const { run, lines } = hook("## Goal\nG");
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /no `## Verification` section/);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].passed, false);
  assert.deepEqual(lines[0].checks, [{ name: "verification", ok: false }]);
});

test("the hook lets a valid spec through, code or docs", () => {
  assert.equal(hook(spec("## Verification\n```sh\npnpm test\n```")).run.status, 0);
  const docs = hook("## Goal\nG\n\n## Checks\npnpm test\n\n## Verification\nNone: prose only").run;
  assert.equal(docs.status, 0, docs.stderr);
});

test("the hook lets a QUESTION: through, also after a DISTRESS: line (#87)", () => {
  assert.equal(hook("QUESTION: which one?").run.status, 0);
  assert.equal(hook("DISTRESS: git was refused.\n\nQUESTION: which one?").run.status, 0);
});

test("the hook gives up after MAX_BLOCKS", () => {
  const { run } = hook("## Goal\nG", MAX_BLOCKS);
  assert.equal(run.status, 0);
  assert.match(run.stderr, /Gave up/);
});

test("the CLI exits 1 with the problems on stderr for a bad spec and 0 for a good one", () => {
  const dir = mkdtempSync(join(tmpdir(), "verification-"));
  made.push(dir);
  const file = join(dir, "spec.md");
  const cli = () => spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "platform/gates/verification.ts"), file], { cwd: ROOT, encoding: "utf8" });
  writeFileSync(file, "## Goal\nG\n");
  const bad = cli();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /no `## Verification` section/);
  writeFileSync(file, spec("## Verification\nNone: prose only"));
  assert.equal(cli().status, 0);
});
