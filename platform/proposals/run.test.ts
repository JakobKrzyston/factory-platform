/** Tests run-issue.sh's `issues` contract with a fake claude and a fake gh: a replay writes proposals.md and calls no
 *  gh; a run files each proposal once, labelled factory:proposed, and a second run files nothing; an answer with
 *  problems files nothing. Run: pnpm test */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const REPO_ROOT = join(dirname(new URL(import.meta.url).pathname), "../..");
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0], args.slice(1), { cwd, encoding: "utf8" }).trim();

const proposal = (title: string) => `### ${title}\n\nWhy it matters.\n\n**Acceptance**\n\n- [ ] it is done\n`;

// Answers with the file beside it, under env -i, as the bench test's spec agent does.
const FAKE_CLAUDE = `#!/usr/bin/env bash
if [[ \${1:-} == --version ]]; then echo "0.0.0 (fake)"; exit 0; fi
cat > /dev/null
result=$(cat "$(dirname "$0")/answer.md")
jq -cn --arg result "$result" '{type: "result", subtype: "success", is_error: false, result: $result,
  num_turns: 1, duration_ms: 1000, total_cost_usd: 0.01,
  modelUsage: {fake: {inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0}}}'
`;

// Records every call. Serves the clone, the issue, no comments, the open issues listed in open.txt (one title a
// line), and files an issue by recording its JSON on one line, so the line count is the issue number.
const FAKE_GH = (work: string, source: string) => `#!/usr/bin/env bash
echo "gh $*" >> "${work}/calls.log"
case "$1 $2" in
  "repo clone") shift 2; repo=$1; dir=$2; shift 3; exec git clone "$@" "${source}" "$dir" ;;
  "issue view") echo '{"title": "T", "body": "B"}' ;;
  "api --paginate")
    case "$3" in
      */comments) ;;
      *issues\\?state=open*) cat "${work}/open.txt" ;;
    esac ;;
  "api repos/o/r/issues")
    jq -c . >> "${work}/filed.jsonl"
    echo "https://github.com/o/r/issues/$(wc -l < "${work}/filed.jsonl" | tr -d ' ')" ;;
  *) exit 1 ;;
esac
`;

