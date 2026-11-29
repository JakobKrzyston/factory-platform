# Architecture

This document is written ahead of the code. Each section names the decision, the reason, and the stage that will test it. When a stage changes a decision, update the section in the same pull request and say why in the stage note.

## The shape

```
            label added                    PR opened                     merged
GitHub issue ──────────▶ platform/queue ──▶ factories/<name> agents ──▶ GitHub PR ──▶ human merges
                              │                   │       ▲                  │
                              │                   ▼       │ gates            │
                              │             platform/gates (hooks)           │
                              │                   │                          │
                              └───────────────────┴──▶ platform/runlog ◀─────┘
                                                            │
                                                            ▼
                                                  benchmark + scorers ──▶ meta-factory ──▶ PR to factories/
```

Three layers:

- **Platform** (`platform/`): the queue, the run log, the gate runner, the replay harness and the dashboard. Written once, shared by every factory, tested on its own.
- **Factories** (`factories/<name>/`): definitions only. Agents, triggers, scorers and skills as files. No code that could run without the platform.
- **Evidence** (`benchmark/`, `standards/`, `docs/notes/`): what the factory is measured against, the rules it has learned, and the record of each stage.

## Decisions

### The queue is GitHub issue labels (TL-6)

A factory needs a place where work waits and where its state lives. GitHub labels give both for free, are visible in the issue timeline, and need no service to run. The states are `factory:ready`, `factory:in-progress`, `factory:in-review`, `factory:needs-human` and `factory:done`. An issue carries exactly one, and the factory App makes every change. `needs-human` is a state, not a failure: an unattended agent that hits a question stops there with a comment.

`.github/workflows/factory.yml` fires when `factory:ready` is added, claims the issue, runs `scripts/run-issue.sh` on an Actions runner and moves the issue to `in-review` or `needs-human`. Merging the PR closes the issue, which moves it to `done`. The agent asks a question by ending its run with `QUESTION:`. TL-5's stop hook lets that stop through without running the checks: a question opens no PR, so there is nothing for the gate to protect. The human answers in a comment and re-adds `factory:ready`. The next prompt includes comments only from people who could have added the label, and from the App itself. Exclusion is GitHub's job concurrency, grouped by issue: one run at a time, others wait. A waiting run claims the issue only if it is still `factory:ready`. A run that dies still ends at `needs-human`, through an `always()` step. The platform side is `platform/queue/`. TL-7 replaced the single run with a chain of four, one per label from `factory:ready` to `factory:in-review` (below and `platform/queue/README.md`). Since then the `done` job accepts any factory state but needs the factory's own PR to have merged, and a closed issue moves only to `done`.

A read-only `pnpm queue status <owner/repo>` lists the three places the factory stops for a person: `needs-human`, `in-review` and runs stuck in `in-progress`. It calls a run stuck after 60 minutes, above the 45-minute cap in `factory.yml`.

The workflow's secrets live in a `factory` environment that deploys from `main` only. The factory pushes its branches to this repository, so CI on its PRs runs code an agent wrote. That code can reach the network, but the environment rule means it cannot read the Anthropic key or the App key, and no workflow on `push` or `pull_request` names a repository secret (#33).

Tested by: TL-6 (`docs/notes/06-label-queue.md`). Revisit if two factories need to share work or ordering matters, when a table in the run log database can take over.

### An unattended run is one confined headless Claude Code call (TL-4)

