/** The `issues` contract's answer: up to MAX_PROPOSALS proposed issues, which run-issue.sh files labelled
 *  `factory:proposed` for a person to queue. Exports MAX_PROPOSALS, parseProposals and proposalsVerdict; run as a CLI
 *  it checks a message or gates the agent as its Stop hook.
 *
 *  tsx platform/proposals/proposals.ts check <message.md>
 *      prints each problem to stderr; exits 1 if there is one
 *  tsx platform/proposals/proposals.ts json <message.md>
 *      prints the proposals as a JSON array of {title, body}; for run-issue.sh, after `check` passed
 *  tsx platform/proposals/proposals.ts proposals-hook <gates.jsonl>
 *      the issues agent's Stop hook (scripts/run-issue.sh): refuses to let the agent finish while check would
 *      fail, and appends each attempt to the log */
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { stripDistress } from "../distress/distress";
import { MAX_BLOCKS } from "../gates/stop-hook";

// In platform code so that no agent definition can raise it.
export const MAX_PROPOSALS = 3;
const MAX_TITLE = 100;

export type Proposal = { title: string; body: string };

/** Splits text into lines, each with whether it lies inside a code fence (the fence lines themselves count as
 *  inside). A fence is a line of three or more backticks or tildes, closed by one of the same kind, as long or longer. */
