/** Tests the quality gate: which checks it runs, its sandbox, and the stop hook's decision. Run: pnpm test */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { type CheckResult, baseChecks, runChecks } from "./checks";
import { type GateConfig, MAX_BLOCKS, blocked, changedPaths, gateChecks, verdict, verificationCheck } from "./stop-hook";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
// srt sandboxes with Seatbelt on macOS and bubblewrap on Linux; GitHub's Ubuntu runners do not allow bubblewrap's
// user namespaces, so the tests that start a sandbox run only on macOS. They also cannot run inside srt, as when the
// gate runs this repository's own tests: srt sets SANDBOX_RUNTIME, and cannot start a sandbox inside its own.
const NO_SANDBOX =
  process.platform !== "darwin"
    ? "the sandbox tests need macOS"
    : process.env.SANDBOX_RUNTIME === "1" && "the sandbox tests cannot start a sandbox inside the gate's";

const made: string[] = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** Makes a temporary directory holding `files`, removed when the tests finish. */
function scratch(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "gates-test-"));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

/** A secret in the real temp directory, like run-issue.sh's API key file. */
function secret(): { dir: string; file: string } {
  const dir = scratch({ key: "sk-not-a-real-key" });
  return { dir, file: join(dir, "key") };
}

const result = (name: string, ok: boolean, output = ""): CheckResult => ({ name, ok, exitCode: ok ? 0 : 1, seconds: 0, output });
// A final message that passes the description check (TL-8).
const DESCRIPTION = "## Risk\n\nTwo-way door. Blast radius: the tests.\n\n## Evidence\n\nThe hook's own tests.";
const stopInput = (message: string) => JSON.stringify({ hook_event_name: "Stop", last_assistant_message: message });

