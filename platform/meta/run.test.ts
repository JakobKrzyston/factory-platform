/** Tests run-issue.sh's `meta` contract (TL-22) with a fake claude and a fake gh, against a run log seeded with
 *  production runs: with nothing to improve it says so and starts no agent; a change outside the target factory, or
 *  into its review agent when the target is the review pass rate, opens no pull request; a change inside it opens a
 *  draft PR whose title and footer state the metric and the expected direction. Run: pnpm test */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { openRunLog } from "../runlog/runlog";

const REPO_ROOT = join(dirname(new URL(import.meta.url).pathname), "../..");
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0], args.slice(1), { cwd, encoding: "utf8" }).trim();

// Runs edit.sh in the clone, as an agent's tools would, then tries to finish with answer.md: it runs the Stop hook from
// its settings as Claude Code does and records the hook's exit status. Records each call.
const FAKE_CLAUDE = `#!/usr/bin/env bash
if [[ \${1:-} == --version ]]; then echo "0.0.0 (fake)"; exit 0; fi
while [[ $# -gt 0 ]]; do [[ $1 == --settings ]] && settings=$2; shift; done
echo called >> "$(dirname "$0")/claude-calls.log"
pwd -P > "$(dirname "$settings")/cwd.txt"
cat > /dev/null
bash "$(dirname "$0")/edit.sh"
result=$(cat "$(dirname "$0")/answer.md")
hook=$(jq -r '.hooks.Stop[0].hooks[0].command' "$settings")
status=0
jq -n --arg m "$result" '{last_assistant_message: $m}' | bash -c "$hook" 2> "$(dirname "$settings")/hook-stderr.txt" || status=$?
echo "$status" > "$(dirname "$settings")/hook-exit.txt"
jq -cn --arg result "$result" '{type: "result", subtype: "success", is_error: false, result: $result,
  num_turns: 1, duration_ms: 1000, total_cost_usd: 0.01,
  modelUsage: {fake: {inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0}}}'
`;

// Serves the clone, an open issue and no comments, and records a created PR's arguments, NUL-separated.
const FAKE_GH = (work: string, source: string) => `#!/usr/bin/env bash
echo "gh $1 $2" >> "${work}/calls.log"
case "$1 $2" in
  "repo clone") shift 2; repo=$1; dir=$2; shift 3; exec git clone "$@" "${source}" "$dir" ;;
  "issue view") if [[ "$*" == *state* ]]; then echo OPEN; else echo '{"title": "Weekly factory improvement (2026-11-30)", "body": "B"}'; fi ;;
  "api --paginate") ;;
  "pr create") printf '%s\\0' "$@" > "${work}/pr.args"; echo "https://github.com/o/r/pull/9" ;;
  *) exit 1 ;;
esac
`;

const ANSWER = `## What was built

The implement agent is told to read the review standards first.

## Hypothesis

Reviews find what the implement agent never checked for, so telling it to read the standing rules first should raise the code factory's review pass rate; if the next four weeks' rate does not rise, the cause was elsewhere.

## How to try it

Read the prompt.

## Risk

Two-way door. Blast radius: the code factory's implement runs.

## Evidence

pnpm validate-factory factories/code: valid.
`;

