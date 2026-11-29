/** What is waiting on a person: open issues in `factory:needs-human`, open issues in `factory:in-review` (those
 *  whose PR is `merge-ready` first), and runs that died and left `factory:in-progress`. Read-only: it writes nothing to GitHub or the run log.
 *
 *  pnpm queue status <owner/repo> [--markdown]
 *
 *  `status` and `render` are pure; only `gather` calls `gh`, and only with GET requests. */
import { END } from "../factory/factory";
import { LABEL as MERGE_READY } from "../gates/merge-ready";
import { gh } from "./queue";

const NEEDS_HUMAN = "factory:needs-human";
const IN_PROGRESS = "factory:in-progress";
const IN_REVIEW = END;

/** An `in-progress` issue older than this is a run that died: factory.yml caps a run at 45 minutes. */
export const STUCK_AFTER_MINUTES = 60;

/** One open issue with what the digest needs to know about it. */
export interface StatusIssue {
  number: number;
  title: string;
  url: string;
  /** The issue's current `factory:*` label. */
  label: string;
  /** When that label was added. */
  labelledAt: Date;
  /** The factory App's newest comment, if looked up and present. */
  lastAppComment: string | null;
  /** The newest open factory pull request's URL, or null. */
  pr: string | null;
  /** Whether that pull request carries the `merge-ready` label. */
  mergeReady: boolean;
}

/** The four lists the digest prints, each oldest label first. */
export interface StatusResult {
  needsYou: StatusIssue[];
  /** In review with a `merge-ready` PR, which `pnpm queue approve` lists. */
  mergeReady: StatusIssue[];
  waitingForMerge: StatusIssue[];
  stuck: StatusIssue[];
}

/** Sorts the issues into the four lists, each oldest label first.
 *
 *  Args:
 *    issues: open issues, each with its one factory label.
 *    now: the time to measure from.
 *  Returns: the four lists. An `in-progress` issue is stuck only after strictly more than 60 minutes;
 *    issues with other labels are ignored. */
export function status(issues: StatusIssue[], now: Date): StatusResult {
  const oldestFirst = (a: StatusIssue, b: StatusIssue) => a.labelledAt.getTime() - b.labelledAt.getTime();
  const pick = (keep: (issue: StatusIssue) => boolean) => issues.filter(keep).sort(oldestFirst);
  return {
    needsYou: pick((i) => i.label === NEEDS_HUMAN),
    mergeReady: pick((i) => i.label === IN_REVIEW && i.mergeReady),
    waitingForMerge: pick((i) => i.label === IN_REVIEW && !i.mergeReady),
    stuck: pick(
      (i) => i.label === IN_PROGRESS && now.getTime() - i.labelledAt.getTime() > STUCK_AFTER_MINUTES * 60_000,
    ),
  };
}

function age(since: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)}d`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h`;
  return `${minutes}m`;
}

/** The line of the App's comment that says what it needs: the first quoted line, which is the agent's question
 *  in a `report()` question comment, otherwise the first non-empty line. */
function summary(text: string | null): string {
  const lines = (text ?? "").split("\n").map((line) => line.trim());
  const quoted = lines.find((line) => line.startsWith("> ") && line.length > 2);
  return quoted ? quoted.slice(2).trim() : (lines.find((line) => line !== "") ?? "");
}

function escapeLinkText(text: string): string {
  return text.replace(/[\\[\]]/g, (c) => `\\${c}`);
}

/** Words the result as text.
 *
 *  Args:
 *    result: what `status` returned.
 *    markdown: print `##` headings and linked list items instead of plain text.
 *    now: the time ages are measured from (defaults to the current time).
 *  Returns: the text, with empty sections omitted, or `Nothing is waiting on you.` if all are empty. */
