/** Tests the benchmark case reader, the summary table, and run-issue.sh's replay mode, which must write nothing
 *  to GitHub and mark its rows benchmark. Run: pnpm test */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";

import { readRuns } from "../dashboard/dashboard";
import { openRunLog } from "../runlog/runlog";
import { formatSummary } from "./bench";
import { parseCase } from "./cases";

// The format TL-14 owns, as the brief for TL-15 gives it.
const CASE = `---
issue: 12
pr: 47
base_sha: d40a26e0ffeed40a26e0ffeed40a26e0ffeed40a
role: implement
stages: spec, implement, review
files: platform/runlog/runlog.ts, scripts/run-issue.sh
checks: pnpm test
---
## Issue

TL-12: Run log rows

\`\`\`\`markdown
Every run writes a row.

## Acceptance

- A row per run.
\`\`\`\`

## Expected outcome

runlog.ts writes the row.
`;

test("parseCase reads the settings and splits the issue snapshot into title and body", () => {
  assert.deepEqual(parseCase("12-run-log-rows", CASE), {
    id: "12-run-log-rows",
    issue: 12,
    pr: 47,
    base_sha: "d40a26e0ffeed40a26e0ffeed40a26e0ffeed40a",
    role: "implement",
    stages: ["spec", "implement", "review"],
    files: ["platform/runlog/runlog.ts", "scripts/run-issue.sh"],
    checks: "pnpm test",
    title: "TL-12: Run log rows",
    body: "Every run writes a row.\n\n## Acceptance\n\n- A row per run.",
    expected: "runlog.ts writes the row.",
  });
});

test("parseCase accepts a review of the case's PR alone, and refuses a review with nothing to review", () => {
  const reviewOnly = parseCase("c", CASE.replace("spec, implement, review", "review"));
  assert.deepEqual([reviewOnly.stages, reviewOnly.pr], [["review"], 47]);
  assert.throws(() => parseCase("c", CASE.replace("spec, implement, review", "review").replace("pr: 47\n", "")), /needs an implement stage before it or a pr/);
});

test("parseCase refuses an unknown stage, a missing snapshot or expected outcome, and a base that is not a commit", () => {
  assert.throws(() => parseCase("c", CASE.replace("spec, implement", "spec, build")), /unknown stages: build/);
  assert.throws(() => parseCase("c", CASE.replace("## Issue", "## Problem")), /missing ## Issue/);
  assert.throws(() => parseCase("c", CASE.replace("runlog.ts writes the row.\n", "")), /missing ## Expected outcome/);
  assert.throws(() => parseCase("c", CASE.replace("base_sha: d40a", "base_sha: main")), /base_sha must be a commit/);
});

test("formatSummary aligns the columns, totals cost and wall time, and lists each result's scores", () => {
  const table = formatSummary([
    {
      case: "12-run-log-rows",
      role: "spec",
      outcome: "done",
      checks_passed: null,
      cost_usd: 0.123,
      wall_seconds: 40,
      scores: [{ scorer: "cost", score: 0.123, reason: "$0.123 for spec in 40s" }],
    },
    {
      case: "12-run-log-rows",
      role: "implement",
      outcome: "failed",
      checks_passed: false,
      cost_usd: 2,
      wall_seconds: 900,
      scores: [
        { scorer: "cost", score: 2, reason: "$2.000 for implement in 900s" },
        { scorer: "tests", score: 0, reason: "implement ended failed and handed off no patch" },
      ],
    },
    { case: "12-run-log-rows", role: "review", outcome: "skipped", checks_passed: null, cost_usd: null, wall_seconds: null, scores: [] },
  ]);
  assert.equal(
    table,
    [
      "case             role       outcome  checks  cost   wall time  scores",
      "12-run-log-rows  spec       done     -       $0.12  40s        cost 0.123",
      "12-run-log-rows  implement  failed   failed  $2.00  900s       cost 2, tests 0",
      "12-run-log-rows  review     skipped  -       -      -          -",
      "total                                        $2.12  940s",
    ].join("\n"),
  );
});

// The base step runs the command under srt, which needs macOS here and cannot start inside the gate's own (as in
// platform/gates/gates.test.ts).
const NO_SANDBOX =
  process.platform !== "darwin"
    ? "the sandbox tests need macOS"
    : process.env.SANDBOX_RUNTIME === "1" && "the sandbox tests cannot start a sandbox inside the gate's";

const REPO_ROOT =join(dirname(new URL(import.meta.url).pathname), "../..");
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0], args.slice(1), { cwd, encoding: "utf8" }).trim();

