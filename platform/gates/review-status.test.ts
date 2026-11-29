/** Tests the `review` status (TL-34): pending until the factory's review of its newest commit posts, failing on a
 *  blocking finding, passing once a new head gets a clean review, and overridable by the owner only. Run: pnpm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import { type Comment, type Commit, type Pr, reviewStatus } from "./review-status";

const BOT = { login: "factory-application[bot]", type: "Bot" };
const OWNER = { login: "owner", type: "User" };
const RULES = [{ id: "R-1", title: "Tests" }];
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

const pr = (head: string, over: Partial<Pr> = {}): Pr => ({
  user: BOT,
  head: { ref: "factory/issue-61-20261112T160618Z", sha: head, repo: { full_name: "o/r" } },
  base: { repo: { full_name: "o/r" } },
  ...over,
});
const commit = (sha: string, user = BOT): Commit => ({ sha, author: user, committer: user });
const comment = (body: string, at: string, user = BOT, author_association = "NONE"): Comment => ({ user, author_association, body, created_at: at });
const review = (sha: string, findings: string, at: string) =>
  comment(`## Review\n\n## Findings\n\n${findings}\n\n---\n\nReviewed unattended at \`${sha}\` by the factory's review agent.`, at);

const BLOCKING = "- [R-1] platform/x.test.ts:1 — blocking: the file is missing";
const NIT = "- [no rule] platform/x.ts:3 — nit: a long line";

test("a head with no review yet stays pending", () => {
  const status = reviewStatus(pr(A), [commit(A)], [], RULES);
  assert.equal(status.state, "pending");
  assert.match(status.description, /review of aaaaaaa/);
});

test("a blocking finding fails the status, and a clean review of a new head passes it", () => {
  const first = [review(A, BLOCKING, "2026-11-12T16:08:15Z")];
  assert.deepEqual(reviewStatus(pr(A), [commit(A)], first, RULES), {
    state: "failure",
    description: "The review of aaaaaaa has 1 blocking finding. Owner: /review-override aaaaaaa",
  });

  // The rework pushes B: the old review is of A, so B waits for its own.
  assert.equal(reviewStatus(pr(B), [commit(A), commit(B)], first, RULES).state, "pending");
  const second = [...first, review(B, NIT, "2026-11-12T17:38:14Z")];
  assert.equal(reviewStatus(pr(B), [commit(A), commit(B)], second, RULES).state, "success");
});

test("the word blocking in a finding's prose is not a blocking finding", () => {
  const comments = [review(A, "- [no rule] x.ts:1 — nit: this is not blocking: just a name", "2026-11-12T16:08:15Z")];
  assert.equal(reviewStatus(pr(A), [commit(A)], comments, RULES).state, "success");
});

test("a person's commits after the factory's are covered by the factory's review of its own", () => {
  const commits = [commit(A), commit(B, OWNER)];
  assert.equal(reviewStatus(pr(B), commits, [review(A, NIT, "2026-11-12T16:08:15Z")], RULES).state, "success");
  assert.equal(reviewStatus(pr(B), commits, [review(A, BLOCKING, "2026-11-12T16:08:15Z")], RULES).state, "failure");
});

test("only the PR's author can post the review, and the newest review of the commit counts", () => {
  const forged = { ...review(A, NIT, "2026-11-12T16:09:00Z"), user: OWNER };
  assert.equal(reviewStatus(pr(A), [commit(A)], [forged], RULES).state, "pending");
  const reviewedTwice = [review(A, NIT, "2026-11-12T16:08:15Z"), review(A, BLOCKING, "2026-11-12T16:20:00Z")];
  assert.equal(reviewStatus(pr(A), [commit(A)], reviewedTwice, RULES).state, "failure");
});

test("only the owner overrides, and only for the commit the override names", () => {
  const blocked = [review(A, BLOCKING, "2026-11-12T16:08:15Z")];
  const by = (association: string, body = "/review-override aaaaaaa the test is in #67") =>
    comment(body, "2026-11-12T16:10:00Z", OWNER, association);

  assert.deepEqual(reviewStatus(pr(A), [commit(A)], [...blocked, by("OWNER")], RULES), {
    state: "success",
    description: "Overridden by owner for aaaaaaa",
  });
  assert.equal(reviewStatus(pr(A), [commit(A)], [...blocked, by("COLLABORATOR")], RULES).state, "failure");
  assert.equal(reviewStatus(pr(A), [commit(A)], [...blocked, by("OWNER", "/review-override aaaa")], RULES).state, "failure");
  assert.equal(reviewStatus(pr(A), [commit(A)], [...blocked, by("OWNER", "I agree: /review-override aaaaaaa")], RULES).state, "failure");
  // A failed review run leaves the head pending, and the override releases it too.
  assert.equal(reviewStatus(pr(A), [commit(A)], [by("OWNER")], RULES).state, "success");
  // A rework by the factory is a new commit, which the old override does not cover.
  assert.equal(reviewStatus(pr(C), [commit(A), commit(C)], [...blocked, by("OWNER")], RULES).state, "pending");
});

test("a PR the factory did not open passes at once", () => {
  const person = reviewStatus(pr(A, { user: OWNER }), [commit(A, OWNER)], [], RULES);
  assert.deepEqual(person, { state: "success", description: "Not a factory PR" });
  const notFactoryBranch = pr(A, { head: { ref: "tl/34-review-gate", sha: A, repo: { full_name: "o/r" } } });
  assert.equal(reviewStatus(notFactoryBranch, [commit(A)], [], RULES).state, "success");
  const fromFork = pr(A, { head: { ref: "factory/issue-1-x", sha: A, repo: { full_name: "fork/r" } } });
  assert.equal(reviewStatus(fromFork, [commit(A)], [], RULES).state, "success");
});
