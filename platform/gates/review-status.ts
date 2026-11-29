/** The `review` commit status on factory pull requests (TL-34): unmet until the factory's review of the newest
 *  commit it pushed has posted with no `blocking` finding, or the owner has overridden it. Exports reviewStatus
 *  and OVERRIDE; run as a CLI it reads one PR from GitHub and sets the status on its head.
 *
 *  tsx platform/gates/review-status.ts <owner/repo> <pr> [--dry-run]
 *      --dry-run prints `<state>\t<description>` and sets nothing.
 *
 *  Needs `gh` signed in; setting the status needs `statuses: write` (.github/workflows/review.yml). */
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { RULES_PATH, type Rule, checkReview, parseRules } from "../standards/standards";

/** The first line of the owner's comment that overrides the review of one factory commit. */
export const OVERRIDE = "/review-override";

type User = { login: string; type?: string } | null;

export type Pr = { user: User; head: { ref: string; sha: string; repo: { full_name: string } | null }; base: { repo: { full_name: string } } };
export type Commit = { sha: string; author: User; committer: User };
export type Comment = { user: User; author_association: string; body: string | null; created_at: string };
export type Status = { state: "pending" | "success" | "failure"; description: string };

const REVIEWED_AT = /Reviewed unattended at `([0-9a-f]{40})`/g;

/** True for a pull request a Bot opened from a `factory/` branch of this repository, as run-issue.sh does.
 *
 *  Args:
 *    pr: the pull request, as the REST API returns it.
 *  Returns: whether it is the factory's. */
export function isFactoryPr(pr: Pr): boolean {
  return pr.user?.type === "Bot" && pr.head.repo?.full_name === pr.base.repo.full_name && pr.head.ref.startsWith("factory/");
}

/** Decides the `review` status of a pull request's head.
 *
 *  A factory PR is one a Bot opened from a `factory/` branch of this repository, as run-issue.sh does. Its
 *  status follows the newest commit the factory pushed: a person's commits after it are covered by the person's
 *  own approval, and a new factory commit (a rework) needs a new review. The review is the newest comment by the
 *  PR's author that says `Reviewed unattended at <that commit>`. The repository owner overrides it with a comment
 *  whose first line is `/review-override <commit>`, the commit's first 7 or more characters.
 *
 *  Args:
 *    pr: the pull request, as the REST API returns it.
 *    commits: its commits, oldest first.
 *    comments: its conversation comments.
 *    rules: the standing rules, which checkReview needs to read the findings.
 *  Returns: the state and a description of at most 140 characters, GitHub's limit. */
export function reviewStatus(pr: Pr, commits: Commit[], comments: Comment[], rules: Rule[]): Status {
  if (!isFactoryPr(pr)) return { state: "success", description: "Not a factory PR" };
  const bot = pr.user?.login ?? "";

  const byFactory = (c: Commit) => c.author?.login === bot || c.committer?.login === bot;
  const sha = [...commits].reverse().find(byFactory)?.sha ?? pr.head.sha;
  const short = sha.slice(0, 7);

  const override = comments.find((c) => {
    const [command, commit] = (c.body ?? "").split("\n")[0].trim().split(/\s+/);
    return c.author_association === "OWNER" && command === OVERRIDE && commit?.length >= 7 && sha.startsWith(commit);
  });
  if (override) return { state: "success", description: `Overridden by ${override.user?.login ?? "the owner"} for ${short}` };

  const reviews = comments
    .filter((c) => c.user?.login === bot && [...(c.body ?? "").matchAll(REVIEWED_AT)].at(-1)?.[1] === sha)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const review = reviews.at(-1);
  if (!review) return { state: "pending", description: `Waiting for the factory's review of ${short}. Owner: ${OVERRIDE} ${short}` };

  const blocking = checkReview(review.body ?? "", rules).findings.filter((f) => f.severity === "blocking").length;
  if (blocking) {
    return { state: "failure", description: `The review of ${short} has ${blocking} blocking finding${blocking > 1 ? "s" : ""}. Owner: ${OVERRIDE} ${short}` };
  }
  return { state: "success", description: `The review of ${short} has no blocking finding` };
}

/** Calls `gh api` on every page of a list and returns the items. */
function list<T>(path: string): T[] {
  const out = execFileSync("gh", ["api", "--paginate", path, "--jq", ".[] | tojson"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

// realpath: import.meta.url has symlinks resolved and argv[1] does not.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [repo, number, flag] = process.argv.slice(2);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || !/^\d+$/.test(number ?? "") || (flag !== undefined && flag !== "--dry-run")) {
    console.error("usage: tsx platform/gates/review-status.ts <owner/repo> <pr> [--dry-run]");
    process.exit(2);
  }
  const pr: Pr = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/pulls/${number}`], { encoding: "utf8" }));
  const status = reviewStatus(
    pr,
    list<Commit>(`repos/${repo}/pulls/${number}/commits?per_page=100`),
    list<Comment>(`repos/${repo}/issues/${number}/comments?per_page=100`),
    parseRules(readFileSync(RULES_PATH, "utf8")),
  );
  if (flag) {
    console.log(`${status.state}\t${status.description}`);
  } else {
    execFileSync("gh", [
      "api", `repos/${repo}/statuses/${pr.head.sha}`, "--silent",
      "-f", `state=${status.state}`, "-f", "context=review", "-f", `description=${status.description}`,
      ...(process.env.RUN_URL ? ["-f", `target_url=${process.env.RUN_URL}`] : []),
    ]);
    console.log(`review: ${status.state} on ${pr.head.sha}: ${status.description}`);
  }
}