/** The values claude was given for --allowedTools, which takes every argument up to the next flag. */
function allowedTools(runDir: string): string[] {
  const args = readFileSync(join(runDir, "args.txt"), "utf8").trimEnd().split("\n");
  const start = args.indexOf("--allowedTools") + 1;
  const end = args.findIndex((arg, i) => i >= start && arg.startsWith("--"));
  return args.slice(start, end);
}

/** The clone the fake claude ran in, with symlinks resolved. */
const clone = (runDir: string): string => readFileSync(join(runDir, "cwd.txt"), "utf8").trim();

/** A stand-in for claude: records its arguments and directory, then finishes at once, as the run's gate would record a pass,
 *  with a change in the clone. A spec agent answers with spec.md beside it: run-issue.sh starts claude under env -i. */
const FAKE_CLAUDE = `#!/usr/bin/env bash
if [[ \${1:-} == --version ]]; then echo "0.0.0 (fake)"; exit 0; fi
args=("$@")
while [[ $# -gt 0 ]]; do [[ $1 == --settings ]] && settings=$2; shift; done
run_dir=$(dirname "$settings")
printf '%s\\n' "\${args[@]}" > "$run_dir/args.txt"
pwd -P > "$run_dir/cwd.txt"
cat > /dev/null
git log --all --format=%H > "$run_dir/history.txt"
printf '%s' "\${GIT_CONFIG_GLOBAL-unset}" > "$run_dir/gitconfig_global.txt"
git status >/dev/null 2>&1; echo $? > "$run_dir/git_status_exit.txt"
git log -1 >/dev/null 2>&1; echo $? > "$run_dir/git_log_exit.txt"
if [[ $(jq -r .contract "$run_dir/run.json") == review ]]; then
  result=$'## Findings\\n\\nNone.'
elif [[ $(jq -r .contract "$run_dir/run.json") == spec ]]; then
  echo '{"passed": true, "checks": [], "description_problems": []}' >> "$run_dir/gates.jsonl"
  result=$(cat "$(dirname "$0")/spec.md")
else
  echo '{"passed": true, "checks": [], "description_problems": []}' >> "$run_dir/gates.jsonl"
  echo replayed > replayed.txt
  result="A description."
fi
# A distress line in a message and one in the final result, as an agent writes them (#87).
jq -cn '{type: "assistant", message: {id: "m1", content: [{type: "text", text: "DISTRESS: gh is not installed here."}]}}'
result+=$'\\nDISTRESS: the replayed tool was refused.'
jq -cn --arg result "$result" '{type: "result", subtype: "success", is_error: false, result: $result,
  num_turns: 1, duration_ms: 1000, total_cost_usd: 0.01,
  modelUsage: {fake: {inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0}}}'
`;

