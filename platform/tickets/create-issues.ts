/** Logic for `pnpm tickets`: list existing issue titles across all pages, then file the missing requirements.
 *  The `gh` call is injected so tests make no network request. */
import type { Outcome } from "../../docs/roadmap";
import { renderIssueBody } from "../../scripts/issue-body";

export type Gh = (args: string[], input?: string) => string;

/** Titles of every issue (all pages, pull requests excluded). */
export function listIssueTitles(gh: Gh, repo: string): Set<string> {
  const out = gh([
    "api",
    "--paginate",
    `repos/${repo}/issues?state=all&per_page=100`,
    "--jq",
    ".[] | select(.pull_request == null) | .title | @json",
  ]);
  const titles = new Set<string>();
  for (const line of out.split("\n")) {
    if (line.trim() === "") continue;
    titles.add(JSON.parse(line) as string);
  }
  return titles;
}

/** Files an issue for each requirement that is not done and has no issue of that title. */
export function createMissing(
  outcomes: Outcome[],
  existing: Set<string>,
  gh: Gh,
  repo: string,
  log: (line: string) => void = console.log,
): void {
  for (const o of outcomes) {
    for (const r of o.requirements) {
      if (r.status === "done") continue;
      const title = `${r.key}: ${r.title}`;
      if (existing.has(title)) {
        log(`skip  ${title}`);
        continue;
      }
      const body = renderIssueBody(o, r);
      gh(
        ["api", `repos/${repo}/issues`, "--input", "-", "--jq", ".number"],
        JSON.stringify({ title, body, labels: ["requirement", r.workType, o.key.toLowerCase()] }),
      );
      log(`made  ${title}`);
    }
  }
}
