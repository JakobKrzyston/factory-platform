/** The spec's verification command, for scripts/run-issue.sh's pull-request contract (#89). Run from this repository's
 *  root, as the stop hook is, so tsx does not load the clone's tsconfig.json.
 *
 *  tsx platform/gates/verify-base.ts parse < spec.md
 *      prints parseVerification's result as JSON
 *  tsx platform/gates/verify-base.ts run <checkout> <package_json> <command> <deny_read>...
 *      runs the command once in the checkout, in the gate's sandbox, with `pnpm <script>` taken from package_json (the
 *      copy the gate uses), and prints {"exit_code": n, "output_tail": s}; n is -1 when the
 *      command had no exit code (a timeout, or the sandbox failing to start). The command's output goes to stderr; s is
 *      the last OUTPUT_TAIL_MAX characters of it ("" for none), so the implement agent can see how the command failed. */
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { runChecks } from "./checks";
import { verificationCheck } from "./stop-hook";
import { parseVerification } from "./verification";

export const OUTPUT_TAIL_MAX = 4000;

/** The last `max` characters of a command's output: the end is where a crash or a failed assertion reports itself. */
export function outputTail(output: string, max: number = OUTPUT_TAIL_MAX): string {
  return output.length <= max ? output : output.slice(output.length - max);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [mode, checkout, packageJson, command, ...denyRead] = process.argv.slice(2);
  if (mode === "parse") {
    console.log(JSON.stringify(parseVerification(readFileSync(0, "utf8"))));
  } else if (mode === "run" && checkout && packageJson && command) {
    // Only PATH and HOME, as the stop hook has: this script's environment holds the runner's secrets.
    const [result] = runChecks(checkout, [verificationCheck(command, packageJson)], denyRead, { PATH: process.env.PATH, HOME: process.env.HOME });
    process.stderr.write(result.output);
    console.log(JSON.stringify({ exit_code: result.exitCode ?? -1, output_tail: outputTail(result.output) }));
  } else {
    console.error("usage: tsx platform/gates/verify-base.ts parse < spec.md | run <checkout> <package_json> <command> <deny_read>...");
    process.exit(2);
  }
}