test(
  "a meta run says when nothing qualifies, opens no PR for a change outside its scope, and states the metric and direction on the PR it opens",
  { skip: process.env.SANDBOX_RUNTIME === "1" && "run-issue.sh cannot run inside the gate's sandbox" },
  async () => {
    const work = mkdtempSync(join(tmpdir(), "meta-run-"));
    test.after(() => rmSync(work, { recursive: true, force: true }));
    const root = join(work, "root");
    for (const file of sh(REPO_ROOT, "git", "ls-files", "-co", "--exclude-standard").split("\n")) {
      try {
        if (existsSync(join(REPO_ROOT, file))) cpSync(join(REPO_ROOT, file), join(root, file), { recursive: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
      }
    }
    symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));
    sh(root, "git", "init", "--quiet");
    writeFileSync(join(root, ".git/info/exclude"), "node_modules\n.runlog\n");
    sh(root, "git", "add", "-A");
    sh(root, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "factory");

    // The repository the meta agent changes: a code factory with an implement and a review agent, and platform code.
    const target = join(work, "target");
    const agent = (contract: string) =>
      `---\ndescription: An agent.\ncontract: ${contract}\nmodel: haiku\ntools: Read\nbudget_usd: 1\ntime_limit_seconds: 60\n---\nWork.\n`;
    const files: Record<string, string> = {
      "factories/code/factory.yaml": "repositories: [o/r]\nforeman: implement\n",
      "factories/code/agents/implement/agent.md": agent("pull-request"),
      "factories/code/agents/review/agent.md": agent("review"),
      "platform/x.ts": "export const x = 1;\n",
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(target, path)), { recursive: true });
      writeFileSync(join(target, path), text);
    }
    sh(target, "git", "init", "--quiet", "-b", "main");
    sh(target, "git", "add", "-A");
    sh(target, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "base");

    const bin = join(work, "bin");
    mkdirSync(bin);
    const write = (name: string, text: string) => {
      writeFileSync(join(bin, name), text);
      chmodSync(join(bin, name), 0o755);
    };
    write("claude", FAKE_CLAUDE);
    write("gh", FAKE_GH(work, target));
    writeFileSync(join(bin, "answer.md"), ANSWER);

    const run = (edit: string) => {
      writeFileSync(join(bin, "edit.sh"), edit);
      return spawnSync("bash", [join(root, "scripts/run-issue.sh"), "improve", "https://github.com/o/r/issues/7"], {
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: process.env.HOME,
          ANTHROPIC_API_KEY: "test",
          DATABASE_URL: "",
          FACTORY: "meta",
          ...Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((who) => [[`GIT_${who}_NAME`, "t"], [`GIT_${who}_EMAIL`, "t@t"]])),
        },
        encoding: "utf8",
      });
    };
    const claudeCalls = () => (existsSync(join(bin, "claude-calls.log")) ? readFileSync(join(bin, "claude-calls.log"), "utf8").split("\n").filter(Boolean).length : 0);
    const lastRunDir = () => join(root, sh(root, "bash", "-c", "ls -d .runlog/runs/* | tail -1"));

    // An empty run log: nothing to improve, and no agent starts.
    const none = run("");
    assert.equal(none.status, 0, none.stderr);
    assert.match(none.stdout, /^No metric to improve: in the 28 days to \d{4}-\d{2}-\d{2}, no factory other than meta had a /);
    assert.equal(claudeCalls(), 0);

    // Production runs of the code factory: 8 of 10 reviews raised findings. A replay's runs do not count.
    const db = await openRunLog("", join(root, ".runlog/runlog.db"));
    const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    for (let i = 0; i < 10; i++) {
      await db.query(
        `INSERT INTO runs (id, factory, role, factory_sha, model, repo, issue, pr, benchmark, status, started_at, ended_at, review_findings)
         VALUES (?, 'code', 'review', 'sha', 'sonnet', 'o/r', ?, ?, ?, 'done', ?, ?, ?)`,
        [`r${i}`, i, 100 + i, false, yesterday, yesterday, i < 8 ? 2 : 0],
      );
    }
    await db.close();

    // A change that reaches into platform/ opens no PR and pushes nothing.
    const outside = run("echo 'export const x = 2;' > platform/x.ts; echo 'Better.' >> factories/code/agents/implement/agent.md");
    assert.equal(outside.status, 1);
    assert.match(outside.stderr, /reaches outside its scope, factories\/code\/agents\/, factories\/code\/skills\/, factories\/code\/README\.md, so no pull request/);
    assert.match(outside.stderr, /platform\/x\.ts is outside factories\/code\/agents\//);
    assert.equal(claudeCalls(), 1);
    assert.ok(!existsSync(join(work, "pr.args")));
    assert.equal(sh(target, "git", "branch", "--list", "factory/*"), "");
    // The stop hook refused the stop first, naming the file, as it would have told a real agent.
    assert.equal(readFileSync(join(lastRunDir(), "hook-exit.txt"), "utf8").trim(), "2");
    assert.match(readFileSync(join(lastRunDir(), "hook-stderr.txt"), "utf8"), /^Scope: you changed files you may not change.* platform\/x\.ts is outside factories\/code\/agents\/, /);
    const outsideRun = JSON.parse(readFileSync(join(lastRunDir(), "run.json"), "utf8"));
    assert.deepEqual(outsideRun.meta, { factory: "code", metric: "review", direction: "up", value: 0.2, bad: 8, sample: 10, since: outsideRun.meta.since, until: outsideRun.meta.until });
    // The agent was told the metric, and its file tools reach only the target factory. The rules are absolute and
    // resolved, so a cd in Bash does not move them (#168).
    assert.match(readFileSync(join(lastRunDir(), "prompt.md"), "utf8"), /## The metric to move\n\nThe platform read the run log and picked the worst metric: the `code` factory's review pass rate, 20% over 10 reviews/);
    const clone = readFileSync(join(lastRunDir(), "cwd.txt"), "utf8").trim();
    assert.deepEqual(outsideRun.allowed_tools, [
      `Read(/${clone}/**)`,
      ...["Edit", "Write"].flatMap((tool) => ["factories/code/agents/**", "factories/code/skills/**", "factories/code/README.md"].map((p) => `${tool}(/${clone}/${p})`)),
    ]);
    const gateConfig = JSON.parse(readFileSync(join(lastRunDir(), "gate.json"), "utf8"));
    assert.deepEqual(gateConfig.meta.scope.allowed, ["factories/code/agents/", "factories/code/skills/", "factories/code/README.md"]);

    // A trigger routes the work, so it is out of scope too: skipping the review stage is not a better factory.
    const trigger = run("mkdir -p factories/code/triggers/review && echo 'next: factory:in-review' > factories/code/triggers/review/trigger.yaml");
    assert.equal(trigger.status, 1);
    assert.match(trigger.stderr, /factories\/code\/triggers\/review\/trigger\.yaml is outside factories\/code\/agents\//);

    // The review pass rate counts the review agent, so the review agent is out of scope.
    const reviewer = run("echo 'Find less.' >> factories/code/agents/review/agent.md");
    assert.equal(reviewer.status, 1);
    assert.match(reviewer.stderr, /factories\/code\/agents\/review\/agent\.md is under factories\/code\/agents\/review\/, which you may not change/);
    assert.ok(!existsSync(join(work, "pr.args")));

    // A change inside the scope opens a draft PR that states the metric and the expected direction.
    const inside = run("echo 'Read the standing rules first.' >> factories/code/agents/implement/agent.md");
    assert.equal(inside.status, 0, inside.stderr);
    assert.equal(readFileSync(join(lastRunDir(), "hook-exit.txt"), "utf8").trim(), "0", readFileSync(join(lastRunDir(), "hook-stderr.txt"), "utf8"));
    assert.equal(inside.stdout.trim(), "https://github.com/o/r/pull/9");
    const args = readFileSync(join(work, "pr.args"), "utf8").split("\0");
    const flag = (name: string) => args[args.indexOf(name) + 1];
    assert.equal(flag("--title"), "Raise the code factory's review pass rate");
    assert.ok(args.includes("--draft"));
    const body = flag("--body");
    assert.match(body, /## Hypothesis\n\nReviews find what/);
    assert.match(body, /\| Targets \| the `code` factory's review pass rate, 20% over 10 reviews in the 28 days to \d{4}-\d{2}-\d{2} \|/);
    assert.match(body, /\| Expected direction \| up: higher is better \|/);
    assert.match(body, /\| Scope \| `factories\/code\/agents\/`, `factories\/code\/skills\/`, `factories\/code\/README\.md`, except `factories\/code\/agents\/review\/` \|/);
    assert.match(body, /\| Verification \| none: the benchmark gate \(TL-23\) compares the factory before and after this change \|/);
    assert.match(body, /Closes #7$/);
    // Pushed on the branch the benchmark gate's branch rule recognises, changing only the target factory.
    const branch = flag("--head");
    assert.match(branch, /^factory\/issue-7-meta-\d{8}T\d{6}Z-\w{6}$/);
    assert.equal(sh(target, "git", "diff", "--name-only", "main", branch), "factories/code/agents/implement/agent.md");
    assert.equal(sh(target, "git", "log", "-1", "--format=%s", branch), "Resolve #7: Raise the code factory's review pass rate");
  },
);