test(
  "a replay reads and writes nothing on GitHub, pushes nothing, sees no commit after its base, and its rows are benchmark rows the dashboard leaves out",
  // run-issue.sh starts tsx's CLI, whose IPC socket the gate's sandbox denies.
  { skip: process.env.SANDBOX_RUNTIME === "1" && "run-issue.sh cannot run inside the gate's sandbox" },
  async (t) => {
    const work = mkdtempSync(join(tmpdir(), "replay-"));

    // This checkout's files as they are now, untracked ones included, ignored ones (such as .env.local) not.
    const root = join(work, "root");
    for (const file of sh(REPO_ROOT, "git", "ls-files", "-co", "--exclude-standard").split("\n")) {
      if (existsSync(join(REPO_ROOT, file))) cpSync(join(REPO_ROOT, file), join(root, file), { recursive: true });
    }
    symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));
    // A factory of the test's own, whose agents are named for nothing run-issue.sh knows: their contracts pick
    // what each is given and what becomes of its answer (TL-18).
    const agent = (contract: string, tools: string) =>
      `---\ndescription: A test agent.\ncontract: ${contract}\nmodel: fake\ntools: ${tools}\nbudget_usd: 1\ntime_limit_seconds: 60\n---\nDo the ${contract}.\n`;
    const demo = {
      "agents/build/agent.md": agent("pull-request", "Bash, Edit, Read, Write"),
      "agents/check/agent.md": agent("review", "Bash, Read"),
      "agents/plan/agent.md": agent("spec", "Read"),
      "agents/triage/agent.md": agent("note", "Read"),
      "agents/check/skills/cite/SKILL.md": "---\nname: cite\n---\nCite the check skill.\n\n---\n\nAfter a rule.\n",
      "agents/check/skills/plain/SKILL.md": "A skill without front matter.\n",
      "skills/pr-description/SKILL.md": "Describe the build skill.\n",
    };
    for (const [path, text] of Object.entries(demo)) {
      mkdirSync(dirname(join(root, "factories/demo", path)), { recursive: true });
      writeFileSync(join(root, "factories/demo", path), text);
    }
    sh(root, "git", "init", "--quiet");
    writeFileSync(join(root, ".git/info/exclude"), "node_modules\n");
    sh(root, "git", "add", "-A");
    sh(root, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "factory");

    // The repository the case replays on.
    const target = join(work, "target");
    mkdirSync(target);
    sh(target, "git", "init", "--quiet");
    writeFileSync(join(target, "README.md"), "target\n");
    sh(target, "git", "add", "-A");
    sh(target, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "base");
    const baseSha = sh(target, "git", "rev-parse", "HEAD");
    // The commit that closed the issue, which the agent must not be able to read.
    writeFileSync(join(target, "answer.txt"), "answer\n");
    sh(target, "git", "add", "-A");
    sh(target, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "answer");

    // gh fails and records every call; git records every call and then runs.
    const bin = join(work, "bin");
    const calls = join(work, "calls.log");
    mkdirSync(bin);
    const write = (name: string, text: string) => {
      writeFileSync(join(bin, name), text);
      chmodSync(join(bin, name), 0o755);
    };
    write("gh", `#!/usr/bin/env bash\necho "gh $*" >> "${calls}"\nexit 1\n`);
    write("git", `#!/usr/bin/env bash\necho "git $*" >> "${calls}"\nexec "${sh(work, "which", "git")}" "$@"\n`);
    write("claude", FAKE_CLAUDE);
    // Every run starts in the same second, so the four run directories counted below must not depend on timing (#110).
    write("date", `#!/usr/bin/env bash\nif [[ \${2:-} == +%Y%m%dT%H%M%SZ ]]; then echo 20261128T000000Z; else exec "${sh(work, "which", "date")}" "$@"; fi\n`);

    const replay = (agent: string, patch: string, extra: Record<string, string> = {}, fakeSpec = "", specBody = "Write replayed.txt.") => {
      writeFileSync(join(bin, "spec.md"), fakeSpec);
      const file = join(work, `${agent}.json`);
      const spec = { user: { login: "factory" }, body: `<!-- factory:spec -->\n\n${specBody}` };
      writeFileSync(file, JSON.stringify({ source: target, base: "main", base_sha: baseSha, title: "T", body: "B", comments: [spec], patch }));
      return spawnSync("bash", [join(root, "scripts/run-issue.sh"), agent, "https://github.com/o/r/issues/7"], {
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME, ANTHROPIC_API_KEY: "test", DATABASE_URL: "", REPLAY: file, FACTORY: "demo", ...extra },
        encoding: "utf8",
      });
    };

    const build = replay("build", "");
    assert.equal(build.status, 0, build.stderr);
    const patch = build.stdout.trim();
    assert.match(readFileSync(patch, "utf8"), /\+\+\+ b\/replayed.txt/);
    assert.equal(readFileSync(join(dirname(patch), "history.txt"), "utf8").trim(), baseSha);
    // Git works in the agent's Bash although HOME holds a ~/.gitconfig git rejects, because the agent's environment
    // points git's global config at /dev/null (#101).
    const runFile = (name: string) => readFileSync(join(dirname(patch), name), "utf8").trim();
    assert.equal(runFile("gitconfig_global.txt"), "/dev/null");
    assert.equal(runFile("git_status_exit.txt"), "0");
    assert.equal(runFile("git_log_exit.txt"), "0");
    // The branch carries the run directory's unique suffix, so a second run in the same second gets its own (#110).
    const suffix = basename(dirname(patch)).split("-").at(-1);
    assert.equal(JSON.parse(readFileSync(join(dirname(patch), "run.json"), "utf8")).branch, `factory/issue-7-20261128T000000Z-${suffix}`);
    // Each agent gets the file tools its agent.md lists, confined to the clone; a pull-request agent creates files
    // with Write (#67). The rules are absolute and resolved, so a cd in Bash does not move them (#168).
    assert.deepEqual(allowedTools(dirname(patch)), ["Read", "Edit", "Write"].map((tool) => `${tool}(/${clone(dirname(patch))}/**)`));
    // The pull-request contract hands the agent the factory's pr-description skill, whose gate it runs under.
    const buildArgs = readFileSync(join(dirname(patch), "args.txt"), "utf8");
    assert.match(buildArgs, /Do the pull-request\.\n\nWrite the pull request description as this skill says:\n\nDescribe the build skill\./);
    assert.match(readFileSync(join(dirname(patch), "settings.json"), "utf8"), /stop-hook\.ts/);
    const check = replay("check", patch);
    assert.equal(check.status, 0, check.stderr);
    assert.match(readFileSync(check.stdout.trim(), "utf8"), /## Findings/);
    // The reviewer, which lists neither Edit nor Write, can only read, and gets its own skills without their front
    // matter, then the standing rules its citation gate checks.
    assert.deepEqual(allowedTools(dirname(check.stdout.trim())), [`Read(/${clone(dirname(check.stdout.trim()))}/**)`]);
    const checkArgs = readFileSync(join(dirname(check.stdout.trim()), "args.txt"), "utf8");
    assert.match(checkArgs, /Do the review\.\n\nCite the check skill\.\n\n---\n\nAfter a rule\.\n\nA skill without front matter\.\n\n# Standing rules/);
    assert.doesNotMatch(checkArgs, /name: cite|Describe the build skill/);
    assert.match(readFileSync(join(dirname(check.stdout.trim()), "settings.json"), "utf8"), /standards\.ts review-hook/);

    // Every contract's system prompt ends with the platform's distress paragraph, and no text a run publishes or
    // prints keeps a distress line (#87).
    const good = "## Tests\nT\n\n## Verification\n```sh\npnpm test\n```\n";
    const plan = replay("plan", patch, {}, good);
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /^<!-- factory:spec -->/);
    const triage = replay("triage", patch);
    assert.equal(triage.status, 0, triage.stderr);
    const prompt = readFileSync(join(root, "platform/distress/prompt.md"), "utf8").trimEnd();
    // The system prompt is the argument after --append-system-prompt, so its last line is the one before the next flag.
    const runsDir = join(root, ".runlog/runs");
    const dirs = readdirSync(runsDir).map((d) => join(runsDir, d));
    assert.equal(dirs.length, 4);
    for (const dir of dirs) {
      const args = `${readFileSync(join(dir, "args.txt"), "utf8").trimEnd()}\n--`;
      assert.ok(args.includes(`\n${prompt}\n--`), `${dir}: the system prompt does not end with the distress paragraph`);
    }
    for (const out of [build.stdout, check.stdout, plan.stdout, triage.stdout, readFileSync(check.stdout.trim(), "utf8")]) {
      assert.doesNotMatch(out, /DISTRESS/);
    }

    const db = await openRunLog("", join(root, ".runlog/runlog.db"));
    const rows = await db.query("SELECT role, status, benchmark, checks_passed, cost_usd FROM runs ORDER BY started_at");
    assert.deepEqual(
      rows.map((r) => ({ ...r })),
      [
        { role: "build", status: "done", benchmark: 1, checks_passed: 1, cost_usd: 0.01 },
        { role: "check", status: "done", benchmark: 1, checks_passed: null, cost_usd: 0.01 },
        { role: "plan", status: "done", benchmark: 1, checks_passed: null, cost_usd: 0.01 },
        { role: "triage", status: "done", benchmark: 1, checks_passed: null, cost_usd: 0.01 },
      ],
    );
    // Each run's transcript held the message's line once (the final result is a result line, not a message).
    const distress = await db.query("SELECT r.role, d.seq, d.text FROM distress d JOIN runs r ON r.id = d.run_id ORDER BY r.started_at, d.seq");
    assert.deepEqual(
      distress.map((d) => ({ ...d })),
      ["build", "check", "plan", "triage"].map((role) => ({ role, seq: 1, text: "gh is not installed here." })),
    );
    assert.deepEqual(await readRuns(db), []);
    await db.close();

    // A spec agent, in either factory and in replay, runs under the spec hook, and its spec is checked after the run (#88).
    for (const factory of ["demo", "docs"]) {
      const agentName = factory === "demo" ? "plan" : "spec";
      const ok = replay(agentName, "", { FACTORY: factory }, good);
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /^<!-- factory:spec -->\n\n## Tests/);
      // The settings of the run just made: the newest settings.json, not any run's.
      const runs = join(root, ".runlog/runs");
      const newest = readdirSync(runs)
        .map((d) => join(runs, d, "settings.json"))
        .filter((f) => existsSync(f))
        .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
        .at(-1) as string;
      assert.match(readFileSync(newest, "utf8"), /spec-hook\.ts/);
      const bad = replay(agentName, "", { FACTORY: factory }, "## Tests\nT\n");
      assert.equal(bad.status, 1);
      assert.equal(bad.stdout, "");
      assert.match(bad.stderr, /no `## Verification` section/);
      const none = replay(agentName, "", { FACTORY: factory }, "## Verification\nNone: prose only\n");
      assert.equal(none.status, 0, none.stderr);
    }

    // A spec with `None: <why>` or no section runs as today, and run.json and the gate say which (#89).
    const lastRunDir = () => {
      const runs = join(root, ".runlog/runs");
      return readdirSync(runs).map((d) => join(runs, d)).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs).at(-1) as string;
    };
    const lastRun = (file: string) => JSON.parse(readFileSync(join(lastRunDir(), file), "utf8"));
    const noneSpec = replay("build", "", {}, "", "## Verification\nNone: nothing can tell.\n");
    assert.equal(noneSpec.status, 0, noneSpec.stderr);
    assert.deepEqual(lastRun("run.json").verification, { none: "nothing can tell." });
    assert.equal(lastRun("gate.json").verification, null);
    // A spec with no valid section records why, so the footer does not read as a spec that chose none.
    const noSection = replay("build", "");
    assert.equal(noSection.status, 0, noSection.stderr);
    assert.ok(lastRun("run.json").verification.problems.length > 0);

    // The base step: a command that exits 0 before any change proves nothing, so the run ends with the question and
    // exit 3, and claude is never started. It runs the command in the gate's sandbox, so it needs one (srt).
    await t.test(
      "a verification command that passes on the base ends the run with a question, and claude is never called",
      { skip: NO_SANDBOX },
      () => {
        const claudeRuns = readdirSync(join(root, ".runlog/runs")).filter((d) => existsSync(join(root, ".runlog/runs", d, "args.txt"))).length;
        const passing = replay("build", "", {}, "", "## Verification\n```sh\ntrue\n```\n");
        assert.equal(passing.status, 3, passing.stderr);
        const question = "The spec's verification command already passes before any change, so it proves nothing: true. Should the spec be rewritten?";
        assert.equal(passing.stdout.trim(), question);
        assert.equal(readdirSync(join(root, ".runlog/runs")).filter((d) => existsSync(join(root, ".runlog/runs", d, "args.txt"))).length, claudeRuns);
        assert.equal(lastRun("run.json").question, question);
        assert.deepEqual(lastRun("run.json").verification, { command: "true", base_exit: 0 });
        // A command that fails on the base lets the agent start, and run.json and gate.json record it. It sees no
        // secret of the script's (ANTHROPIC_API_KEY is set), and what it writes on the base stays out of the PR.
        const command = 'echo marker-on-stderr >&2; touch leftover.txt; test -f replayed.txt || test -n "$ANTHROPIC_API_KEY"';
        const failing = replay("build", "", {}, "", `## Verification\n\`\`\`sh\n${command}\n\`\`\`\n`);
        assert.equal(failing.status, 0, failing.stderr);
        assert.deepEqual(lastRun("run.json").verification, { command, base_exit: 1, base_output: "marker-on-stderr\n", head_exit: null });
        assert.equal(lastRun("gate.json").verification, command);
        const runs = join(root, ".runlog/runs");
        const newest = readdirSync(runs).map((d) => join(runs, d)).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs).at(-1) as string;
        assert.doesNotMatch(readFileSync(join(newest, "changes.patch"), "utf8"), /leftover\.txt/);
        // The base run's output reaches the implement agent's prompt, with the command and the exit code.
        const prompt = readFileSync(join(newest, "prompt.md"), "utf8");
        assert.match(prompt, /failed on the untouched base, with exit code 1/);
        // The prompt trims the output's trailing newlines, so the fence closes on the next line.
        assert.match(prompt, /```text\nmarker-on-stderr\n```/);
        assert.ok(prompt.includes(command));

        // A command that crashes on the base still starts the agent, and the crash is in the prompt.
        const crashing = replay("build", "", {}, "", "## Verification\n```sh\nnode -e \"throw new Error('boom')\"\n```\n");
        assert.equal(crashing.status, 0, crashing.stderr);
        assert.match(lastRun("run.json").verification.base_output, /boom/);
        assert.match(readFileSync(join(lastRunDir(), "prompt.md"), "utf8"), /boom/);

        // A command that fails with no output has an empty base_output.
        const quiet = replay("build", "", {}, "", "## Verification\n```sh\nexit 1\n```\n");
        assert.equal(quiet.status, 0, quiet.stderr);
        assert.equal(lastRun("run.json").verification.base_output, "");

        // A spec with no command has no verification section in the prompt.
        const noneAgain = replay("build", "", {}, "", "## Verification\nNone: nothing can tell.\n");
        assert.equal(noneAgain.status, 0, noneAgain.stderr);
        assert.doesNotMatch(readFileSync(join(lastRunDir(), "prompt.md"), "utf8"), /verification command failed/);
      },
    );

    const log = readFileSync(calls, "utf8");
    assert.doesNotMatch(log, /^gh /m);
    assert.doesNotMatch(log, /^git .*\bpush\b/m);

    const specDb = await openRunLog("", join(root, ".runlog/runlog.db"));
    const specRows = await specDb.query("SELECT benchmark FROM runs WHERE role IN ('plan', 'spec')");
    assert.equal(specRows.length, 7);
    assert.ok(specRows.every((r) => r.benchmark === 1));
    await specDb.close();
  },
);