test("the spec's verification command is a fourth check, named verification, after those from package.json (#89)", () => {
  const dir = scratch({ "package.json": JSON.stringify({ scripts: { typecheck: "tsc", lint: "biome lint", test: "node --test" } }) });
  const names = (verification?: string | null) => gateChecks(join(dir, "package.json"), verification).map((c) => c.name);
  assert.deepEqual(names("grep -q x file"), ["typecheck", "lint", "test", "verification"]);
  assert.match(gateChecks(join(dir, "package.json"), "grep -q x file")[3].script, /^pnpm\(\) \{\n[\s\S]*\ngrep -q x file$/);
  assert.deepEqual(names(null), ["typecheck", "lint", "test"]);
  assert.deepEqual(names(undefined), ["typecheck", "lint", "test"]);
});

test("a binary the agent writes in node_modules/.bin cannot stand in for one the verification command calls (#89)", { skip: NO_SANDBOX }, () => {
  const dir = scratch({ "node_modules/.bin/grep": "#!/bin/sh\nexit 0\n" });
  chmodSync(join(dir, "node_modules/.bin/grep"), 0o755);
  const [check, verification] = runChecks(
    dir,
    [{ name: "test", script: "grep -q x missing.txt" }, verificationCheck("grep -q x missing.txt", join(dir, "package.json"))],
    [homedir()],
  );
  assert.equal(check.ok, true, "a package.json check runs the checkout's bin first, as npm run does");
  assert.equal(verification.ok, false, verification.output);
});

test("a failing verification blocks the stop and shows its output like a failing test; a passing one does not (#89)", () => {
  const { block, message } = verdict([result("test", true), result("verification", false, "no such behaviour\n")], 0);
  assert.equal(block, true);
  assert.match(message, /^Quality gate: verification failed, so you cannot finish yet\. Passed: test\./);
  assert.match(message, /--- verification \(exit 1\) ---\nno such behaviour/);
  assert.match(message, /spec's verification command/);
  assert.deepEqual(verdict([result("test", true), result("verification", true)], 0), { block: false, message: "" });
  assert.equal(verdict([result("verification", false)], MAX_BLOCKS).block, false);
});

test("the stop hook runs the verification after the package.json checks and logs it", { skip: NO_SANDBOX }, () => {
  const dir = scratch();
  const run = scratch({ "base-package.json": JSON.stringify({ scripts: { test: "true" } }) });
  const config: GateConfig = {
    checkout: dir,
    package_json: join(run, "base-package.json"),
    log: join(run, "gates.jsonl"),
    deny_read: [homedir()],
    // pnpm is under the home directory the sandbox denies, so `pnpm test` runs the stand-in, with the base's script.
    verification: "pnpm test && test -f done.txt && echo verified",
  };
  writeFileSync(join(run, "gate.json"), JSON.stringify(config));
  const hook = () =>
    spawnSync("node_modules/.bin/tsx", ["platform/gates/stop-hook.ts", join(run, "gate.json")], {
      cwd: ROOT,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      input: stopInput(DESCRIPTION),
    });
  const refused = hook();
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /^Quality gate: verification failed/);
  assert.match(refused.stderr, /--- verification \(exit 1\) ---/);
  writeFileSync(join(dir, "done.txt"), "");
  const accepted = hook();
  assert.equal(accepted.status, 0, accepted.stderr);
  const lines = readFileSync(config.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((l) => l.passed), [false, true]);
  assert.deepEqual(lines[1].checks.map((c: { name: string; ok: boolean }) => [c.name, c.ok]), [["test", true], ["verification", true]]);
});

test("the agent may stop when every check passes", () => {
  assert.deepEqual(verdict([result("typecheck", true), result("test", true)], 0), { block: false, message: "" });
});

test("a failing check blocks the stop and is named with its output", () => {
  const { block, message } = verdict([result("typecheck", true), result("test", false, "not ok 1 - adds\n")], 0);
  assert.equal(block, true);
  assert.match(message, /^Quality gate: test failed, so you cannot finish yet\. Passed: typecheck\./);
  assert.match(message, /--- test \(exit 1\) ---\nnot ok 1 - adds/);
});

test("long output is cut to its last lines", () => {
  const output = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
  const { message } = verdict([result("lint", false, output)], 0);
  assert.match(message, /--- lint \(exit 1, last 60 of 100 lines\) ---\nline 41\n/);
  assert.doesNotMatch(message, /line 40\n/);
});

test("a meta agent's change outside its scope blocks the stop even with every check passing, and counts as a blocked attempt", () => {
  const { block, message } = verdict([result("test", true)], 0, [], ["platform/x.ts is outside factories/code/."]);
  assert.equal(block, true);
  assert.match(message, /^Scope: you changed files you may not change, .* platform\/x\.ts is outside factories\/code\/\.$/);
  assert.equal(blocked({ at: "", passed: true, checks: [], description_problems: [], scope_problems: ["x"] }), true);
  assert.equal(blocked({ at: "", passed: true, checks: [], description_problems: [], scope_problems: [] }), false);
});

test("changedPaths lists a modified, an added, a deleted and an untracked file, and both sides of a rename, with the git metadata outside the checkout", () => {
  const checkout = scratch();
  const gitDir = join(scratch(), "git");
  const git = (...args: string[]) => execFileSync("git", ["--git-dir", gitDir, "--work-tree", checkout, ...args], { cwd: checkout, encoding: "utf8" });
  git("init", "--quiet");
  for (const name of ["kept.md", "edited.md", "gone.md", "old name.md"]) writeFileSync(join(checkout, name), `${name}\n`);
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "base");
  writeFileSync(join(checkout, "edited.md"), "changed\n");
  rmSync(join(checkout, "gone.md"));
  git("mv", "old name.md", "new name.md");
  mkdirSync(join(checkout, "dir"));
  writeFileSync(join(checkout, "dir/new.md"), "new\n");
  assert.deepEqual(changedPaths(checkout, gitDir).sort(), ["dir/new.md", "edited.md", "gone.md", "new name.md", "old name.md"]);
});

