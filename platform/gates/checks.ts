/** Runs a repository's typecheck, lint and test scripts inside the OS sandbox. Exports runChecks, baseChecks,
 *  pnpmFunction, sandboxSettings and CHECK_NAMES. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const CHECK_NAMES = ["typecheck", "lint", "test"] as const;

// srt's CLI, run with this process's own node. Its node_modules/.bin shim would look `node` up on PATH, which is
// how a `node` planted in the checkout could run before any sandbox exists.
const SRT_CLI = join(dirname(fileURLToPath(import.meta.url)), "../../node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js");
// The three package.json checks and the spec's verification command must fit inside the stop hook's 900 s timeout
// in scripts/run-issue.sh.
const CHECK_TIMEOUT_MS = 180_000;

// systemPath: leave the checkout's node_modules/.bin off PATH. It is git-ignored, so a binary the agent writes there
// never shows in the diff and could stand in for `grep` or `node` in the spec's verification command (#89).
export type Check = { name: string; script: string; systemPath?: boolean };
export type CheckResult = { name: string; ok: boolean; exitCode: number | null; seconds: number; output: string };

/** Reads the check scripts from a copy of package.json taken before the agent started, which the agent cannot reach.
 *  Args: packageJson: the path of that copy.
 *  Returns: the checks among CHECK_NAMES it defines, in that order; none when the repository had no package.json.
 *  Raises: when the copy is not valid JSON, so the gate fails closed rather than passing with no checks. */
export function baseChecks(packageJson: string): Check[] {
  if (!existsSync(packageJson)) return [];
  const pkg: { scripts?: Record<string, unknown> } = JSON.parse(readFileSync(packageJson, "utf8"));
  return CHECK_NAMES.flatMap((name) => {
    const script = pkg.scripts?.[name];
    return typeof script === "string" ? [{ name, script }] : [];
  });
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A shell function standing in for pnpm inside the sandbox. Checks that say `pnpm <script>` and `pnpm exec <bin>`
 *  (a case's checks, the spec's verification command) need it, because pnpm is installed under the home directory
 *  the sandbox denies, and `pnpm <script>` would run the script from the working copy's package.json, which the agent
 *  could have rewritten. So a script runs as the base's package.json defines it, as the gate's checks do, and `exec`
 *  runs a binary from node_modules/.bin. Both put node_modules/.bin first on PATH, as pnpm does, even in a check that
 *  sets systemPath.
 *  Args: scripts: the base package.json's scripts.
 *  Returns: shell source defining `pnpm`, to put before a check's script. */
export function pnpmFunction(scripts: Record<string, string>): string {
  const arms = Object.entries(scripts).map(([name, script]) => `${quote(name)}) shift; (PATH="$GATE_BIN:$PATH"; ${script} "$@") ;;`);
  return [
    "pnpm() {",
    'case "$1" in',
    'exec) shift; (PATH="$GATE_BIN:$PATH"; "$@") ;;',
    ...arms,
    `*) echo "pnpm $1: not a script in the base's package.json" >&2; return 127 ;;`,
    "esac",
    "}",
    "",
  ].join("\n");
}

/** Builds the sandbox-runtime settings that confine a check to `dir`: no network off this machine, writes only in
 *  `dir` and `tmp`, and no reads of `denyRead` (the same paths the agent's own Bash sandbox denies). `dir`, the Node
 *  installation and srt's own package stay readable.
 *  Args: dir: the checkout the checks run in; denyRead: absolute paths code the agent wrote must not read;
 *    tmp: the checks' temporary directory.
 *  Returns: an object to write as srt's settings file. */
export function sandboxSettings(dir: string, denyRead: string[], tmp: string) {
  const nodeInstall = dirname(dirname(process.execPath));
  // On Linux srt runs its apply-seccomp binary from inside the sandbox. On a runner this repository sits under the
  // denied home directory, so without this every check exits 127 (#41).
  const srtPackage = dirname(dirname(realpathSync(SRT_CLI)));
  return {
    filesystem: { denyRead, allowRead: [dir, nodeInstall, srtPackage], allowWrite: [dir, tmp], denyWrite: [] },
    // Tests that start a server on 127.0.0.1 must be able to bind and connect to it (#64). On macOS this also lets a
    // check reach any TCP or UDP service on this machine; other hosts and Unix sockets stay refused. Linux ignores it:
    // bubblewrap already gives the checks a loopback of their own.
    network: { allowedDomains: [], deniedDomains: [], allowLocalBinding: true },
  };
}

/** Runs each check in `dir`, one after another, each inside the sandbox.
 *  The checkout's node_modules/.bin goes first on PATH only inside the sandbox, as with `npm run`, unless the check
 *  sets systemPath, but pre and post scripts do not run. stderr is merged into stdout so the output keeps its order.
 *  Args: dir: the checkout; checks: what to run, usually baseChecks(...); denyRead: passed to sandboxSettings;
 *    env: the checks' environment, this process's by default.
 *  Returns: one result per check. */
export function runChecks(dir: string, checks: Check[], denyRead: string[], env: NodeJS.ProcessEnv = process.env): CheckResult[] {
  const settingsDir = mkdtempSync(join(tmpdir(), "gates-"));
  const settingsFile = join(settingsDir, "srt-settings.json");
  // srt points TMPDIR at CLAUDE_CODE_TMPDIR, or else at /tmp/claude, which only Claude Code creates and which the
  // agent's own sandbox writes to. tsx keeps its cache there, so on a fresh Linux runner every test failed (#41).
  const tmp = join(settingsDir, "tmp");
  mkdirSync(tmp);
  writeFileSync(settingsFile, JSON.stringify(sandboxSettings(dir, denyRead, tmp)));
  try {
    return checks.map(({ name, script, systemPath }) => {
      const started = Date.now();
      const command = `${systemPath ? "" : 'PATH="$GATE_BIN:$PATH"; '}exec 2>&1\n${script}`;
      const run = spawnSync(process.execPath, [SRT_CLI, "--settings", settingsFile, "-c", command], {
        cwd: dir,
        env: { ...env, GATE_BIN: join(dir, "node_modules/.bin"), CLAUDE_CODE_TMPDIR: tmp },
        encoding: "utf8",
        timeout: CHECK_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
      });
      // ETIMEDOUT after CHECK_TIMEOUT_MS, or srt failing to start.
      const error = run.error ? `\n${run.error.message}` : "";
      return {
        name,
        ok: run.status === 0,
        exitCode: run.status,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        output: `${run.stdout ?? ""}${run.stderr ?? ""}${error}`,
      };
    });
  } finally {
    rmSync(settingsDir, { recursive: true, force: true });
  }
}
