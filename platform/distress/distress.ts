/** The distress channel (#87): a line starting `DISTRESS:` in an agent's message is a note to the platform about
 *  its environment, collected into the run log and kept out of every text the run publishes.
 *  Exports MAX_LINES, MAX_CHARS, distressLines and stripDistress. Run by scripts/run-issue.sh, from this repository's
 *  root, to strip a final message: tsx platform/distress/distress.ts strip < message > stripped */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const PREFIX = "DISTRESS:";
/** The most lines kept from one run. */
export const MAX_LINES = 10;
/** The most characters kept from one line. */
export const MAX_CHARS = 500;

/** Calls `visit` with each line of a message that is outside a code fence. As in CommonMark, a fence opens on a
 *  line starting with three or more backticks or tildes and closes only on a run of the same character at least as
 *  long, so a ```` fence can hold a ``` block. */
function outsideFences(message: string, visit: (line: string, index: number) => void): void {
  let fence: string | null = null;
  message.split("\n").forEach((line, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && fence === null) {
      fence = marker;
    } else if (marker && marker[0] === fence?.[0] && marker.length >= fence.length) {
      fence = null;
    } else if (fence === null) {
      visit(line, index);
    }
  });
}

/** Reads the distress lines from a run's transcript.
 *  Args: transcript: the transcript.jsonl text; a killed run can leave its last line truncated, which is skipped.
 *  Only the text blocks of assistant messages are read, never tool results, user content or thinking, so text from
 *  the issue or a file cannot forge a line. Claude Code streams a message once per content block, so a text block
 *  repeated within one message id counts once.
 *  Returns: up to MAX_LINES lines, in transcript order, each without the prefix, trimmed and cut to MAX_CHARS.
 *  A line with nothing after the prefix is skipped. */
export function distressLines(transcript: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const raw of transcript.split("\n")) {
    let entry: { type?: string; message?: { id?: string; content?: unknown } };
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    if (entry?.type !== "assistant" || !Array.isArray(entry.message?.content)) continue;
    for (const block of entry.message.content as { type?: string; text?: unknown }[]) {
      if (block?.type !== "text" || typeof block.text !== "string") continue;
      if (entry.message.id !== undefined) {
        const key = `${entry.message.id}\n${block.text}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      outsideFences(block.text, (line) => {
        if (!line.startsWith(PREFIX)) return;
        const text = line.slice(PREFIX.length).trim().slice(0, MAX_CHARS).trim();
        if (text && found.length < MAX_LINES) found.push(text);
      });
    }
  }
  return found;
}

/** Removes the distress lines from a message and leaves every other byte as it was.
 *  Args: message: an agent's message. A `DISTRESS:` line inside a code fence is text, so it stays.
 *  Returns: the message without those lines, and without the newline each ended with. Blank lines left at the start
 *  are dropped too, so a message that opened with a distress line and a blank line still starts with QUESTION:. */
export function stripDistress(message: string): string {
  const drop = new Set<number>();
  outsideFences(message, (line, index) => {
    if (line.startsWith(PREFIX)) drop.add(index);
  });
  if (drop.size === 0) return message;
  return message
    .split("\n")
    .filter((_, index) => !drop.has(index))
    .join("\n")
    .replace(/^(\s*\n)+/, "");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "strip" || process.argv.length !== 3) {
    console.error("usage: tsx platform/distress/distress.ts strip < message");
    process.exit(2);
  }
  process.stdout.write(stripDistress(readFileSync(0, "utf8")));
}