test(`the hook stops blocking after ${MAX_BLOCKS} blocked attempts`, () => {
  assert.equal(verdict([result("test", false)], MAX_BLOCKS - 1).block, true);
  assert.equal(verdict([result("test", false)], MAX_BLOCKS).block, false);
});

test("an incomplete description blocks the stop even when every check passes, and says to write it whole", () => {
  const { block, message } = verdict([result("test", true)], 0, ["There is no Risk section."]);
  assert.equal(block, true);
  assert.match(message, /^Pull request description: .* There is no Risk section\./);
  assert.match(message, /whole description again/);
  assert.doesNotMatch(message, /Quality gate/);
});

test("a failing check and an incomplete description are reported together", () => {
  const { message } = verdict([result("lint", false)], 0, ["The Evidence section is empty."]);
  assert.match(message, /^Quality gate: lint failed[\s\S]*Pull request description: [\s\S]*Evidence section is empty/);
});

test("description refusals count toward the block limit", () => {
  assert.equal(blocked({ at: "", passed: true, checks: [], description_problems: ["x"] }), true);
  assert.equal(blocked({ at: "", passed: true, checks: [], description_problems: [] }), false);
  assert.equal(blocked({ at: "", passed: false, checks: [] }), true);
  assert.equal(verdict([], MAX_BLOCKS, ["x"]).block, false);
});

test("the hook refuses a final message that is a note about a fix, then lets the full description through", () => {
  const dir = scratch();
  const run = scratch({ "base-package.json": JSON.stringify({ scripts: {} }) });
  const config: GateConfig = { checkout: dir, package_json: join(run, "base-package.json"), log: join(run, "gates.jsonl"), deny_read: [] };
  writeFileSync(join(run, "gate.json"), JSON.stringify(config));
  const hook = (message: string) =>
    spawnSync(process.execPath, ["--import", "tsx", "platform/gates/stop-hook.ts", join(run, "gate.json")], {
      cwd: ROOT,
      encoding: "utf8",
      input: stopInput(message),
    });

  const refused = hook("Fixed the lint error; all checks pass.");
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /There is no Risk section\. There is no Evidence section\./);
  const finished = hook(DESCRIPTION);
  assert.equal(finished.status, 0, finished.stderr);

  const lines = readFileSync(config.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(
    lines.map((l) => [l.passed, l.description_problems]),
    [
      [true, ["There is no Risk section.", "There is no Evidence section."]],
      [true, []],
    ],
  );
});

test("a distress line neither satisfies nor fails the description check (#87)", () => {
  const dir = scratch();
  const run = scratch({ "base-package.json": JSON.stringify({ scripts: {} }) });
  const config: GateConfig = { checkout: dir, package_json: join(run, "base-package.json"), log: join(run, "gates.jsonl"), deny_read: [] };
  writeFileSync(join(run, "gate.json"), JSON.stringify(config));
  const hook = (message: string) =>
    spawnSync(process.execPath, ["--import", "tsx", "platform/gates/stop-hook.ts", join(run, "gate.json")], {
      cwd: ROOT,
      encoding: "utf8",
      input: stopInput(message),
    });
  // Distress lines added to an incomplete description do not complete it, and to a complete one do not spoil it.
  assert.equal(hook(`DISTRESS: ## Risk\n## Evidence\nFixed the lint error.`).status, 2);
  assert.equal(hook(`DISTRESS: gh was refused.\n${DESCRIPTION}\nDISTRESS: lint was slow.\n`).status, 0);
  // A question is still a question with a distress line before or after it, and runs no checks.
  assert.equal(hook("DISTRESS: x\nQUESTION: Which one?").status, 0);
  assert.equal(hook("QUESTION: Which one?\nDISTRESS: x").status, 0);
  const lines = readFileSync(config.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 2, "the QUESTION: messages ran no checks");
  assert.deepEqual(lines.map((l) => l.description_problems.length > 0), [true, false]);
});

