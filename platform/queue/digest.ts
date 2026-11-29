/** Sends `queue status` to the owner (#142): keeps one open issue, "Waiting on you", whose body is the current
 *  digest, and comments on it only when something new is waiting, since a comment notifies and a body edit does not.
 *
 *  pnpm queue digest <owner/repo> [--dry-run]
 *
 *  `digestPlan` is pure; `digestCommand` reads the queue with GET requests (status.ts) and writes only the
 *  tracking issue. */
import { gh } from "./queue";
import { gather, getAll, isApp, render, type StatusIssue, type StatusResult, status } from "./status";

/** The tracking issue's title. The digest looks for an open issue the App opened with exactly this title. */
export const DIGEST_TITLE = "Waiting on you";

/** Opens the hidden block in the body that lists what the last digest showed. */
const KEY_MARKER = "<!-- factory:digest";

/** What one digest run does to the tracking issue. */
export interface DigestPlan {
  /** The tracking issue's new body, or null when it is unchanged. */
  body: string | null;
  /** The comment to post, or null for none. */
  comment: string | null;
}

/** One line per issue shown, naming its section and when it entered its state, so an issue that leaves and
 *  comes back, or moves from one section to another, counts as new, and ages growing do not. */
function keys(result: StatusResult): string[] {
  const line = (section: string) => (i: StatusIssue) => `${section} #${i.number} ${i.labelledAt.toISOString()}`;
  return [
    ...result.needsYou.map(line("needs-you")),
    ...result.mergeReady.map(line("merge-ready")),
    ...result.waitingForMerge.map(line("waiting-for-merge")),
    ...result.stuck.map(line("stuck")),
  ];
}

/** Works out what to write to the tracking issue.
 *
 *  Args:
 *    previousBody: the tracking issue's body now, or null when there is no open tracking issue.
 *    result: what `status` returned.
 *    now: the time ages are measured from.
 *  Returns: the new body (null if unchanged) and the comment (null unless an issue is shown that the previous
 *    body did not list). A new tracking issue gets no comment: opening it notifies. Issues that left the
 *    lists get no comment either, since a person moved them. */
export function digestPlan(previousBody: string | null, result: StatusResult, now: Date): DigestPlan {
  const text = render(result, true, now);
  const current = keys(result);
  const body = [
    "What the factory is waiting on a person for, updated hourly through the day. A comment here means something new is waiting.",
    "See platform/queue/README.md.",
    "",
    text,
    "",
    KEY_MARKER,
    ...current,
    "-->",
  ].join("\n");
  if (previousBody === null) return { body, comment: null };
  // GitHub's editor may have rewritten the body's line endings as \r\n.
  const lines = previousBody.split(/\r?\n/);
  const start = lines.indexOf(KEY_MARKER);
  const end = lines.indexOf("-->", start);
  const previous = start === -1 || end === -1 ? [] : lines.slice(start + 1, end);
  const fresh = current.filter((k) => !previous.includes(k));
  const numbers = [...new Set(fresh.map((k) => k.split(" ")[1]))];
  return {
    body: body === previousBody ? null : body,
    comment: numbers.length > 0 ? `New since the last digest: ${numbers.join(", ")}\n\n${text}` : null,
  };
}

/** Posts the digest for `repo` to its tracking issue, opening the issue if there is none, and prints one line
 *  per write: `created`, `updated` or `commented` with a URL or number, or `unchanged`.
 *
 *  Args:
 *    repo: the repository as `owner/repo`.
 *    dryRun: print what would be written, the body and the comment, and write nothing.
 *  Raises: whatever `gh` throws when GitHub cannot be read or written. */
export function digestCommand(repo: string, dryRun: boolean): void {
  const now = new Date();
  const tracking = getAll(`repos/${repo}/issues?state=open&per_page=100`)
    .filter((i) => !("pull_request" in i) && i.title === DIGEST_TITLE && isApp(String(i.user?.login ?? "")))
    .sort((a, b) => a.number - b.number)[0];
  const plan = digestPlan(tracking ? tracking.body ?? "" : null, status(gather(repo), now), now);
  if (dryRun) {
    console.log(tracking ? `would update #${tracking.number}: ${plan.body === null ? "no" : "yes"}` : "would create the tracking issue");
    console.log(`would comment: ${plan.comment === null ? "no" : "yes"}`);
    if (plan.body !== null) console.log(`\n--- body ---\n${plan.body}`);
    if (plan.comment !== null) console.log(`\n--- comment ---\n${plan.comment}`);
    return;
  }
  const write = (method: string, path: string, fields: object) =>
    JSON.parse(gh(["api", "--method", method, path, "--input", "-"], JSON.stringify(fields)));
  if (!tracking) {
    console.log(`created      ${write("POST", `repos/${repo}/issues`, { title: DIGEST_TITLE, body: plan.body }).html_url}`);
    return;
  }
  if (plan.body !== null) {
    write("PATCH", `repos/${repo}/issues/${tracking.number}`, { body: plan.body });
    console.log(`updated      #${tracking.number}`);
  }
  if (plan.comment !== null) {
    console.log(`commented    ${write("POST", `repos/${repo}/issues/${tracking.number}/comments`, { body: plan.comment }).html_url}`);
  }
  if (plan.body === null && plan.comment === null) console.log(`unchanged    #${tracking.number}`);
}
