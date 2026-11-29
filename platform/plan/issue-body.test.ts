/** Tests that the issue body puts owner-only items under `## After merge (owner)`. Run: pnpm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Outcome, Requirement } from "../../docs/roadmap";
import { renderIssueBody } from "../../scripts/issue-body";

const outcome = { key: "OUT-9", title: "An outcome" } as Outcome;

function req(extra: Partial<Requirement>): Requirement {
  return {
    key: "TL-99",
    title: "A requirement",
    description: "Does a thing.",
    workType: "feature",
    team: "platform",
    target: "2026-Q4",
    acceptance: ["It builds.", "It is tested."],
    ...extra,
  } as Requirement;
}

test("owner items render once, after the acceptance list and before the Implements line", () => {
  const body = renderIssueBody(outcome, req({ afterMerge: ["Run the bench."] }));
  const heading = "## After merge (owner)";
  assert.strictEqual(body.split(heading).length, 2);
  const acceptance = body.indexOf("## Acceptance");
  const lastAcceptance = body.indexOf("- [ ] It is tested.");
  const section = body.indexOf(heading);
  const implements_ = body.indexOf("Implements TL-99");
  assert.ok(acceptance >= 0 && acceptance < lastAcceptance);
  assert.ok(lastAcceptance < section && section < implements_);
  assert.ok(body.includes("- [ ] Run the bench."));
});

test("no owner section without afterMerge", () => {
  assert.ok(!renderIssueBody(outcome, req({})).includes("After merge"));
});

test("no owner section for an empty afterMerge", () => {
  assert.ok(!renderIssueBody(outcome, req({ afterMerge: [] })).includes("After merge"));
});