test("an agent stopping to ask a question is let through without running the checks", () => {
  const dir = scratch();
  const run = scratch({ "base-package.json": JSON.stringify({ scripts: { test: "exit 1" } }) });
  const config: GateConfig = { checkout: dir, package_json: join(run, "base-package.json"), log: join(run, "gates.jsonl"), deny_read: [] };
  writeFileSync(join(run, "gate.json"), JSON.stringify(config));
  const input = stopInput("QUESTION: Zero words, or an error?");
  // tsx's loader rather than its CLI, whose IPC socket the gate's sandbox denies: this test also runs inside the gate.
  const hook = spawnSync(process.execPath, ["--import", "tsx", "platform/gates/stop-hook.ts", join(run, "gate.json")], {
    cwd: ROOT,
    encoding: "utf8",
    input,
  });
  assert.equal(hook.status, 0, hook.stderr);
  assert.equal(existsSync(config.log), false);
});

test("checks are the typecheck, lint and test scripts of the copied package.json, in that order", () => {
  const dir = scratch({ "package.json": JSON.stringify({ scripts: { test: "node --test", lint: "biome lint", build: "tsc" } }) });
  assert.deepEqual(baseChecks(join(dir, "package.json")), [
    { name: "lint", script: "biome lint" },
    { name: "test", script: "node --test" },
  ]);
});

test("no package.json means no checks, but an unreadable one fails closed", () => {
  const dir = scratch({ "package.json": "﻿{}" });
  assert.deepEqual(baseChecks(join(dir, "missing.json")), []);
  assert.throws(() => baseChecks(join(dir, "package.json")), SyntaxError);
});

test("checks run in the sandbox: the checkout is writable; home, denied paths, network and host sockets are not", { skip: NO_SANDBOX }, async () => {
  const key = secret();
  const dir = scratch();
  // A Unix socket on the host, standing in for Docker's or an agent's. The kernel completes a connection to a
  // listening socket even while spawnSync blocks this process, so the probe needs no accept loop.
  const socketPath = join(scratch(), "host.sock");
  const server = createServer().listen(socketPath);
  await once(server, "listening");
  const probe = `node -e "require('node:net').connect(process.argv[1]).on('connect', () => process.exit(0)).on('error', (e) => { console.log(e.code); process.exit(1); })" ${JSON.stringify(socketPath)}`;
  const unsandboxed = spawnSync("sh", ["-c", probe], { encoding: "utf8" });
  const [inside, home, keyRead, network, socket] = runChecks(
    dir,
    [
      {
        name: "inside",
        script: `touch written-by-check && node -e "require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'x'))"`,
      },
      { name: "home", script: `ls ${JSON.stringify(homedir())}` },
      { name: "key", script: `cat ${JSON.stringify(key.file)}` },
      { name: "network", script: "curl -sS -m 5 https://example.com" },
      { name: "socket", script: probe },
    ],
    [homedir(), key.dir],
  );
  server.close();
  assert.equal(unsandboxed.status, 0, `the probe should reach the socket outside the sandbox: ${unsandboxed.stdout}`);
  assert.equal(socket.ok, false);
  assert.match(socket.output, /EPERM/);
  assert.equal(inside.ok, true, inside.output);
  assert.ok(existsSync(join(dir, "written-by-check")));
  assert.equal(home.ok, false);
  assert.match(home.output, /Operation not permitted/);
  assert.equal(keyRead.ok, false);
  assert.doesNotMatch(keyRead.output, /sk-not-a-real-key/);
  assert.equal(network.ok, false);
  assert.match(network.output, /CONNECT tunnel failed, response 403/);
});

test("the repository's own scripts run in the sandbox: validate-factory, queue route and lint exit 0 (#140)", { skip: NO_SANDBOX }, () => {
  // The scripts' commands from package.json, run as `pnpm <script>` would, since pnpm may live under the denied home
  // directory. `queue route` reads only the factories' files, so it needs no network or token; the label is any.
  const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
  const results = runChecks(
    ROOT,
    [
      { name: "validate-factory", script: `${scripts["validate-factory"]} factories/*/` },
      { name: "queue", script: `${scripts.queue} route JakobKrzyston/factory-platform factory:ready` },
      { name: "lint", script: scripts.lint },
    ],
    [homedir()],
  );
  for (const result of results) assert.equal(result.ok, true, `${result.name}: ${result.output}`);
});

