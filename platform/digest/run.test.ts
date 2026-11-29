/** Tests run-issue.sh's `digest` contract with a fake claude, a fake gh and a local feed server: a run fetches the
 *  feed, gives the agent its items and prints a digest that links only to them; a digest with any other link is not
 *  printed; a feed that is down starts no agent; a replay is refused. Run: pnpm test */
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

const REPO_ROOT = join(dirname(new URL(import.meta.url).pathname), "../..");
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0], args.slice(1), { cwd, encoding: "utf8" }).trim();

// Answers with the file beside it, and records that it ran.
const FAKE_CLAUDE = `#!/usr/bin/env bash
if [[ \${1:-} == --version ]]; then echo "0.0.0 (fake)"; exit 0; fi
cat > /dev/null
echo ran >> "$(dirname "$0")/claude.log"
result=$(cat "$(dirname "$0")/answer.md")
jq -cn --arg result "$result" '{type: "result", subtype: "success", is_error: false, result: $result,
  num_turns: 1, duration_ms: 1000, total_cost_usd: 0.01,
  modelUsage: {fake: {inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0}}}'
`;

// Serves the clone, the issue and no comments; anything else is a call the digest contract should not make.
const FAKE_GH = (work: string, source: string) => `#!/usr/bin/env bash
echo "gh $*" >> "${work}/calls.log"
case "$1 $2" in
  "repo clone") shift 2; repo=$1; dir=$2; shift 3; exec git clone "$@" "${source}" "$dir" ;;
  "issue view") echo '{"title": "Weekly research digest", "body": "B"}' ;;
  "api --paginate") ;;
  *) exit 1 ;;
esac
`;

// /feed is an Atom feed with one entry dated now; anything else is a 404.
const SERVER = `
const now = new Date().toISOString();
const feed = '<feed><entry><title>Agents that test</title><published>' + now + '</published>' +
  '<link href="https://arxiv.org/abs/1v1" rel="alternate"/><summary>An abstract.</summary></entry></feed>';
require("node:http").createServer((req, res) => {
  if (req.url === "/feed") res.end(feed);
  else { res.statusCode = 404; res.end(); }
}).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
`;

let server: ChildProcess | undefined;
after(() => server?.kill());

test(
  "a digest run fetches its feed, gives the agent the items and prints a digest that links only to them",
  { skip: process.env.SANDBOX_RUNTIME === "1" && "run-issue.sh cannot run inside the gate's sandbox" },
  async () => {
    server = spawn(process.execPath, ["-e", SERVER], { stdio: ["ignore", "pipe", "inherit"] });
    const port = await new Promise<string>((resolve) => server?.stdout?.once("data", (data) => resolve(String(data).trim())));

    const work = mkdtempSync(join(tmpdir(), "digest-run-"));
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
    const agent = (sources: string) =>
      writeFileSync(
        join(root, "factories/demo/agents/reader/agent.md"),
        `---\ndescription: Reads feeds.\ncontract: digest\nmodel: fake\ntools: Read\nbudget_usd: 1\ntime_limit_seconds: 60\nsources: ${sources}\n---\nWrite a digest.\n`,
      );
    mkdirSync(join(root, "factories/demo/agents/reader"), { recursive: true });
    agent(`http://127.0.0.1:${port}/feed`);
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

    const bin = join(work, "bin");
    mkdirSync(bin);
    const write = (name: string, text: string) => {
      writeFileSync(join(bin, name), text);
      chmodSync(join(bin, name), 0o755);
    };
    write("claude", FAKE_CLAUDE);
    write("gh", FAKE_GH(work, target));

    const run = (answer: string, extra: Record<string, string> = {}) => {
      writeFileSync(join(bin, "answer.md"), answer);
      return spawnSync("bash", [join(root, "scripts/run-issue.sh"), "reader", "https://github.com/o/r/issues/7"], {
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME, ANTHROPIC_API_KEY: "test", DATABASE_URL: "", FACTORY: "demo", ...extra },
        encoding: "utf8",
      });
    };
    const claudeRuns = () => (existsSync(join(bin, "claude.log")) ? readFileSync(join(bin, "claude.log"), "utf8").split("\n").filter(Boolean).length : 0);
    const lastRunDir = () => join(root, sh(root, "bash", "-c", "ls -d .runlog/runs/* | tail -1"));

    const replay = run("x", { REPLAY: join(work, "replay.json") });
    assert.equal(replay.status, 1);
    assert.match(replay.stderr, /a digest agent reads live feeds, so it has no replay/);

    const digest = "## This week\n\n- [Agents that test](https://arxiv.org/abs/1v1): relevant to the review agent.\n";
    const good = run(digest);
    assert.equal(good.status, 0, good.stderr);
    assert.equal(good.stdout, digest);
    const dir = lastRunDir();
    assert.match(readFileSync(join(dir, "prompt.md"), "utf8"), /- Agents that test\n {2}Link: https:\/\/arxiv.org\/abs\/1v1/);
    assert.match(readFileSync(join(dir, "settings.json"), "utf8"), /digest\.ts digest-hook/);
    const runJson = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    assert.deepEqual(runJson.sources, [{ url: `http://127.0.0.1:${port}/feed`, items: 1 }]);
    assert.deepEqual(runJson.tools, ["Read"]);
    // Only reads: the queue, not the script, posts the digest.
    const calls = readFileSync(join(work, "calls.log"), "utf8").split("\n").filter(Boolean);
    assert.ok(calls.every((c) => /^gh (repo clone|issue view|api --paginate repos\/o\/r\/issues\/7\/comments) /.test(c)), calls.join("\n"));

    const invented = run("- [A paper](https://arxiv.org/abs/9v9)\n");
    assert.equal(invented.status, 1);
    assert.match(invented.stderr, /https:\/\/arxiv.org\/abs\/9v9 is not the link of any item the platform fetched/);
    assert.equal(invented.stdout, "");

    const before = claudeRuns();
    agent(`http://127.0.0.1:${port}/gone`);
    const down = run(digest);
    assert.equal(down.status, 1);
    assert.match(down.stderr, /\/gone: status 404/);
    assert.match(down.stderr, /a digest source could not be fetched, so no agent starts/);
    assert.equal(claudeRuns(), before);
  },
);