test(
  "an issues agent's replay writes proposals.md and calls no gh; a run files each proposal once and files nothing the second time",
  { skip: process.env.SANDBOX_RUNTIME === "1" && "run-issue.sh cannot run inside the gate's sandbox" },
  () => {
    const work = mkdtempSync(join(tmpdir(), "proposals-run-"));
    const root = join(work, "root");
    for (const file of sh(REPO_ROOT, "git", "ls-files", "-co", "--exclude-standard").split("\n")) {
      try {
        if (existsSync(join(REPO_ROOT, file))) cpSync(join(REPO_ROOT, file), join(root, file), { recursive: true });
      } catch (error) {
        // A file the user cannot read is no part of the factory.
        if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
      }
    }
    symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));
    mkdirSync(join(root, "factories/demo/agents/scout"), { recursive: true });
    writeFileSync(
      join(root, "factories/demo/agents/scout/agent.md"),
      "---\ndescription: Finds cleanup.\ncontract: issues\nmodel: fake\ntools: Bash, Read\nbudget_usd: 1\ntime_limit_seconds: 60\n---\nPropose issues.\n",
    );
    sh(root, "git", "init", "--quiet");
    writeFileSync(join(root, ".git/info/exclude"), "node_modules\n");
    sh(root, "git", "add", "-A");
    sh(root, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "factory");

    const target = join(work, "target");
    mkdirSync(target);
    sh(target, "git", "init", "--quiet", "-b", "main");
    writeFileSync(join(target, "README.md"), "target\n");
    sh(target, "git", "add", "-A");
    sh(target, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "base");
    const baseSha = sh(target, "git", "rev-parse", "HEAD");

    const bin = join(work, "bin");
    mkdirSync(bin);
    const write = (name: string, text: string) => {
      writeFileSync(join(bin, name), text);
      chmodSync(join(bin, name), 0o755);
    };
    write("claude", FAKE_CLAUDE);
    write("gh", FAKE_GH(work, target));
    writeFileSync(join(work, "open.txt"), "");

    const run = (answer: string, extra: Record<string, string> = {}) => {
      writeFileSync(join(bin, "answer.md"), answer);
      return spawnSync("bash", [join(root, "scripts/run-issue.sh"), "scout", "https://github.com/o/r/issues/7"], {
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME, ANTHROPIC_API_KEY: "test", DATABASE_URL: "", FACTORY: "demo", ...extra },
        encoding: "utf8",
      });
    };
    const calls = () => (existsSync(join(work, "calls.log")) ? readFileSync(join(work, "calls.log"), "utf8") : "");
    const filed = () => (existsSync(join(work, "filed.jsonl")) ? readFileSync(join(work, "filed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
    const answer = `Looked around.\n\n## Proposed issues\n\n${proposal("Delete the dead script")}\n${proposal("Rename the helper")}`;

    // A replay: the file, no gh.
    const replayFile = join(work, "replay.json");
    writeFileSync(replayFile, JSON.stringify({ source: target, base: "main", base_sha: baseSha, title: "T", body: "B", comments: [] }));
    const replayed = run(answer, { REPLAY: replayFile });
    assert.equal(replayed.status, 0, replayed.stderr);
    const path = replayed.stdout.trim();
    assert.match(path, /proposals\.md$/);
    assert.match(readFileSync(path, "utf8"), /### Delete the dead script/);
    assert.equal(calls(), "");
    const replayRun = JSON.parse(readFileSync(join(dirname(path), "run.json"), "utf8"));
    assert.deepEqual([replayRun.proposals, replayRun.proposals_filed], [2, 0]);
    assert.match(readFileSync(join(dirname(path), "settings.json"), "utf8"), /proposals\.ts proposals-hook/);

    // An answer with a problem files nothing.
    const bad = run("## Proposed issues\n\n### No acceptance\n\nJust words.\n");
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /no acceptance list/);
    assert.equal(filed().length, 0);

    // A run files each proposal once, labelled factory:proposed, with a footer.
    const first = run(answer);
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(first.stdout.trim().split("\n"), ["https://github.com/o/r/issues/1", "https://github.com/o/r/issues/2"]);
    const issues = filed();
    assert.deepEqual(issues.map((i) => i.title), ["Delete the dead script", "Rename the helper"]);
    assert.ok(issues.every((i) => JSON.stringify(i.labels) === JSON.stringify(["factory:proposed"])));
    assert.match(issues[0].body, /\*\*Acceptance\*\*\n\n- \[ \] it is done/);
    assert.match(issues[0].body, /`demo` factory's `scout` agent, run `[^`]+`, started from https:\/\/github.com\/o\/r\/issues\/7\./);
    assert.match(issues[0].body, /Add `factory:ready` to queue this for the factory\.$/);
    assert.doesNotMatch(calls(), /label|factory:ready/);
    const firstRun = JSON.parse(readFileSync(sh(root, "bash", "-c", "ls -d .runlog/runs/* | tail -1").replace(/^/, `${root}/`) + "/run.json", "utf8"));
    assert.deepEqual([firstRun.proposals, firstRun.proposals_filed], [2, 2]);

    // The same titles again, now open: nothing is filed. A pull request is not an issue, so the fake lists only titles.
    writeFileSync(join(work, "open.txt"), "Delete the dead script\nRename the helper\n");
    const second = run(answer);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(second.stdout.trim().split("\n"), ["skipped (already open): Delete the dead script", "skipped (already open): Rename the helper"]);
    assert.equal(filed().length, 2);

    const none = run("## Proposed issues\n\nNone.\n");
    assert.equal(none.status, 0, none.stderr);
    assert.equal(none.stdout.trim(), "No proposals.");
    assert.equal(filed().length, 2);
  },
);