`scripts/run-issue.sh` clones the target repository into a temporary directory and runs `claude -p` there, with `--setting-sources ""` so none of the owner's settings, CLAUDE.md, skills or plugins load. (TL-4 used `--bare`, which also skips every hook, so TL-5 replaced it; see below.) Permissions are settled before the run, because nobody can answer a prompt: `dontAsk` mode denies anything not pre-approved, `Read`, `Edit` and `Write` are allowed inside the clone only, and Bash runs in Claude Code's OS sandbox with no network, no writes outside the clone and no reads of the home directory, except the pnpm and Node installs under it, which `scripts/agent-settings.sh` names in `sandbox.filesystem.allowRead` (#75). The agent is started with only `PATH` and `HOME` in its environment; Claude Code reads the API key through `apiKeyHelper` from a temporary file the agent is denied. The agent gets no git or GitHub access: the script commits, pushes and opens a draft PR, and refuses to when the run ended in an error or changed `.github/`. A pushed branch still runs the target repository's CI. That is safe only while that CI cannot read secrets: the sample repository has none, and this repository keeps the factory's secrets in an environment that deploys from `main` only (#33, TL-6). Each run's settings, transcript, outcome and the agent's changes as `changes.patch` are written to `.runlog/runs/<run-id>/`, where the run ID is the UTC start second, the repository, the issue number and a random suffix that `mktemp -d` makes unique, so two runs of one issue that start in the same second keep their own directories, and a pull-request run's branch, `factory/issue-<n>-<stamp>-<suffix>`, ends with the same suffix (#110), and since TL-12 the run is also a row in the run log table. The clone is deleted when the script exits, so a run that opened no PR leaves its work only in that patch. The time limit runs `claude` in its own process group and kills the whole group when the limit passes, when `claude` exits, or when the script is interrupted, so a hung test or a watcher the agent or the stop hook started does not outlive the run (#34). A process that leaves the group with `setsid` escapes it. On Linux the sandbox's own commands do, but bubblewrap, which stays in the group, kills them when it dies.

Tested by: TL-4 (`docs/notes/04-run-issue.md`). TL-6 runs the same script on GitHub Actions runners. It keeps the home-directory rule there, since the runner's home holds the workflow's checkout. It adds `sandbox.failIfUnavailable`, so a runner without bubblewrap fails the run instead of running Bash unsandboxed. It also moves the clone's git metadata outside the clone, since the script's git commands now run with the App's write token. The agent cannot commit or plant a hook or config there. The prompt goes in on stdin, because Linux caps a single argument at 128 KiB.

### Gates are Claude Code hooks (TL-5)

A stop hook runs typecheck, lint and tests and refuses to let the agent end its turn while any fail. Hooks run outside the model, so they cannot be talked out of. The hook output names the failing check so the agent can act on it.

How it is built (`platform/gates/`):

- **The hook is a `Stop` hook in the run's `--settings` file.** `--bare` skips hooks from settings and from `--plugin-dir` plugins alike (both probed), so the run no longer uses it. `--setting-sources ""` still keeps the owner's settings and CLAUDE.md out, and `autoMemoryEnabled: false` stops auto-memory writing under the owner's home, which is the one other thing `--bare` was preventing. The hook runs from this repository's root, not the clone, so tsx never loads the clone's `tsconfig.json`. The agent can neither read nor edit the hook, its log, or this repository.
- **Checks come from the target repository's `package.json` as it was before the agent started.** `run-issue.sh` copies it into the run directory, out of the agent's reach, and whichever of `typecheck`, `lint` and `test` it defines run, in that order. Reading `HEAD` instead would not have been enough: the agent's sandbox left `.git` writable, so it could commit its own `package.json`. TL-6 has since moved the clone's git metadata out of the agent's reach, but the copy stays: it is simpler to trust. A repository without `package.json` passes and the PR says "none defined". One that cannot be parsed crashes the hook, which fails closed. A script that calls `npm run <other>` still reads the working copy, so the guarantee covers only the three named scripts.
- **The checks run in their own OS sandbox.** Hooks run outside Claude Code's Bash sandbox. Without one, the hook would run code the agent wrote, such as its tests, with the owner's full access, and the output would go straight back to the agent. Each check runs under `srt` (`@anthropic-ai/sandbox-runtime`, Anthropic's sandbox runtime built for Claude Code's Bash sandbox) with no network, writes only in the clone, and no reads of the paths the agent's own sandbox denies: the home directory and the API key's directory. `run-issue.sh` passes both explicitly in `gate.json`. The hook inherits the agent's `env -i` environment, which has no `TMPDIR`, so deriving the key's location from `os.tmpdir()` pointed at `/tmp` and left the key readable (found in review; now covered by a test that starts the hook the same way). `srt` is started with the hook's own `node`, and the clone's `node_modules/.bin` goes on `PATH` only inside the sandbox. Through its pnpm shim, `srt` looked `node` up on that `PATH`, so a `node` planted in the clone ran before the sandbox existed (also found in review and now tested). The clone, the Node installation and srt's own package stay readable. On Linux, srt runs its seccomp helper from that package inside the sandbox, and on a runner the package is under the denied home directory. The checks get a private `TMPDIR`, removed after each attempt: srt's default, `/tmp/claude`, exists only where Claude Code has created it, and the agent's own sandbox writes there. `srt` uses Seatbelt on macOS and bubblewrap on Linux. GitHub's Ubuntu runners do not allow bubblewrap's user namespaces by default, so the sandbox tests run on macOS only, and they skip inside the gate because `srt` cannot start inside `srt`. TL-6's factory workflow lifts that restriction on its own runner, with the `sysctl` that srt's documentation gives, and installs bubblewrap, socat and ripgrep. From Ubuntu 26.04, which `ubuntu-latest` now is, an AppArmor profile, `bwrap-userns-restrict`, also strips the nested namespace srt's seccomp helper needs, so the workflow unloads it (#41). CI's `gate` job does the same, runs the real hook on this repository, and checks that a check reaches neither the network, Docker's socket, the home directory nor a key file.
- **Checks may use this machine's ports, but not reach other machines (#64).** Tests that start a server on `127.0.0.1`, such as `platform/mcp-gateway`'s, must bind and connect to it, so the sandbox sets srt's `network.allowLocalBinding`. On Linux srt ignores it: bubblewrap already gives the checks a network namespace with a loopback of their own. macOS has no private loopback, and there the option opens more than the tests need. A check can connect to any TCP or UDP port on the machine, so every local service is reachable, such as a dev server or a database that trusts local callers. A probe reached a server on the host's `127.0.0.1` and one on its LAN address. srt's profile also lets a check listen on every interface, so while it runs a machine on the LAN could connect in (not probed). Other machines stay out of reach, both directly (`EPERM` to an IP literal and to the router) and through srt's proxy (403), and so do Unix sockets, the home directory and the key. The other options were worse. srt has no loopback-only setting. Skipping or rewriting the gateway tests would not help `pnpm bench`, which runs the tests as they were at each case's `base_sha`. The factory's own runs are on Linux runners. On macOS the gate runs only for local runs and benchmarks, so do not leave a service that trusts local callers running during one.
- **Exit code 2 blocks the stop.** stderr becomes the agent's next message: the failing check's name, the checks that passed, and the last 60 lines of each failure's output.
- **Five blocks, then the hook lets go.** An unfixable failure, such as a test already broken on the base branch, would otherwise spend the whole $5 budget. After five refused attempts the agent may stop, and the run opens no PR.
- **The script trusts the gate's log, not the agent.** Each attempt to finish appends a line to `gates.jsonl` in the run directory. `run-issue.sh` opens a PR only when the last line passed. A hook that crashed or timed out (900 s; 180 s per check) leaves no passing line, so it fails closed. `run.json` records `checks_passed`, `checks`, `gate_attempts` and `gate_failures`.
- **The spec's verification command is a fourth check, and is proved on the base first (#89).** For the `pull-request` contract, `run-issue.sh` finds the newest trusted spec comment (the lookup the review contract shares) and parses it with `parseVerification` (`platform/gates/verify-base.ts parse`). After the base's dependencies are installed and before the agent starts, a command runs once in the untouched clone with `runChecks`, as a check named `verification`, under the same sandbox and `deny_read` as the gate and with only `PATH` and `HOME` in its environment, as the stop hook has: the script's own holds the runner's secrets. Afterwards the clone is reset and cleaned (except `node_modules`), so nothing the command wrote reaches the agent or the PR. If it exits non-zero, the run goes on and records `base_exit`. If it never finished (the timeout, or the sandbox failing to start) it proved nothing, and the run fails. If it exits 0 it cannot tell the change from no change, so no agent starts: the script prints the question, records it in `run.json`, and exits 3, and the issue goes to `factory:needs-human`. A spec with `None: <why>`, or with no valid section (written before #88), runs as before. The command goes into `gate.json` as `verification`, and the stop hook runs it after the `package.json` checks (`gateChecks`), blocks and reports its output as it does a failing `test`, and logs it in the attempt's `checks`, so `passed` covers it. `run.json` records `verification` (`{command, base_exit, head_exit}`, `{none}`, `{problems}` for no valid section, or null for no spec comment) and the script writes a `Verification` row in the PR footer from it, so the row is a fact about the run, not a claim of the agent. Unlike the `package.json` checks, the command runs without the checkout's `node_modules/.bin` on `PATH` (`systemPath`), because that directory is git-ignored: a `grep` the agent wrote there would pass the command without showing in the diff. `pnpm` itself is under the home directory the sandbox denies, so the command gets the `tests` scorer's stand-in (`pnpmFunction` in `checks.ts`): `pnpm <script>` runs the base's script and `pnpm exec <bin>` a binary from `node_modules/.bin`; any other `pnpm` subcommand exits 127. The stop hook's timeout is 900 s, so four checks of up to 180 s each fit. It costs one more run of the command per implement run. Known limit: anything the command runs through `pnpm`, or from `node_modules`, runs code the agent can rewrite there without it showing in the diff.
- **Lint is Biome** (`biome lint`, recommended rules), one pinned binary. `biome.json` only makes it honour `.gitignore`, so local run logs are not linted. Errors fail the check and warnings are only shown.

The gate stops an agent from handing in work that fails. It does not stop an agent that sets out to fool it: editing a test until it passes shows up in the diff, but a fake `node_modules/.bin/node` (now sandboxed, but still able to fake a pass) is git-ignored and would not. Catching that is review's job (TL-7, which sees the diff but not git-ignored files) or a later gate. Known gaps, left for later stages:
- TL-6 installs the clone's dependencies before the agent starts, but only from a pnpm lockfile, so repositories using another package manager still fail any check that needs a dependency.
- `tsx`'s CLI cannot run in the checks' sandbox: it opens a Unix socket for IPC, and the sandbox denies Unix sockets. `node --import tsx` loads the same compiler without the socket, so this repository's `test` script uses it (#41). Allowing the socket was rejected: on Linux `srt` can allow all Unix sockets or none, and all would include Docker's, which is root on GitHub's runners. A target repository whose checks call `tsx` directly still fails the gate.
- Files the checks write into the clone end up in the PR.
- A `node` reached through a version-manager shim under the home directory cannot run in the sandbox.

Tested by: TL-5 (`docs/notes/05-quality-gates.md`). CI runs the same `typecheck`, `lint` and `test` scripts on this repository, so a PR cannot pass locally and fail on merge.

### One agent per role, one file per agent (TL-7)

`factories/code/agents/<role>/agent.md` holds one role's model, tools, budget, time limit and system prompt: `key: value` lines between `---` fences, then the prompt. Model choice is a one-line change, so the benchmark can compare models per role. `platform/agents/agent.ts` parses it and refuses a missing or unknown setting, and any tool other than `Bash`, `Edit`, `Read` and `Write`. Those are the four `run-issue.sh` confines (`Write` since #67: `Edit` cannot create a file, and `dontAsk` refuses many sandboxed shell commands that write one), so a definition cannot hand an agent an unconfined tool such as `WebFetch`.

The four roles are triage (Haiku), spec, implement and review (Sonnet). The queue chains them by label (since TL-17, the factory's `triggers/`): each is a separate workflow run on a fresh runner, and its success adds the label that starts the next. They hand work on through GitHub, not through a shared disk. The triage note and the spec are issue comments from the factory App, the implementation is a draft PR, and the review is a comment on that PR.

`run-issue.sh <agent>` keeps one confinement for every role and adds what differs, which is the platform's contract rather than the definition's (since TL-18 the definition names which contract, below):

- **Inputs.** Triage, spec and implement get the issue and its trusted comments, the spec included.
- **The gate.** Only implement hands in changes, so only implement gets the stop hook, which since TL-8 also checks the PR description. `run-issue.sh` appends the pr-description skill and the PR template to implement's prompt, because that check enforces them; a definition cannot drop them.
- **The reviewer's isolation.** It gets a fresh clone, detached at the head commit of the issue's newest open factory PR from this repository. It is also denied the clone's git metadata, which holds the commit message, and with it the issue's title, as well as earlier attempts on other branches. Its prompt holds only the latest App-or-maintainer comment headed `<!-- factory:spec -->` and `git diff base...head`: no issue, no other comments, no PR description, and no transcript, which lives on another runner. It checks out the PR's head only after installing the base branch's dependencies, because pnpm runs a `.pnpmfile.cjs` from an agent-written branch even with `--ignore-scripts`, outside any sandbox. Its review is posted as a comment, never a review, so the factory still cannot approve (TL-10). The run log counts its `## Findings` bullets as `review_findings`. A `QUESTION:` from it is posted as its review, since nobody could answer it.

Not yet: MCP servers. Every run still uses `--setting-sources ""` and `--strict-mcp-config`, so no role loads Claude Code's own skills or servers; `run-issue.sh` appends skills to the prompt instead (TL-18). TL-17 moved the chain itself into the factory's triggers. A blocking finding does not send the PR back to implement; a human reads it.

Tested by: TL-7 (`docs/notes/07-role-agents.md`), then the benchmark in TL-15.

### A pull request states its risk and evidence, or a person sees it first (TL-8)

The repository's one pull request template, `.github/pull_request_template.md`, is also the factory's: What was built, How to try it, Risk (one-way or two-way door, blast radius) and Evidence. Its hints are HTML comments, so an unfilled section reads as empty. The guidance is a shared skill, `factories/code/skills/pr-description/SKILL.md`, with one part for the implementer and one for the reviewer. `run-issue.sh` puts the skill and the template in the implement role's system prompt, and the agent's final message becomes the description. TL-7's review agent does not run the reviewer part: it sees only the spec and the diff, never the description, so that the author's account of the change cannot steer the review. A person still checks the description's claims against the diff.

The gate is the stop hook. Claude Code gives it the agent's final message, and `platform/gates/pr-description.ts` checks that message: a Risk section naming the door and the blast radius, and an Evidence section that is not empty. While either fails, the hook refuses the stop, the same way it refuses a failing check, and tells the agent to write the whole description again. Putting the check here matters because a refused stop changes the final message. After fixing a lint failure, an agent tends to end with "Fixed the lint error", and only that message becomes `.result`. A check that ran after the agent finished would send a good PR to a person; the hook makes the agent rewrite its description first. Each line of `gates.jsonl` records `description_problems`, and these refusals count toward the same `MAX_BLOCKS` as failing checks. `passed` still means the checks alone.

The fallback is for a run whose hook gave up refusing. `run-issue.sh` reads the last gate line's `description_problems` with `jq`, after the push, so deciding the label cannot lose the work. If the list is not empty, the draft PR still opens, since filling in a section costs less than a rerun. The script exits 4, and the workflow labels the issue `needs-human` instead of `factory:review`, with a comment listing what is missing, so the review agent never runs on a PR a person must fix first. The person fills the description in, then adds `factory:review` or merges. The `done` job accepts any factory state, `needs-human` included, and moves the issue to `done` when the factory's PR merged, so merging that PR after fixing its description still reaches `done` and records rework.

Tested by: TL-8 (`docs/notes/08-self-explaining-prs.md`).

### Review comments become numbered rules the reviewer must cite (TL-9)

`standards/rules.md` holds the standing rules as `## R-n: Title` headings, each with the `Source:` it came from. `pnpm standards collect` (`platform/standards/standards.ts`) reads the pull requests merged in the last week and appends every human reviewer's comment to `standards/draft.md`: inline comments, review summaries and conversation comments, without the PR's author or bots. It skips a comment whose link is already in `rules.md`, `rejected.md` or the draft, and never rewrites the draft, so a decision or an edit is never lost. A human promotes each entry to a rule or rejects it. The script does not write rules itself. Most review comments are about one PR, not a habit, and a rule the reviewer applies to every diff should be one a person chose.

The review agent cites rules through guidance and a gate, both wired into `scripts/run-issue.sh review`:

- **Guidance.** The reviewer works in a clone of the target repository, which has no `standards/`. So its system prompt is `agent.md` followed by `agents/review/skills/cite-standards/SKILL.md` and `rules.md`. Every list item under `## Findings` starts with `[R-n]` or `[no rule]`.
- **Gate.** A Stop hook (`standards.ts review-hook`) checks the agent's last message, which is the review, and refuses the stop with the errors while the findings break that format, as the implement role's hook does with failing checks. The review hook runs no code from the clone, so it needs no sandbox. After 5 refusals it lets go. The script then runs `check-review` on the final review itself, and posts nothing if it fails. `review_findings` comes from that same check.

A finding is any list item, nested or not, in the one `## Findings` section. The section ends at the next heading or horizontal rule, and code fences are skipped, so trailing prose or a quoted heading changes nothing. IDs are never reused, so old citations stay unambiguous. `[no rule]` findings are where the next rules come from.

Tested by: TL-9 (`docs/notes/09-review-standing-rules.md`).

### Humans merge: two rulesets and a factory App (TL-10)

The factory acts on GitHub as its own GitHub App, never as the owner and never through Actions' `GITHUB_TOKEN`. An owner token would make the owner the PR author, and GitHub does not let authors approve their own PRs, so the one human here could never approve factory work. `GITHUB_TOKEN` is ruled out twice: PRs it opens do not trigger workflows, so the required check would never run, and letting it open PRs also lets it approve them. The App gets read-write Contents, Pull requests and Issues, and nothing else: without Workflows it cannot edit `.github/workflows`, and without Checks or Commit statuses it cannot post a green check of its own.

Two rulesets on `main`, kept as JSON in `.github/rulesets/` and applied with `pnpm merge-gate`:

- **main: human merges** restricts updates, deletion and force pushes, and requires one approving review that is dismissed by later pushes and must come after the last push. Only the admin role bypasses it, and only through a pull request. The update restriction is what stops the App merging even after a human approves; the review rule is what stops anyone merging factory work unreviewed. The owner's bypass is how the owner merges their own PRs, since nobody else can review them.
- **main: green checks** requires the `checks` job from `.github/workflows/ci.yml`, pinned to the GitHub Actions app so nothing else can report it. Nobody bypasses it.

Two rulesets, because bypass is per ruleset: one ruleset would let the owner skip checks along with review. `pnpm check-merge-gate` proves the gate from the App's side by opening a PR, trying to approve and merge it, and expecting both to be refused.

Tested by: TL-10. Revisit when a second factory gets its own App: an App with write access can approve a PR it did not open, so two factory Apps could approve each other's PRs. Until then every factory shares one App.

### The run log is a table, not a log file (TL-11)

One row per run, written at start and end. SQLite in `.runlog/` locally, Neon Postgres in the cloud, same schema: the SQL files under `platform/runlog/migrations/` run unchanged on both. Columns: `factory`, `role`, `issue`, `model`, `input_tokens`, `output_tokens`, `cost_usd`, `wall_seconds`, `checks_passed`, `review_findings`, `rework` (set when a human changed the PR between hand-off and merge), `benchmark` (true for replay runs, so they stay out of production metrics).

TL-11 added the columns a run needs to be reconstructed from its row and its PR: `id`, `status`, `started_at` and `ended_at`; `factory_sha` (which definition ran); `repo`, `pr` and `head_sha` (exactly what it produced, and what `rework` compares against); and `cache_read_tokens` and `cache_write_tokens`, without which input tokens understate an agent run and cost cannot be checked. Each column is described in `platform/runlog/README.md`.

The writer is `platform/runlog/runlog.ts`, called by the script and the workflow rather than by Claude Code hooks (TL-12). Hooks run in the agent's environment, which `run-issue.sh` empties to `PATH` and `HOME` so nothing secret can reach a public PR; a hook that wrote rows would need `DATABASE_URL` there. The script also already holds what a row needs: the transcript, the gate log and the PR. It inserts the row first, before anything that can fail, and ends it from an `EXIT` trap, so every exit writes an outcome. The workflow's last step ends any row still running as `failed`, with whatever the run's directory holds, for a script that was killed or cancelled, and its `done` job sets `rework` by comparing each merged PR's head with the commit the run handed off. A workflow run's row id is `github-<run id>-<attempt>`, so rows and Actions runs join directly. Tokens and cost are Claude Code's own report, summed over every model the run called.

The log holds waiting time as well as run time (#86). Agent runs are minutes; most of an issue's elapsed time is spent between them, waiting for a person to answer a question or merge a PR. `transitions` has one row per stretch an issue carried a `factory:*` label, with its start, end and seconds. The `done` job writes them from the issue's label events (`pnpm queue dwell`) when the issue closes. They come from GitHub's event history rather than being written at each move, so a backfill covers every issue already finished, and a missed write is repaired by running the command again.

Tested by: TL-11, TL-12 (`docs/notes/12-run-log-rows.md`). The dashboard (TL-13) only reads these tables.

### The dashboard is a static page rendered from the run log (TL-13)

`pnpm dashboard` reads the `runs` table and writes one self-contained HTML file: inline SVG charts and a table, with no scripts, no chart library and no server. A hosted app would need its own deploy, its own read access to Neon, and Vercel authentication. That is more moving parts than four weekly charts need, and none of it would change what the numbers say. A file can be opened locally, attached to a stage note, or published by any static host later.

The page groups ended production runs by factory and by the UTC week they started, and computes every metric in TypeScript rather than SQL. Week arithmetic differs between SQLite and Postgres, and the run log's rule is one query that runs on both. The same rows give byte-identical pages from either database. What each metric counts is defined in `platform/dashboard/README.md`.

Tested by: TL-13 (`docs/notes/13-cost-rework-dashboard.md`). Revisit when someone other than the owner needs to see it without running a command: then a scheduled workflow renders it from Neon and publishes it behind authentication.

### Benchmark from the repository's own history (TL-14)

The benchmark is past issues from this repository, most with a merged PR, and a written expected outcome for each. It grows as the project does. A factory change is judged by replaying the benchmark on the old and new definition, scored by the files under `scorers/`.

Each case is `benchmark/<issue>-<slug>/case.md`. Its settings are `key: value` lines between `---` fences, like `agent.md`:

- `issue` and `pr`: the issue, and the reference PR.
- `base_sha`: the commit the replay starts from.
- `role`: the role the case mainly tests.
- `stages`: the roles to replay.
- `files`: the files the change may touch.
- `checks`: one shell line that proves the outcome.

The body is a verbatim snapshot of the issue, followed by the expected outcome in plain words. Triage, spec and review produce comments, not code. So their cases carry no checks, and the expected outcome is what a scorer judges the comment against. A review-only case reviews the reference PR's diff, with the issue as its spec. The rules for each field, and why each case was chosen, are in `benchmark/README.md`.

Tested by: TL-14 to TL-16, then every meta-PR (TL-23).

### A replay runs a factory version in its own clone and publishes nothing (TL-15)

`pnpm bench <factory> <git-ref>` (`platform/bench/`) clones this repository into a temporary directory, detaches it at the ref, installs that version's dependencies, and runs that version's own `scripts/run-issue.sh` with `FACTORY=<factory>`. An old ref and a new ref each run their own script, definitions and gates, which is what lets TL-17 bench the layout before and after its move. A ref whose `run-issue.sh` has no replay mode is refused: it would fetch the live issue and publish a PR. The clone's `.runlog` is a link to this checkout's, so run directories and SQLite rows outlive the clone. That is why `.gitignore` says `.runlog` without a trailing slash: a link is not a directory, and an untracked one would mark the clone dirty and change `factory_sha`.

The replay is a mode of `run-issue.sh`, not a second script, so a replay runs the production code path up to the point where it would publish. With `REPLAY` set to a JSON file the harness writes, the script clones the local repository at the case's `base_sha` instead of GitHub's default branch, takes the issue from the case's snapshot and the comments from the file, and stops before every GitHub write: implement prints the path of its `changes.patch` instead of pushing and opening a PR, and review prints the path of its `review.md` instead of commenting. Triage and spec never wrote to GitHub; the workflow posts their output. The harness chains a case's `stages` as the queue would, through local files instead of GitHub: the triage note and the spec become comments for the next stage, and the implement run's patch, committed onto the base, is the PR the reviewer reviews. A stage that does not end `done` ends its case. A review with no implement stage before it reviews the case's merged PR instead: `base_sha` to the PR's head, the second parent of its merge commit, found in the local repository. With no spec stage before it, the issue is its spec. That lets a case score the reviewer against known defects in a diff that really merged, which a freshly implemented diff does not have.

The row is written by the script, as for every run, with `benchmark` true (`runlog.ts start ... benchmark`). The dashboard already reads only `benchmark = false`. No migration: the column has existed since TL-11.

Spending: each run is still capped by its role's `budget_usd`. `--max-usd` (default 10) stops starting runs once the runs so far cost that much, so a benchmark overshoots it by at most one run's budget. `--case` runs one case.

Cases replay against this repository only, since the clone source is the local repository. A run is sequential and takes as long as its agents; parallel replays would need one clone per case, which the design allows.

Tested by: TL-15 (`docs/notes/15-replay-harness.md`).

### A scorer is a file that names a measure; scores are rows beside the run (TL-16)

Each scorer is `factories/<name>/scorers/<scorer>/scorer.md`: one setting, `measure`, between `---` fences, and the text that says what the number means. The measure is code in `platform/scorers/scorers.ts`. A factory is data (rule 5), so the file names a measure rather than holding one, as `agent.md` names a model. The code factory has four, one per question TL-16 asks: `tests` (did the case's `checks` pass on the patch implement handed off, 1 or 0), `scope` (the share of the patch's files among the case's `files`), `findings` (how many findings a review raised) and `cost` (`cost_usd`). Every scorer is run on every result, and a measure that does not apply returns nothing: `scope` has no patch to read on a triage run. What each one grades is in `factories/code/scorers/README.md`.

- **Scores are a table, not columns.** `scores` holds `run_id`, `scorer`, `score` and `reason`, keyed by run and scorer (`platform/runlog/migrations/002_scores.sql`). A new scorer is then a file, not a migration, and the meta-factory, which may change only `factories/`, could add one without touching the schema.
- **The checkout's scorers grade every ref.** `pnpm bench` reads scorers from the checkout it runs in, as it reads the cases, not from the ref under test. A ref from before TL-16 has no scorers, and a comparison graded by each side's own scorers would compare two rulers. It also keeps a proposed factory from grading itself with scorers it changed. The cost is that a score does not record which scorers gave it.
- **`tests` reruns the case's checks in the gate's sandbox.** It clones the base into the system's temporary directory, installs the base's dependencies before applying the patch, and runs the `checks` line under srt with the home directory denied and only `PATH` and `HOME` in the environment. That is the gate's own confinement (`platform/gates/checks.ts`), because the patch is agent-written code. The checks call `pnpm`, which lives under the denied home directory, so inside the sandbox `pnpm` is a shell function that runs the base's `package.json` scripts and `node_modules/.bin`. A patch cannot pass by rewriting what `pnpm test` runs.
- **No judge model yet.** The four measures are deterministic. Whether a triage note, spec or review says what the case's expected outcome says needs a model reading both, which is a scorer of its own with its own cost and noise. Until then `findings` counts a review's findings without knowing whether they are the right ones.

The dashboard shows the scores in a section after the production charts: per factory, a row per factory version benchmarked with each scorer's mean, and every score with its reason underneath (`platform/dashboard/README.md`).

Tested by: TL-16 (`docs/notes/16-scorers.md`), then TL-24, which merges a meta-PR only if no scorer regressed.

### Factories are directories (TL-17)

Following Warp's layout: a resource's name is its path, exactly one agent per factory is the foreman, skills at the factory root apply to every agent and skills under an agent apply to that agent only. Creating a factory is copying a directory; splitting one is moving agent folders. A validator (TL-20) runs in CI. Every file and field is in `factories/README.md`.

`factories/<name>/factory.yaml` names the repositories the factory serves and its foreman. Each `triggers/<trigger>/trigger.yaml` names a label, the agent it starts and the label its success moves to, with the label's colour and description; `comment.md` beside it is the success comment. `platform/factory/factory.ts` reads them. The queue (`platform/queue/`) keeps only the states every factory shares (`in-progress`, `in-review`, `needs-human`, `done`). So TL-7's `STAGES`, the label list the workflow copied from it, and the workflow's per-role `case` that worded each comment are now data under `factories/`. The platform's wording for a question, a failure and an incomplete description is `report` in `queue.ts`, tested.

- **The foreman, while the queue dispatches.** No agent dispatches another yet: the queue does, by label. So the foreman is the agent of the entry trigger, the one trigger no other trigger's `next` leads to: triage, which decides whether an issue goes on at all. The reader checks that `foreman` names that agent, so the field cannot drift from the chain. When an agent dispatches the others, the field already says which.
- **Every chain ends with a human.** TL-7 had this from the type of `STAGES`. Now the reader checks it: each `next` is another trigger's label or `factory:in-review`, and following `next` never loops.
- **The workflow routes before it runs.** A GitHub Actions `if` cannot read a file, so the `run` job can no longer list its labels. A `route` job, with no environment and no concurrency group, fires on any `factory:*` label, runs `queue route`, and the `run` job runs only when it found a trigger. Filtering inside the `run` job was rejected: the App's own `in-progress` and `needs-human` labels would then queue in the issue's concurrency group, where GitHub keeps only the newest waiting run, and each would create a deployment of the `factory` environment. The cost is a short runner job, about half a minute of install, for each of those labels (TL-7 had avoided it by copying the list).
- **The repository picks the factory.** `queue route` takes the factory whose `repositories` lists the issue's repository and has a trigger on the label, and refuses two. Nothing in the workflow names `code`. The workflow passes the routed factory to `run-issue.sh` as `FACTORY`, which defaults to `code` when unset. Since two factories serve this repository (TL-19), `platform/factory/definitions.test.ts` also checks that each trigger label starts only its own factory: the validator reads one factory at a time, and `queue route` refuses a shared label only when it is added.
- **Fewer fields than first sketched.** No `name`, because the folder is the name and the run log records it. No `defaults` (model, harness), because every `agent.md` must set its model and there is one harness; a field nothing reads would only drift. `trigger.yaml` gained `color` and `description`, because `queue setup` creates the trigger labels and their GitHub descriptions should not change.
- **A subset of YAML, read without a dependency.** `key: value` lines, quoted values and `[a, b]` lists are all the files need, the same shape `agent.md` already uses, and a 20-line reader keeps each error message naming the file. A YAML 1.2 parser reads them the same, so TL-20 can use one.

Not yet: triggers other than a label (a schedule, a PR opened) are an `on` value nothing accepts yet.

Tested by: `platform/factory/factory.test.ts` and `platform/queue/queue.test.ts`; the benchmark comparison of the refs before and after (`docs/notes/17-factory-directory.md`) once TL-15's replay harness exists. TL-19 made a second factory, `factories/docs/`, by copying; nothing outside `factories/` had to change for it to run (`docs/notes/19-second-factory.md`).

### An agent names its contract; the platform never names an agent (TL-18)

`run-issue.sh` used to branch on the code factory's four role names for what each agent is given, which gate it runs under and where its answer goes. Each `agent.md` now names one of four contracts instead, and the script branches on that: `note` (triage), `spec`, `pull-request` (implement) and `review`. The table is in `factories/README.md`. An agent with any name, in any factory, runs under the contract it names, so creating a factory is copying a folder and nothing in `platform/` or `scripts/` changes.

- **Four contracts, not separate fields for input, gate and output.** Each contract couples the three on purpose. A `pull-request` agent always runs under the checks and the description gate, and a `review` agent always gets only the spec and the diff and is always citation-gated. Separate fields would let a definition, which the meta-factory may edit, open a PR with no gate, or review with the author's context. A combination nobody has run is a new contract, added to `platform/agents/agent.ts` and `run-issue.sh` together.
- **The contract lives in `agent.md`, not `trigger.yaml`.** It says what the agent is given and what its answer is, which belongs to the agent; the trigger says only when it starts and where success leads.
- **Skills by layout.** Each `agents/<agent>/skills/*/SKILL.md` is appended to that agent's prompt, without front matter, so a copied review agent brings its cite-standards skill along. The factory's `skills/pr-description/` is appended by the `pull-request` contract, because that contract's gate enforces it. A factory-root skill is not appended to every agent, though Warp's layout says so: the code factory's one root skill has a reviewer part that the review agent must not see (TL-7), and appending it to triage and spec would only add tokens.
- **No behaviour change for the code factory.** Each agent was replayed through `main`'s script and this one with a fake `claude`. The arguments, system prompts, `settings.json` and prompts matched byte for byte, and `run.json` gained only `contract` (`docs/notes/18-shared-platform.md`).
- **Platform tests use their own factories.** The queue's wording, the replay and the agent parser are tested on fixtures, so deleting `factories/code/` leaves every platform test passing. `platform/factory/definitions.test.ts` checks whichever factories exist: each reads, each `agent.md` parses, a factory with a `pull-request` agent has the skill that contract appends, and each holds only Markdown and YAML, so no queue, log or gate code can land in one.

Not yet: the replay harness (`platform/bench/`) still chains a case's stages by the code factory's agent names, and the benchmark's cases name those agents. A second factory with a benchmark of its own needs the harness to chain by contract, which is a follow-up of its own. Until then a copied factory keeps the code factory's agent names, as the docs factory does (TL-19).

Tested by: TL-18 (`docs/notes/18-shared-platform.md`).

### A spec names the command that proves the change (#88)

A pull request's Evidence section is checked only for not being empty, and the review agent judges by reading whether the tests would fail without the change. Neither is proof. The benchmark's cases already carry one: `checks`, a shell line that exits non-zero at `base_sha` and zero on the reference. Production runs had none, so the spec now carries it.

- **A required `## Verification` section.** One shell command on one line in a fenced `sh` block, which must fail on the repository as it is and pass once the change is right; or the single line `None: <why>` when no command can tell (prose only). Both factories' spec prompts ask for it, because the hook is chosen by the `spec` contract, not by the factory. Since #107 they also say what the gate's sandbox lets the command run (no network, no home directory and so no `git`, `pnpm <script>` and `pnpm exec` only, `node --import tsx` but not tsx's CLI), because a command that cannot run there fails on the base, counts as proof, and then blocks the agent at every gate.
- **A Stop hook and a post-run check, both only parsing.** `platform/gates/spec-hook.ts` refuses the stop with the problems until `parseVerification` (`platform/gates/verification.ts`) finds none, gives up after `MAX_BLOCKS`, and lets `QUESTION:` through. After the run, `run-issue.sh` parses the final spec again, as it runs `check-review`: a spec still in error is printed to stderr, nothing is published, and the run exits 1, so the issue goes to `factory:needs-human`. The parser reuses `sections()` from `pr-description.ts`, so a heading in a code fence is text. Neither runs code from the clone, so neither needs a sandbox.
- **The implement gate runs the command (#89).** It must fail on the base and pass on the change; see the gates section.

Tested by: `platform/gates/verification.test.ts` and the fake-`claude` test in `platform/bench/bench.test.ts` (`docs/notes/88-spec-verification.md`).

### Agents report trouble with their environment in a `DISTRESS:` line (#87)

An agent had one way to tell a person anything: end the run with `QUESTION:`, which discards its work. A problem it worked around, such as a tool refused or a command missing, went unreported, though those are the most useful platform bugs found so far. Now any message may hold a line starting `DISTRESS:` and one sentence, and the agent carries on. `run-issue.sh` collects the lines into the run log, where the meta-factory (TL-22) can read them beside the metrics.

- **A prefix in the transcript, not a tool.** Runs use `--strict-mcp-config`, and a tool or MCP server would need a permission and a server. A line in text needs neither.
- **The paragraph is platform text.** `platform/distress/prompt.md` is appended to every contract's system prompt, last, by `run-issue.sh`. A definition, which the meta-factory may edit, cannot remove it, so no factory change can silence the channel.
- **Only the agent's own words count.** `distressLines` reads the text blocks of assistant messages outside code fences, never tool results or user content, so an issue body or a file cannot forge an entry. At most 10 lines of 500 characters per run, so a looping agent cannot flood the table.
- **Collected where the tokens already are.** `finishRun` reads the transcript for tokens and cost, and writes the `distress` rows in the same call, before it checks the row's status. A run killed before its trap is finished by the workflow's fallback step, which still records them, and writing twice adds nothing.
- **Never published.** `run-issue.sh` strips the lines from the final message once, before it is read as a `QUESTION:`, a spec, a triage note, a review or a PR description, and every stop hook checks the stripped message: the pull-request gate, the review's citation gate and the spec's verification gate (#88). A distress line therefore can neither satisfy nor fail any of them, and does not reach GitHub.
- **Read on the dashboard.** The newest 50 production lines, and the benchmark runs' lines in a collapsed table.

Not yet: acting on the lines (filing issues, feeding the meta-factory) is TL-22's. The idea is from Will Larson's team's `distress` tool (https://lethain.com/passing-100-prs-in-a-week/).

Tested by: `docs/notes/87-distress.md`.

### The meta-factory edits only definitions (TL-22)

The meta-agent reads the run log, picks the worst metric and opens a PR against `factories/`. Branch rules and the validator stop it touching `platform/`. The benchmark gate (TL-23) must pass before a human sees the PR.

Tested by: TL-22, TL-23.

### Throughline keeps the roadmap (TL-1 to TL-3)

`docs/roadmap.ts` is the source of truth. It renders `docs/PLAN.md`, seeds the Throughline `factory` project, and creates the tickets. PRs say `Implements TL-n`; Throughline reconciles them on merge.

Agents reach Throughline through its MCP server (TL-3), registered in `.mcp.json`: `get_requirement` reads the requirement being implemented and `propose_link` proposes the PR's link to it. The server lives in Throughline (`/api/mcp`), not in `platform/`, because it is a way into Throughline's graph and must go through Throughline's own proposal code; a copy here would have to write to its database directly. It authenticates with a bearer token plus the Vercel protection bypass, and has no tool that approves anything: an agent's link is a pending proposal labelled "Proposed by an agent" until the owner approves it. The bypass secret is the weak point. Throughline has no sign-in of its own, so the secret opens the whole instance, and an agent holding it could approve proposals on the review page. For now only interactive sessions the owner watches get it; they already hold the owner's GitHub login, which can merge, so it gives them nothing new. An unattended agent gets a way in that carries only the MCP token: the MCP gateway (`platform/mcp-gateway/`, #35), a separate Vercel project with protection off and one function. It forwards POSTs to Throughline's `/api/mcp` and adds the bypass secret server-side, so its caller holds nothing that opens the review page. It has no other route to expose, so it fails closed. It cannot run on the runner, where the agent has a shell. The `throughline` skill in `.claude/skills/` tells an agent when to call each tool.

Tested by: TL-3, and the gateway by #35 (`docs/notes/03-mcp-gateway.md`): a headless `claude -p` holding only the gateway's address and the MCP token called both tools. Unattended runs (TL-4) load no `.mcp.json`; passing the gateway config with `--mcp-config` gives them the tools. Which runs get it belongs to their agent definition; TL-7's definitions do not have an MCP setting yet.

## Non-goals

- Not a general agent framework. It runs Claude Code and, later, whatever harness a factory file names.
- Not a tracker. Linear or GitHub issues hold tickets; Throughline holds the roadmap; this repository holds the factory.
- No user accounts. One owner, protected by GitHub permissions and Vercel authentication on the dashboard.
