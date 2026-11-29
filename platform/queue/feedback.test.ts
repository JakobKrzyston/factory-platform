import assert from "node:assert/strict";
import { test } from "node:test";
import { feedback, type Comment, type InlineComment, type Review } from "./feedback.js";

const HEAD = "2026-11-29T10:00:00Z";
const BOT = "app[bot]";
const comment = (login: string, assoc: string, created_at: string, body: string): Comment => ({
  user: { login },
  author_association: assoc,
  body,
  created_at,
});

test("trusted comments after the head are included", () => {
  for (const assoc of ["OWNER", "MEMBER", "COLLABORATOR"]) {
    const out = feedback([], [], [comment("p", assoc, "2026-11-29T11:00:00Z", "fix it")], HEAD, BOT);
    assert.match(out, /fix it/);
  }
});

test("untrusted authors are excluded", () => {
  const cs = [
    comment("a", "CONTRIBUTOR", "2026-11-29T11:00:00Z", "nope1"),
    comment("b", "NONE", "2026-11-29T11:00:00Z", "nope2"),
    comment(BOT, "NONE", "2026-11-29T11:00:00Z", "nope3 without the heading"),
    comment("other[bot]", "NONE", "2026-11-29T11:00:00Z", "## Findings\n\nnope4"),
  ];
  assert.equal(feedback([], [], cs, HEAD, BOT), "");
});

test("trusted comments at or before the head are excluded, and so are empty bodies", () => {
  const cs = [
    comment("p", "OWNER", "2026-11-29T09:00:00Z", "old"),
    comment("p", "OWNER", HEAD, "same time"),
    comment("p", "OWNER", "2026-11-29T11:00:00Z", "  "),
  ];
  assert.equal(feedback([], [], cs, HEAD, BOT), "");
});

test("the App's newest comment with a Findings section is included whatever its age", () => {
  const cs = [
    comment(BOT, "NONE", "2026-11-28T01:00:00Z", "## Findings\n\n- first"),
    comment(BOT, "NONE", "2026-11-28T02:00:00Z", "## Findings\n\n- second"),
    comment(BOT, "NONE", "2026-11-28T03:00:00Z", "just a note"),
  ];
  const out = feedback([], [], cs, HEAD, BOT);
  assert.match(out, /second/);
  assert.doesNotMatch(out, /first|just a note/);
});

test("output is oldest first across the three sources, and inline comments carry path and line", () => {
  const reviews: Review[] = [
    { user: { login: "p" }, author_association: "OWNER", body: "summary", submitted_at: "2026-11-29T12:00:00Z" },
  ];
  const inline: InlineComment[] = [
    { user: { login: "p" }, author_association: "OWNER", body: "inline", created_at: "2026-11-29T11:00:00Z", path: "a/b.ts", line: 7 },
  ];
  const cs = [
    comment("p", "MEMBER", "2026-11-29T13:00:00Z", "conversation"),
    comment(BOT, "NONE", "2026-11-28T00:00:00Z", "## Findings\n\n- x"),
  ];
  const out = feedback(reviews, inline, cs, HEAD, BOT);
  const order = ["- x", "inline", "summary", "conversation"].map((s) => out.indexOf(s));
  assert.ok(order.every((i) => i >= 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(out, /a\/b\.ts:7/);
});

test("empty input", () => {
  assert.equal(feedback([], [], [], HEAD, BOT), "");
});
