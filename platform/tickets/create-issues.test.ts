/** Tests the issue filing logic behind `pnpm tickets`, with `gh` faked. Run: pnpm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Outcome, Requirement } from "../../docs/roadmap";
import { createMissing, listIssueTitles } from "./create-issues";

function req(key: string, title: string, status?: Requirement["status"]): Requirement {
  return { key, title, description: "d", workType: "feature", team: "platform", target: "2026-Q4", status, acceptance: ["a"] };
}

function outcome(requirements: Requirement[]): Outcome {
  return { key: "O1", title: "t", description: "d", target: "2026-Q4", priority: 1, requirements };
}

interface Entry {
  title: string;
  pr?: boolean;
}

/** A fake gh: pages of entries, emulating --paginate (one @json line per issue, PRs filtered by the jq). */
function fakeGh(pages: Entry[][]) {
  const created: { title: string; labels: string[] }[] = [];
  const calls: string[][] = [];
  const gh = (args: string[], input?: string): string => {
    calls.push(args);
    if (args.includes("--paginate")) {
      return pages
        .flat()
        .filter((e) => !e.pr)
        .map((e) => JSON.stringify(e.title))
        .join("\n");
    }
    created.push(JSON.parse(input ?? "{}"));
    return "1";
  };
  return { gh, created, calls };
}

test("an existing title that is only on a later page is skipped", () => {
  const page1 = Array.from({ length: 100 }, (_, i) => ({ title: `other ${i}` }));
  const { gh, created } = fakeGh([page1, [{ title: "TL-1: First" }]]);
  const logs: string[] = [];
  const existing = listIssueTitles(gh, "o/r");
  createMissing([outcome([req("TL-1", "First")])], existing, gh, "o/r", (l) => logs.push(l));
  assert.deepEqual(created, []);
  assert.deepEqual(logs, ["skip  TL-1: First"]);
});

test("a pull request with the same title does not count as existing", () => {
  const { gh, created } = fakeGh([[{ title: "TL-2: Second", pr: true }]]);
  const logs: string[] = [];
  createMissing([outcome([req("TL-2", "Second")])], listIssueTitles(gh, "o/r"), gh, "o/r", (l) => logs.push(l));
  assert.equal(created.length, 1);
  assert.equal(created[0].title, "TL-2: Second");
  assert.deepEqual(created[0].labels, ["requirement", "feature", "o1"]);
  assert.deepEqual(logs, ["made  TL-2: Second"]);
});

test("a done requirement is not created or logged", () => {
  const { gh, created } = fakeGh([[]]);
  const logs: string[] = [];
  createMissing([outcome([req("TL-3", "Third", "done")])], listIssueTitles(gh, "o/r"), gh, "o/r", (l) => logs.push(l));
  assert.deepEqual(created, []);
  assert.deepEqual(logs, []);
});

test("empty output yields no titles, and the lookup paginates", () => {
  const { gh, calls } = fakeGh([[]]);
  assert.equal(listIssueTitles(gh, "o/r").size, 0);
  assert.ok(calls[0].includes("--paginate"));
});