function fenced(text: string): { line: string; inside: boolean }[] {
  let open: string | null = null;
  return text.replace(/\r\n?/g, "\n").split("\n").map((line) => {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (open === null) {
      if (fence) open = fence;
      return { line, inside: fence !== undefined };
    }
    if (fence && fence[0] === open[0] && fence.length >= open.length && /^ {0,3}[`~]+\s*$/.test(line)) open = null;
    return { line, inside: true };
  });
}

/** Reads the proposals from an agent's final message.
 *
 *  Args:
 *    message: the final message; it ends with one `## Proposed issues` section, which is `None.` or one
 *      `### <title>` heading per proposal, each followed by a body with a `**Acceptance**` line and `- [ ]` items.
 *  Returns: the proposals, in order, and the problems that make the message unfit to file. Headings inside code
 *  fences are text. */
export function parseProposals(message: string): { proposals: Proposal[]; problems: string[] } {
  const lines = fenced(message);
  const heading = lines.map((l, i) => (!l.inside && /^## Proposed issues\s*$/.test(l.line) ? i : -1)).filter((i) => i >= 0).at(-1);
  if (heading === undefined) return { proposals: [], problems: ["there is no `## Proposed issues` section"] };
  let end = lines.findIndex((l, i) => i > heading && !l.inside && /^## /.test(l.line));
  if (end === -1) end = lines.length;
  const section = lines.slice(heading + 1, end);

  const starts = section.map((l, i) => (!l.inside && /^### /.test(l.line) ? i : -1)).filter((i) => i >= 0);
  if (!starts.length) {
    const text = section.map((l) => l.line).join("\n").trim();
    if (text === "None.") return { proposals: [], problems: [] };
    return { proposals: [], problems: ["the `## Proposed issues` section is neither `None.` nor a list of `### <title>` headings"] };
  }

  const problems: string[] = [];
  const proposals = starts.map((start, n) => {
    const title = section[start].line.slice(4).trim();
    const body = section.slice(start + 1, starts[n + 1] ?? section.length).map((l) => l.line).join("\n").trim();
    return { title, body };
  });
  if (proposals.length > MAX_PROPOSALS) problems.push(`there are ${proposals.length} proposals; at most ${MAX_PROPOSALS} are allowed`);
  const seen = new Set<string>();
  proposals.forEach(({ title, body }, n) => {
    const name = title ? `"${title}"` : `proposal ${n + 1}`;
    if (!title) problems.push(`proposal ${n + 1} has an empty title`);
    else if (title.length > MAX_TITLE) problems.push(`${name} has a title of ${title.length} characters; at most ${MAX_TITLE} are allowed`);
    if (!hasAcceptance(body)) problems.push(`${name} has no acceptance list: a line \`**Acceptance**\` followed by at least one \`- [ ]\` item`);
    if (title && seen.has(title)) problems.push(`two proposals have the title "${title}"`);
    seen.add(title);
  });
  return { proposals, problems };
}

/** Whether a body has a line `**Acceptance**` followed, after any blank lines, by a `- [ ]` item. */
function hasAcceptance(body: string): boolean {
  const lines = fenced(body);
  const at = lines.findIndex((l) => !l.inside && l.line.trim() === "**Acceptance**");
  if (at === -1) return false;
  const next = lines.slice(at + 1).find((l) => l.line.trim() !== "");
  return next !== undefined && /^\s*- \[ \] \S/.test(next.line);
}

/** Decides whether the issues agent may stop: the proposals' Stop hook.
 *
 *  Args:
 *    message: the agent's last message, which run-issue.sh files; undefined if Claude Code sent none.
 *    blocksSoFar: how many earlier attempts in this run were refused.
 *  Returns: passed, whether the message has no problems; block, whether to refuse the stop; message, for the agent.
 *  A `QUESTION:` passes. After MAX_BLOCKS refusals the agent may stop, and run-issue.sh, which checks again, files
 *  nothing. */
export function proposalsVerdict(
  message: string | undefined,
  blocksSoFar: number,
): { passed: boolean; block: boolean; message: string } {
  if (message?.startsWith("QUESTION:")) return { passed: true, block: false, message: "" };
  const problems = message === undefined ? ["Claude Code passed the hook no last message to check"] : parseProposals(message).problems;
  if (!problems.length) return { passed: true, block: false, message: "" };
  if (blocksSoFar >= MAX_BLOCKS) return { passed: false, block: false, message: `Gave up after ${MAX_BLOCKS} blocked attempts.` };
  return {
    passed: false,
    block: true,
    message: [
      "Proposals gate: your last message is filed as proposed issues, and it has problems, so you cannot finish yet.",
      ...problems.map((problem) => `- ${problem}`),
      `Write the whole answer again as your last message. It ends with one \`## Proposed issues\` section: the line \`None.\`, or at most ${MAX_PROPOSALS} proposals, each a \`### <title>\` heading (under ${MAX_TITLE} characters, no two alike) followed by a body that has a line \`**Acceptance**\` and then \`- [ ]\` items.`,
    ].join("\n"),
  };
}

// realpath: import.meta.url has symlinks resolved and argv[1] does not.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  if ((command === "check" || command === "json") && args.length === 1) {
    const { proposals, problems } = parseProposals(readFileSync(args[0], "utf8"));
    for (const problem of problems) console.error(problem);
    if (!problems.length && command === "json") console.log(JSON.stringify(proposals));
    process.exit(problems.length ? 1 : 0);
  } else if (command === "proposals-hook" && args.length === 1) {
    // Claude Code passes a Stop hook its input on stdin, including the message the agent is ending on.
    const input: { last_assistant_message?: string } = JSON.parse(readFileSync(0, "utf8") || "{}");
    const log = args[0];
    const blocksSoFar = existsSync(log)
      ? readFileSync(log, "utf8").split("\n").filter((line) => line && !JSON.parse(line).passed).length
      : 0;
    // Distress lines are for the run log, not the proposals (#87).
    const last = input.last_assistant_message === undefined ? undefined : stripDistress(input.last_assistant_message);
    const { passed, block, message } = proposalsVerdict(last, blocksSoFar);
    appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), passed, checks: [{ name: "proposals", ok: passed }] })}\n`);
    // Exit code 2 is Claude Code's "block": the stop is refused and stderr is given to the agent.
    if (message) process.stderr.write(`${message}\n`);
    process.exit(block ? 2 : 0);
  } else {
    console.error("usage: proposals.ts check <message.md> | json <message.md> | proposals-hook <gates.jsonl>");
    process.exit(2);
  }
}