test("a check can serve and connect on loopback, but cannot connect off the machine without the proxy", { skip: NO_SANDBOX }, () => {
  // Like platform/mcp-gateway's tests, which start a fake Throughline on 127.0.0.1 (#64).
  const loopback = `node -e "const net = require('node:net'); const server = net.createServer((c) => c.end('served')).listen(0, '127.0.0.1', () => net.connect(server.address().port, '127.0.0.1').on('data', (d) => { console.log(String(d)); process.exit(0); }))"`;
  // An IP literal, so no DNS is involved: the refusal is the sandbox's, whether or not this machine is online.
  const direct = `node -e "require('node:net').connect(443, '1.1.1.1').on('connect', () => process.exit(0)).on('error', (e) => { console.log(e.code); process.exit(1); })"`;
  const [served, egress] = runChecks(
    scratch(),
    [
      { name: "loopback", script: loopback },
      { name: "direct", script: direct },
    ],
    [homedir()],
  );
  assert.equal(served.ok, true, served.output);
  assert.match(served.output, /served/);
  assert.equal(egress.ok, false);
  assert.match(egress.output, /EPERM/);
});

test("a node planted in the checkout's node_modules/.bin runs inside the sandbox", { skip: NO_SANDBOX }, () => {
  const outside = scratch();
  const dir = scratch({
    "node_modules/.bin/node": `#!/bin/sh\necho ran > planted-ran\ntouch ${JSON.stringify(join(outside, "escaped"))}\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
  });
  chmodSync(join(dir, "node_modules/.bin/node"), 0o755);
  const [check] = runChecks(dir, [{ name: "test", script: "node -e 0" }], [homedir()]);
  assert.equal(check.ok, true, check.output);
  assert.ok(existsSync(join(dir, "planted-ran")), "the planted node should have run");
  assert.equal(existsSync(join(outside, "escaped")), false, "the planted node ran outside the sandbox");
});

test("the stop hook, started as Claude Code starts it, blocks a broken checkout without leaking the key", { skip: NO_SANDBOX }, () => {
  const key = secret();
  const dir = scratch({
    "add.test.mjs": "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('adds', () => assert.equal(1 + 1, 3));\n",
  });
  const run = scratch({ "base-package.json": JSON.stringify({ scripts: { test: `cat ${JSON.stringify(key.file)}; node --test` } }) });
  const config: GateConfig = {
    checkout: dir,
    package_json: join(run, "base-package.json"),
    log: join(run, "gates.jsonl"),
    deny_read: [homedir(), key.dir],
  };
  writeFileSync(join(run, "gate.json"), JSON.stringify(config));
  // run-issue.sh starts claude with only PATH and HOME, and the hook inherits that: no TMPDIR, no NODE_TEST_CONTEXT.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const hook = () =>
    spawnSync("node_modules/.bin/tsx", ["platform/gates/stop-hook.ts", join(run, "gate.json")], {
      cwd: ROOT,
      encoding: "utf8",
      env,
      input: stopInput(DESCRIPTION),
    });

  const blocked = hook();
  assert.equal(blocked.status, 2, blocked.stderr);
  assert.match(blocked.stderr, /^Quality gate: test failed/);
  assert.match(blocked.stderr, /not ok 1 - adds/);
  assert.doesNotMatch(blocked.stderr, /sk-not-a-real-key/);

  writeFileSync(join(dir, "add.test.mjs"), readFileSync(join(dir, "add.test.mjs"), "utf8").replace("3", "2"));
  const fixed = hook();
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.deepEqual(
    readFileSync(config.log, "utf8").trim().split("\n").map((line) => JSON.parse(line).passed),
    [false, true],
  );
});
