/** Renders the GitHub issue body for one requirement. Pure: no `gh`, no side effects. */
import type { Outcome, Requirement } from "../docs/roadmap";

export function renderIssueBody(o: Outcome, r: Requirement): string {
  const afterMerge = r.afterMerge?.length ? ["", "## After merge (owner)", "", ...r.afterMerge.map((a) => `- [ ] ${a}`)] : [];
  return [
    `**Outcome:** ${o.key} — ${o.title}`,
    `**Type:** ${r.workType} · **Team:** ${r.team} · **Target:** ${r.target}`,
    "",
    r.description,
    "",
    "## Acceptance",
    "",
    ...r.acceptance.map((a) => `- [ ] ${a}`),
    ...afterMerge,
    "",
    `PRs for this issue should say \`Implements ${r.key}\` so Throughline reconciles them.`,
  ].join("\n");
}
