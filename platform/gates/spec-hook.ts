/** The spec role's Stop hook (#88): refuses to let the agent finish while its spec has no valid `## Verification`
 *  section, and appends each attempt to the run's gates.jsonl. It parses the message and runs no code from the clone,
 *  so it needs no sandbox.
 *
 *  tsx platform/gates/spec-hook.ts <gates.jsonl>   (Claude Code's Stop input on stdin; scripts/run-issue.sh) */
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { stripDistress } from "../distress/distress";
import { MAX_BLOCKS } from "./stop-hook";
import { verificationProblems } from "./verification";

/** What the hook does with a final message, given how many earlier attempts it refused.
 *
 *  Args:
 *    message: the agent's final message, or undefined when the Stop input had none.
 *    blocksSoFar: how many earlier attempts this hook refused in the run.
 *  Returns: whether the spec passed, whether to refuse the stop, and the message for the agent. */
export function specVerdict(
  message: string | undefined,
  blocksSoFar: number,
): { passed: boolean; block: boolean; message: string } {
  const problems = verificationProblems(message);
  if (problems.length === 0) return { passed: true, block: false, message: "" };
  if (blocksSoFar >= MAX_BLOCKS) {
    return { passed: false, block: false, message: `Gave up after ${MAX_BLOCKS} blocked attempts.` };
  }
  return {
    passed: false,
    block: true,
    message: `The spec has no valid Verification section, so you cannot finish yet:\n${problems.map((p) => `- ${p}`).join("\n")}\n\nAdd it after the Tests section: one shell command on one line in a fenced \`sh\` block that fails now and passes once the change is right, or the single line \`None: <why>\` when no command can tell. Then write the whole spec again as your final message.`,
  };
}

// realpath: import.meta.url has symlinks resolved and argv[1] does not.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const log = process.argv[2];
  if (!log || process.argv.length !== 3) {
    console.error("usage: tsx platform/gates/spec-hook.ts <gates.jsonl>");
    process.exit(2);
  }
  const input: { last_assistant_message?: string } = JSON.parse(readFileSync(0, "utf8") || "{}");
  // The spec as it would be published: without DISTRESS: lines (#87), which can neither pass nor fail it.
  const last = input.last_assistant_message === undefined ? undefined : stripDistress(input.last_assistant_message);
  // A question opens no pull request and publishes no spec, so there is nothing to check.
  if (last?.startsWith("QUESTION:")) process.exit(0);
  const blocksSoFar = existsSync(log)
    ? readFileSync(log, "utf8").split("\n").filter((line) => line && !JSON.parse(line).passed).length
    : 0;
  const { passed, block, message } = specVerdict(last, blocksSoFar);
  appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), passed, checks: [{ name: "verification", ok: passed }] })}\n`);
  // Exit code 2 is Claude Code's "block": the stop is refused and stderr is given to the agent.
  if (message) process.stderr.write(`${message}\n`);
  process.exit(block ? 2 : 0);
}