test("bench uses another benchmark's results for the stages given to it, hands them on, and ends a case where they ended", () => {
  const work = mkdtempSync(join(tmpdir(), "bench-reuse-"));
  const root = join(work, "root");
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "factories/demo"), { recursive: true });
  writeFileSync(join(root, "factories/demo/factory.yaml"), "\n");
  // Stands in for run-issue.sh: records the role and the comments it was given, then answers.
  writeFileSync(
    join(root, "scripts/run-issue.sh"),
    `#!/usr/bin/env bash\nprintf '%s %s\\n' "$1" "$(jq -c '[.comments[].body]' "$REPLAY")" >> "${work}/runs.log"\necho '' > "${work}/$1.out"\nif [[ $1 == triage ]]; then echo "a note"; else echo "${work}/$1.out"; fi\n`,
  );
  sh(root, "git", "init", "--quiet", "--initial-branch=main");
  sh(root, "git", "remote", "add", "origin", "https://github.com/o/r.git");
  sh(root, "git", "add", "-A");
  sh(root, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "factory");
  const sha = sh(root, "git", "rev-parse", "HEAD");
  sh(root, "git", "update-ref", "refs/remotes/origin/main", sha);
  sh(root, "git", "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const bin = join(work, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\n");
  chmodSync(join(bin, "pnpm"), 0o755);

  const result = (id: string, role: string, outcome: string, output?: string) => ({
    case: id, role, outcome, checks_passed: null, cost_usd: 0.01, wall_seconds: 1, scores: [], output,
  });
  const reuse = [
    result("1-passed", "triage", "done", "kept note"),
    result("1-passed", "spec", "done", "<!-- factory:spec -->\nkept spec"),
    result("2-asked", "triage", "needs_human"),
  ];
  const cases = ["1-passed", "2-asked"].map((id) => ({
    id, issue: 1, pr: null, base_sha: sha, role: "implement", stages: ["triage", "spec", "implement"], files: [], checks: "", title: "T", body: "B", expected: "",
  }));
  const driver = join(work, "driver.mts");
  writeFileSync(
    driver,
    `import { bench } from ${JSON.stringify(join(REPO_ROOT, "platform/bench/bench.ts"))};
const [root, cases, reuse] = JSON.parse(process.argv[2]);
process.stdout.write(JSON.stringify(await bench(root, "demo", "main", cases, 10, reuse)));\n`,
  );
  // bench refuses a checkout outside the home directory, and opens its run log under the working directory.
  const run = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), driver, JSON.stringify([root, cases, reuse])], {
    cwd: root,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: work, DATABASE_URL: "", FACTORY_BOT: "" },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const results: { case: string; role: string; output?: string }[] = JSON.parse(run.stdout);
  assert.deepEqual(
    results.map((r) => `${r.case} ${r.role}`),
    ["1-passed triage", "1-passed spec", "1-passed implement", "2-asked triage"],
  );
  // Only implement ran, on the reused triage note and spec.
  assert.equal(
    readFileSync(join(work, "runs.log"), "utf8"),
    `implement ${JSON.stringify(["**Triage**\n\nkept note", "<!-- factory:spec -->\nkept spec"])}\n`,
  );
  assert.equal(results[2].output, realpathSync(join(work, "implement.out")));
});