export function render(result: StatusResult, markdown: boolean, now: Date = new Date()): string {
  const inReview = (i: StatusIssue) => [i.pr ? (markdown ? `[pull request](${i.pr})` : i.pr) : "no open pull request", `for ${age(i.labelledAt, now)}`];
  const sections: { title: string; issues: StatusIssue[]; detail: (i: StatusIssue) => string[] }[] = [
    {
      title: "Needs you",
      issues: result.needsYou,
      detail: (i) => [`for ${age(i.labelledAt, now)}`, ...(summary(i.lastAppComment) ? [summary(i.lastAppComment)] : [])],
    },
    { title: "Merge-ready (pnpm queue approve)", issues: result.mergeReady, detail: inReview },
    { title: "Waiting for merge", issues: result.waitingForMerge, detail: inReview },
    { title: "Stuck", issues: result.stuck, detail: (i) => [`in progress for ${age(i.labelledAt, now)}`] },
  ];
  const shown = sections.filter((s) => s.issues.length > 0);
  if (shown.length === 0) return "Nothing is waiting on you.";
  return shown
    .map((s) => {
      const lines = s.issues.map((i) =>
        markdown
          ? `- [#${i.number} ${escapeLinkText(i.title)}](${i.url}): ${s.detail(i).join("; ")}`
          : `  #${i.number} ${i.title}: ${s.detail(i).join("; ")}`,
      );
      return markdown ? [`## ${s.title}`, "", ...lines].join("\n") : [s.title, ...lines].join("\n");
    })
    .join("\n\n");
}

/** A GitHub REST object, read loosely. */
// biome-ignore lint/suspicious/noExplicitAny: REST payloads are untyped
type Json = Record<string, any>;

/** Whether a GitHub login is the factory App's: `FACTORY_BOT` when set, otherwise any login ending in `[bot]`.
 *
 *  Args:
 *    login: the comment's or issue's author.
 *  Returns: true for the App. */
export function isApp(login: string): boolean {
  const bot = process.env.FACTORY_BOT;
  return bot ? login === bot : login.endsWith("[bot]");
}

/** Reads every page of a REST list with a GET request.
 *
 *  Args:
 *    path: the API path, e.g. `repos/o/r/issues?state=open`.
 *  Returns: the items of all pages. */
export function getAll(path: string): Json[] {
  const pages: Json[][] = JSON.parse(gh(["api", "--paginate", "--slurp", path]));
  return pages.flat();
}

/** Reads the open issues in the three states from GitHub, with GET requests only. An issue left with two factory
 *  labels by a half-finished claim is listed once, under the first of needs-human, in-review, in-progress.
 *
 *  Args:
 *    repo: the repository as `owner/repo`.
 *  Returns: the issues, unsorted. */
export function gather(repo: string): StatusIssue[] {
  const prs = getAll(`repos/${repo}/pulls?state=open&per_page=100`);
  const out: StatusIssue[] = [];
  for (const label of [NEEDS_HUMAN, IN_REVIEW, IN_PROGRESS]) {
    const found = getAll(`repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`);
    for (const issue of found.filter((i) => !("pull_request" in i) && !out.some((o) => o.number === i.number))) {
      const events = getAll(`repos/${repo}/issues/${issue.number}/events?per_page=100`)
        .filter((e) => e.event === "labeled" && e.label?.name === label)
        .map((e) => e.created_at as string)
        .sort();
      const labelledAt = new Date(events.at(-1) ?? issue.created_at);
      let lastAppComment: string | null = null;
      if (label === NEEDS_HUMAN) {
        const mine = getAll(`repos/${repo}/issues/${issue.number}/comments?per_page=100`).filter((c) =>
          isApp(String(c.user?.login ?? "")),
        );
        lastAppComment = mine.sort((a, b) => a.created_at.localeCompare(b.created_at)).at(-1)?.body ?? null;
      }
      const prefix = `factory/issue-${issue.number}-`;
      const pr = prs
        // GitHub accepts any letter case in the repo path, so the argument may not match full_name exactly.
        .filter(
          (p) =>
            String(p.head?.repo?.full_name ?? "").toLowerCase() === repo.toLowerCase() &&
            String(p.head.ref).startsWith(prefix),
        )
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .at(-1);
      out.push({
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
        label,
        labelledAt,
        lastAppComment,
        pr: label === IN_REVIEW && pr ? pr.html_url : null,
        mergeReady: label === IN_REVIEW && pr ? pr.labels.some((l: Json) => l.name === MERGE_READY) : false,
      });
    }
  }
  return out;
}

/** Prints what is waiting on a person in `repo`.
 *
 *  Args:
 *    repo: the repository as `owner/repo`.
 *    markdown: print Markdown instead of plain text.
 *  Raises: whatever `gh` throws when GitHub cannot be read (not signed in, unknown repo, rate limit). */
export function statusCommand(repo: string, markdown: boolean): void {
  const now = new Date();
  console.log(render(status(gather(repo), now), markdown, now));
}
