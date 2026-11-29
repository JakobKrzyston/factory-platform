/** Tests what the digest writes to its tracking issue, on fixtures: no network. Run: pnpm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import { END } from "../factory/factory";
import { digestPlan } from "./digest";
import { type StatusIssue, status } from "./status";

const now = new Date("2026-01-10T12:00:00Z");
const later = new Date("2026-01-10T13:00:00Z");
const at = (minutesBeforeNow: number) => new Date(now.getTime() - minutesBeforeNow * 60_000);
function issue(number: number, label: string, minutes: number): StatusIssue {
  return { number, title: `Title ${number}`, url: `https://github.com/o/r/issues/${number}`, label, labelledAt: at(minutes), lastAppComment: null, pr: null, mergeReady: false };
}
const bodyFor = (issues: StatusIssue[], when = now) => digestPlan(null, status(issues, when), when).body ?? "";

test("a new tracking issue gets the digest as its body and no comment", () => {
  const plan = digestPlan(null, status([issue(1, "factory:needs-human", 5)], now), now);
  assert.match(plan.body ?? "", /## Needs you\n\n- \[#1 Title 1\]/);
  assert.equal(plan.comment, null);
});

test("the same issues an hour later edit the ages but post nothing", () => {
  const issues = [issue(1, "factory:needs-human", 5)];
  const plan = digestPlan(bodyFor(issues), status(issues, later), later);
  assert.match(plan.body ?? "", /for 1h/);
  assert.equal(plan.comment, null);
});

test("nothing changed at all writes nothing", () => {
  const issues = [issue(1, "factory:needs-human", 5)];
  assert.deepEqual(digestPlan(bodyFor(issues), status(issues, now), now), { body: null, comment: null });
  assert.deepEqual(digestPlan(bodyFor([]), status([], now), now), { body: null, comment: null });
});

test("a new issue waiting is commented, naming it, with the whole digest", () => {
  const before = [issue(1, "factory:needs-human", 50)];
  const plan = digestPlan(bodyFor(before), status([...before, issue(2, END, 5)], now), now);
  assert.match(plan.comment ?? "", /^New since the last digest: #2\n\n## Needs you\n[\s\S]*## Waiting for merge/);
});

test("an issue that leaves the lists posts nothing", () => {
  const plan = digestPlan(bodyFor([issue(1, "factory:needs-human", 5), issue(2, END, 5)]), status([issue(2, END, 5)], now), now);
  assert.notEqual(plan.body, null);
  assert.equal(plan.comment, null);
});

test("an issue that moves section, or leaves and comes back, is new", () => {
  const previous = bodyFor([issue(1, "factory:needs-human", 50)]);
  assert.match(digestPlan(previous, status([issue(1, END, 5)], now), now).comment ?? "", /^New since the last digest: #1/);
  assert.match(digestPlan(previous, status([issue(1, "factory:needs-human", 5)], now), now).comment ?? "", /#1/);
});

test("a run that becomes stuck is new", () => {
  const issues = [issue(1, "factory:in-progress", 30)];
  const plan = digestPlan(bodyFor(issues), status(issues, new Date(now.getTime() + 60 * 60_000)), new Date(now.getTime() + 60 * 60_000));
  assert.match(plan.comment ?? "", /^New since the last digest: #1\n\n## Stuck/);
});

test("a body GitHub rewrote with CRLF line endings still counts as the same issues", () => {
  const issues = [issue(1, "factory:needs-human", 5)];
  const plan = digestPlan(bodyFor(issues).replaceAll("\n", "\r\n"), status(issues, now), now);
  assert.equal(plan.comment, null);
});

test("a body with no key block, such as one a person rewrote, treats every issue as new", () => {
  const plan = digestPlan("edited by hand", status([issue(1, "factory:needs-human", 5)], now), now);
  assert.match(plan.comment ?? "", /^New since the last digest: #1/);
});

test("an in-review PR that becomes merge-ready is new, so the owner hears there is something to approve", () => {
  const waiting = issue(2, END, 5);
  const plan = digestPlan(bodyFor([waiting]), status([{ ...waiting, mergeReady: true }], now), now);
  assert.match(plan.comment ?? "", /^New since the last digest: #2\n\n## Merge-ready/);
});
