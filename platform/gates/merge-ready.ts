/** The `merge-ready` label on factory pull requests (#143): on while the current head has a passing `review`
 *  status (TL-34), green required checks, a complete description and no unresolved review thread, off otherwise.
 *  No model decides it. Exports LABEL, notReady, labelChange, agentPart and readHead; run as a CLI it sets or
 *  removes the label.
 *
 *  tsx platform/gates/merge-ready.ts <owner/repo> <pr|--all> [--dry-run]
 *      --all     every open PR in the repository
 *      --dry-run prints each verdict and changes nothing
 *
 *  Needs `gh` signed in; setting the label needs `pull-requests: write` (.github/workflows/merge-ready.yml). */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { descriptionProblems } from "./pr-description";
import { isFactoryPr, type Pr } from "./review-status";

/** The label. Not `factory:`-prefixed: those are issue states, and this is on the PR. */
export const LABEL = "merge-ready";

/** A pull request as the REST API returns it, with the fields the rule and the batch pass read. */
export type ReadyPr = Pr & {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  draft: boolean;
  additions: number;
  deletions: number;
  changed_files: number;
  labels: { name: string }[];
  base: { ref: string };
};

/** What the rule reads about a pull request's current head. */
export type Head = {
  pr: ReadyPr;
  /** The status contexts the base branch's rulesets require. */
  required: string[];
  /** Every commit status and the newest check run of each name on the head. `success` passes. */
  results: { context: string; state: string }[];
  unresolvedThreads: number;
  /** The newest comment by the PR's author that is a review (`Reviewed unattended at`), for the batch pass. */
  reviewComment: string | null;
};

/** The part of a PR body the agent wrote: run-issue.sh's footer, after a rule, would count as text under the
 *  last section.
 *
 *  Args:
 *    body: the whole PR body.
 *  Returns: the body up to the footer, with Unix line endings. */
export function agentPart(body: string): string {
  return body.replace(/\r\n?/g, "\n").split("\n---\n\nOpened unattended by")[0];
}

/** Lists why a pull request's current head does not qualify for the label.
 *
 *  Args:
 *    head: the pull request and what was read at its head.
 *  Returns: one reason per unmet condition; empty when the PR is merge-ready. */
export function notReady(head: Head): string[] {
  if (!isFactoryPr(head.pr)) return ["not a factory PR"];
  const short = head.pr.head.sha.slice(0, 7);
  const reasons: string[] = [];
  // `review` is listed even if a ruleset stops requiring it: the label promises TL-34's review passed.
  for (const context of new Set(["review", ...head.required])) {
    const failing = head.results.filter((r) => r.context === context && r.state !== "success");
    if (!head.results.some((r) => r.context === context)) reasons.push(`${context} has not reported on ${short}`);
    else if (failing.length > 0) reasons.push(`${context} is ${failing[0].state} on ${short}`);
  }
  reasons.push(...descriptionProblems(agentPart(head.pr.body ?? "")));
  const threads = head.unresolvedThreads;
  if (threads > 0) reasons.push(`${threads} unresolved review thread${threads > 1 ? "s" : ""}`);
  return reasons;
}

/** Works out the label edit that makes a PR's labels match the rule.
 *
 *  Args:
 *    head: the pull request and what was read at its head.
 *  Returns: `add`, `remove`, or null when the label is already right. */
export function labelChange(head: Head): "add" | "remove" | null {
  const has = head.pr.labels.some((l) => l.name === LABEL);
  const ready = notReady(head).length === 0;
  if (ready === has) return null;
  return ready ? "add" : "remove";
}

function gh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** `gh api --paginate` on a list, with `jq` picking the items out of each page. */
function list<T>(path: string, jq = ".[]"): T[] {
  return gh(["api", "--paginate", path, "--jq", `${jq} | tojson`]).split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

const THREADS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { nodes { isResolved } } } }
}`;

/** Reads a pull request and its current head from GitHub, with GET requests and one GraphQL query.
 *
 *  Args:
 *    repo: the repository as `owner/repo`.
 *    number: the pull request's number.
 *  Returns: what notReady needs.
 *  Raises: whatever `gh` throws when GitHub cannot be read. */
export function readHead(repo: string, number: number): Head {
  const pr: ReadyPr = JSON.parse(gh(["api", `repos/${repo}/pulls/${number}`]));
  const sha = pr.head.sha;
  const required = list<string>(
    `repos/${repo}/rules/branches/${encodeURIComponent(pr.base.ref)}`,
    '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context',
  );
  // The combined status already holds only the newest status of each context.
  const statuses = list<{ context: string; state: string }>(`repos/${repo}/commits/${sha}/status`, ".statuses[] | {context, state}");
  const runs = list<{ id: number; name: string; status: string; conclusion: string | null }>(
    `repos/${repo}/commits/${sha}/check-runs?per_page=100`,
    ".check_runs[] | {id, name, status, conclusion}",
  );
  // A rerun is a new check run of the same name, and only the newest counts. Neutral and skipped pass, as GitHub
  // counts them for a required check.
  const newest = new Map(runs.sort((a, b) => a.id - b.id).map((r) => [r.name, r]));
  const checks = [...newest.values()].map((r) => ({
    context: r.name,
    state: r.status !== "completed" ? "pending" : ["success", "neutral", "skipped"].includes(r.conclusion ?? "") ? "success" : String(r.conclusion),
  }));
  const comments = list<{ user: { login: string } | null; body: string | null; created_at: string }>(
    `repos/${repo}/issues/${number}/comments?per_page=100`,
  );
  const reviewComment =
    comments
      .filter((c) => c.user?.login === pr.user?.login && (c.body ?? "").includes("Reviewed unattended at `"))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .at(-1)?.body ?? null;
  const [owner, name] = repo.split("/");
  const unresolvedThreads = Number(
    gh([
      "api", "graphql", "-f", `query=${THREADS}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`,
      "--jq", "[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)] | length",
    ]),
  );
  return { pr, required, results: [...statuses, ...checks], unresolvedThreads, reviewComment };
}

/** Adds or removes the label on a pull request.
 *
 *  Args:
 *    repo: the repository as `owner/repo`.
 *    number: the pull request's number.
 *    change: what labelChange returned, other than null. */
export function setLabel(repo: string, number: number, change: "add" | "remove"): void {
  if (change === "add") gh(["api", "--method", "POST", `repos/${repo}/issues/${number}/labels`, "-f", `labels[]=${LABEL}`, "--silent"]);
  else gh(["api", "--method", "DELETE", `repos/${repo}/issues/${number}/labels/${LABEL}`, "--silent"]);
}

// realpath: import.meta.url has symlinks resolved and argv[1] does not.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [repo, target, flag] = process.argv.slice(2);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || !/^(\d+|--all)$/.test(target ?? "") || (flag !== undefined && flag !== "--dry-run")) {
    console.error("usage: tsx platform/gates/merge-ready.ts <owner/repo> <pr|--all> [--dry-run]");
    process.exit(2);
  }
  const numbers = target === "--all" ? list<number>(`repos/${repo}/pulls?state=open&per_page=100`, ".[].number") : [Number(target)];
  for (const number of numbers) {
    const head = readHead(repo, number);
    const reasons = notReady(head);
    const change = labelChange(head);
    if (change && !flag) setLabel(repo, number, change);
    const verdict = reasons.length === 0 ? "merge-ready" : `not merge-ready: ${reasons.join("; ")}`;
    console.log(`#${number} ${verdict}${change ? (flag ? `; would ${change} the label` : `; label ${change === "add" ? "added" : "removed"}`) : ""}`);
  }
}
