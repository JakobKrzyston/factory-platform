/** Tests the `merge-ready` label rule (#143): every condition on the current head, the footer that must not count
 *  as a description, and the label coming off when the head moves. Run: pnpm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import { type Head, LABEL, labelChange, notReady } from "./merge-ready";

const A = "a".repeat(40);
const B = "b".repeat(40);
const BODY = [
  "## What was built",
  "",
  "A thing.",
  "",
  "## Risk",
  "",
  "Two-way door. Blast radius: the queue digest.",
  "",
  "## Evidence",
  "",
  "`pnpm test` passes.",
].join("\n");
const FOOTER = "\n\n---\n\nOpened unattended by `scripts/run-issue.sh` in [factory-platform](https://example). A human reviews and merges.\n\n| Run | `x` |\n\nCloses #7";
const GREEN = ["review", "checks", "benchmark"].map((context) => ({ context, state: "success" }));

/** A factory PR at `sha` whose head passes everything, with `over` applied. */
function head(over: Partial<Head> = {}, sha = A, labels: string[] = []): Head {
  return {
    pr: {
      number: 7,
      title: "Resolve #7: a thing",
      body: BODY + FOOTER,
      html_url: "https://github.com/o/r/pull/7",
      draft: true,
      additions: 10,
      deletions: 2,
      changed_files: 1,
      labels: labels.map((name) => ({ name })),
      user: { login: "factory-application[bot]", type: "Bot" },
      head: { ref: "factory/issue-7-20261129T000000Z-abc", sha, repo: { full_name: "o/r" } },
      base: { ref: "main", repo: { full_name: "o/r" } },
    },
    required: ["checks", "benchmark", "review"],
    results: GREEN,
    unresolvedThreads: 0,
    reviewComment: null,
    ...over,
  };
}

test("a factory PR whose head passes every condition is merge-ready", () => {
  assert.deepEqual(notReady(head()), []);
  assert.equal(labelChange(head()), "add");
  assert.equal(labelChange(head({}, A, [LABEL])), null);
});

test("the review status must pass, even if no ruleset requires it", () => {
  const pending = GREEN.map((r) => (r.context === "review" ? { ...r, state: "pending" } : r));
  assert.deepEqual(notReady(head({ results: pending })), ["review is pending on aaaaaaa"]);
  assert.deepEqual(notReady(head({ required: ["checks"], results: GREEN.filter((r) => r.context !== "review") })), [
    "review has not reported on aaaaaaa",
  ]);
});

test("every required check must have reported and passed", () => {
  const failed = GREEN.map((r) => (r.context === "checks" ? { ...r, state: "failure" } : r));
  assert.deepEqual(notReady(head({ results: failed })), ["checks is failure on aaaaaaa"]);
  assert.deepEqual(notReady(head({ results: GREEN.filter((r) => r.context !== "benchmark") })), ["benchmark has not reported on aaaaaaa"]);
  // A status and a check run of the same name: both must pass.
  assert.deepEqual(notReady(head({ results: [...GREEN, { context: "checks", state: "error" }] })), ["checks is error on aaaaaaa"]);
  // A check nobody requires does not hold the label.
  assert.deepEqual(notReady(head({ results: [...GREEN, { context: "cross-review", state: "failure" }] })), []);
});

test("the description must have its risk and evidence, and run-issue.sh's footer does not count as evidence", () => {
  const noEvidence = BODY.replace("`pnpm test` passes.", "") + FOOTER;
  assert.deepEqual(notReady(head({ pr: { ...head().pr, body: noEvidence } })), ["The Evidence section is empty."]);
  const noDoor = (BODY + FOOTER).replace("Two-way door. ", "");
  assert.deepEqual(notReady(head({ pr: { ...head().pr, body: noDoor } })), ["The Risk section does not say one-way door or two-way door."]);
  assert.deepEqual(notReady(head({ pr: { ...head().pr, body: (BODY + FOOTER).replace(/\n/g, "\r\n") } })), []);
});

test("an unresolved review thread holds the label", () => {
  assert.deepEqual(notReady(head({ unresolvedThreads: 2 })), ["2 unresolved review threads"]);
});

test("only a factory PR is labelled", () => {
  const person = { ...head().pr, user: { login: "owner", type: "User" } };
  assert.deepEqual(notReady(head({ pr: person })), ["not a factory PR"]);
  assert.equal(labelChange(head({ pr: { ...person, labels: [{ name: LABEL }] } })), "remove");
});

test("a PR whose head moves loses the label: the checks of the old head do not carry over", () => {
  // Read at B, the statuses on B: none have reported yet.
  const moved = head({ results: [] }, B, [LABEL]);
  assert.equal(labelChange(moved), "remove");
  assert.match(notReady(moved).join("; "), /review has not reported on bbbbbbb/);
});
