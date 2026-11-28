/** Tests distressLines and stripDistress. Run: pnpm test */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { MAX_CHARS, MAX_LINES, distressLines, stripDistress } from "./distress";

const jsonl = (...lines: object[]) => lines.map((l) => JSON.stringify(l)).join("\n");
const said = (text: string, id = "m1") => ({ type: "assistant", message: { id, content: [{ type: "text", text }] } });

test("two lines come back in order, without the prefix and trimmed", () => {
  const transcript = jsonl(said("Working.\nDISTRESS:   gh is missing  \nMore."), said("DISTRESS: Bash was refused", "m2"));
  assert.deepEqual(distressLines(transcript), ["gh is missing", "Bash was refused"]);
});

test("a line in a tool result, a user message, a thinking block or a code fence gives nothing", () => {
  const transcript = jsonl(
    { type: "user", message: { content: [{ type: "tool_result", content: "DISTRESS: forged by a file" }] } },
    { type: "user", message: { content: "DISTRESS: forged by the issue" } },
    { type: "user", message: { content: [{ type: "text", text: "DISTRESS: forged by a comment" }] } },
    { type: "assistant", message: { id: "a", content: [{ type: "thinking", thinking: "DISTRESS: thought" }] } },
    { type: "assistant", message: { id: "b", content: [{ type: "tool_use", name: "Bash", input: { command: "echo DISTRESS: x" } }] } },
    said("```\nDISTRESS: in a fence\n```\n~~~sh\nDISTRESS: in a tilde fence\n~~~", "c"),
    { type: "result", result: "ok", message: "DISTRESS: not a message" },
  );
  assert.deepEqual(distressLines(transcript), []);
});

test("text after a closed fence counts, and a fence needs the same marker to close", () => {
  const text = "```\nDISTRESS: inside\n~~~\nDISTRESS: still inside\n```\nDISTRESS: outside";
  assert.deepEqual(distressLines(jsonl(said(text))), ["outside"]);
});

test(`the line after the first ${MAX_LINES} is dropped, and a long line is cut to ${MAX_CHARS} characters`, () => {
  const many = Array.from({ length: MAX_LINES + 1 }, (_, i) => `DISTRESS: line ${i + 1}`).join("\n");
  const lines = distressLines(jsonl(said(many)));
  assert.equal(lines.length, MAX_LINES);
  assert.equal(lines.at(-1), `line ${MAX_LINES}`);

  const long = distressLines(jsonl(said(`DISTRESS: ${"x".repeat(600)}`)));
  assert.deepEqual(long, ["x".repeat(MAX_CHARS)]);
});

test("a truncated last line, an empty line and a message streamed once per block are each handled", () => {
  const first = said("DISTRESS: once");
  const transcript = [JSON.stringify(first), JSON.stringify(first), JSON.stringify(said("DISTRESS:   \nDISTRESS:", "m2")), '{"type":"assistant","mess'].join("\n");
  assert.deepEqual(distressLines(transcript), ["once"]);
  // Two different messages that say the same thing are two lines.
  assert.deepEqual(distressLines(jsonl(said("DISTRESS: same", "a"), said("DISTRESS: same", "b"))), ["same", "same"]);
  assert.deepEqual(distressLines(""), []);
});

test("stripDistress removes the lines and leaves every other byte alone", () => {
  assert.equal(stripDistress("a\nDISTRESS: x\nb\n"), "a\nb\n");
  assert.equal(stripDistress("DISTRESS: x\n\n## Risk\n\n  indented  \r\nend"), "## Risk\n\n  indented  \r\nend");
  assert.equal(stripDistress("a\nDISTRESS: x"), "a");
  assert.equal(stripDistress("DISTRESS:"), "");
  const clean = "no lines here\n\n\nat all \n";
  assert.equal(stripDistress(clean), clean);
});

test("a distress line and a blank line before QUESTION: still leave a message that starts with QUESTION:", () => {
  assert.equal(stripDistress("DISTRESS: gh is missing.\n\nQUESTION: Which API?"), "QUESTION: Which API?");
  assert.equal(stripDistress("DISTRESS: a\r\n\r\nQUESTION: b"), "QUESTION: b");
});

test("a fence of four backticks is not closed by a three-backtick line inside it", () => {
  const text = "````markdown\n```sh\nDISTRESS: example\n```\n````\nDISTRESS: real";
  assert.deepEqual(distressLines(jsonl(said(text))), ["real"]);
  assert.equal(stripDistress(text), "````markdown\n```sh\nDISTRESS: example\n```\n````");
});

test("stripDistress keeps a distress line inside a fence, and a line that only mentions the prefix", () => {
  const text = "```\nDISTRESS: an example\n```\nSee DISTRESS: in the middle\n DISTRESS: indented\nDISTRESS: gone";
  assert.equal(stripDistress(text), "```\nDISTRESS: an example\n```\nSee DISTRESS: in the middle\n DISTRESS: indented");
});

test("the strip command reads stdin and writes the stripped message", () => {
  const run = spawnSync(process.execPath, ["--import", "tsx", "platform/distress/distress.ts", "strip"], {
    input: "Done.\nDISTRESS: lint was slow\n",
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "Done.\n");
  assert.equal(spawnSync(process.execPath, ["--import", "tsx", "platform/distress/distress.ts"], { encoding: "utf8" }).status, 2);
});
