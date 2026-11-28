/** Checks that a spec carries a `## Verification` section (#88): one shell command that fails on the repository as it
 *  is and passes once the change is right, or a `None: <why>` line when no command can tell. Exports parseVerification,
 *  which the spec role's Stop hook (spec-hook.ts) and run-issue.sh's post-run check run. It parses; it never runs the command.
 *
 *  tsx platform/gates/verification.ts <spec.md>
 *      prints the problems to stderr and exits 1, or exits 0 when the spec passes */
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { sections } from "./pr-description";

export type Verification = { command: string } | { none: string } | { problems: string[] };

const SHELL_TAGS = ["sh", "bash", "shell"];
const NONE = /^\s*None:\s*(\S.*)$/;

/** Reads the Verification section of a spec.
 *
 *  Args:
 *    spec: the spec as Markdown, with any line endings.
 *  Returns: the command, the reason there is none, or one sentence per problem. */
export function parseVerification(spec: string): Verification {
  const found = sections(spec.replace(/\r\n?/g, "\n"));
  const text = [...found].find(([heading]) => heading === "verification")?.[1];
  if (text === undefined) return { problems: ["The spec has no `## Verification` section."] };
  if (!text.trim()) return { problems: ["The `## Verification` section is empty."] };

  const blocks: { tag: string; lines: string[] }[] = [];
  const prose: string[] = [];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const match = line.match(/^\s*(`{3,}|~{3,})\s*(\S*)/);
    if (fence === null && match) {
      fence = match[1];
      blocks.push({ tag: match[2].toLowerCase(), lines: [] });
    } else if (fence !== null && match?.[1].startsWith(fence) && !match[2]) fence = null;
    else if (fence !== null) blocks[blocks.length - 1].lines.push(line);
    else prose.push(line);
  }

  const none = prose.map((line) => line.match(NONE)?.[1].trim()).find((reason) => reason !== undefined);
  const problems: string[] = [];
  if (blocks.length > 1) problems.push("The `## Verification` section has more than one fenced block; it must have exactly one.");
  if (blocks.length > 0 && none !== undefined) {
    problems.push("The `## Verification` section has both a fenced block and a `None:` line; write one or the other.");
  }
  if (blocks.length === 1) {
    const [{ tag, lines }] = blocks;
    const commands = lines.filter((line) => line.trim());
    if (!SHELL_TAGS.includes(tag)) {
      problems.push(`The fenced block in \`## Verification\` is ${tag ? `tagged \`${tag}\`` : "not tagged"}; tag it \`sh\`, \`bash\` or \`shell\`.`);
    }
    if (commands.length === 0) problems.push("The fenced block in `## Verification` is empty; it must hold one command.");
    if (commands.length > 1) {
      problems.push(`The fenced block in \`## Verification\` has ${commands.length} lines; it must hold exactly one command on one line.`);
    }
    if (problems.length === 0) return { command: commands[0].trim() };
  }
  if (blocks.length === 0 && none === undefined) {
    problems.push(
      prose.some((line) => /^\s*None:/.test(line))
        ? "The `None:` line in `## Verification` has no text after it; say why no command can tell the difference."
        : "The `## Verification` section has neither a fenced `sh` block nor a `None: <why>` line. Write the line plain, with no bullet, bold or backticks.",
    );
  }
  if (problems.length > 0) return { problems };
  return { none: none as string };
}

/** The problems with a spec's Verification section.
 *
 *  Args:
 *    spec: the spec as Markdown, or undefined when there is no message, which counts as no section.
 *  Returns: one sentence per problem, or an empty list. */
export function verificationProblems(spec: string | undefined): string[] {
  const result = parseVerification(spec ?? "");
  return "problems" in result ? result.problems : [];
}

// realpath: import.meta.url has symlinks resolved and argv[1] does not.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (process.argv.length !== 3) {
    console.error("usage: tsx platform/gates/verification.ts <spec.md>");
    process.exit(2);
  }
  const problems = verificationProblems(readFileSync(process.argv[2], "utf8"));
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
}
