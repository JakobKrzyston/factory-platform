# 89: The implement gate proves the spec's verification fails before the change and passes after

## Expected

A factory PR should arrive with proof a person can read in ten seconds: the spec's verification command, that it failed on the base commit, and that it passes on the change. The prediction was that this needs no new machinery beyond what #88 and TL-5 built: `parseVerification` finds the command, `runChecks` runs it in the gate's sandbox, and the stop hook gets a fourth check.

| Acceptance | Mechanism |
| --- | --- |
| The command fails on the base | `run-issue.sh` runs it once in the untouched clone, after the base install and before `claude` (`platform/gates/verify-base.ts run`) |
| A command that passes on the base starts no agent | the script prints the `QUESTION:` line and exits 3 |
| The agent cannot finish while it fails | `gate.json` carries `verification`; `gateChecks` adds it after the `package.json` checks; failures block like `test` and count toward `MAX_BLOCKS` |
| The PR shows it | `run.json` `verification`, and a `Verification` row the script writes in the footer |

## Happened

- Tests in `platform/gates/gates.test.ts`: the check list with the command set, null and undefined; `verdict` with a failing and a passing `verification`, and after `MAX_BLOCKS`; the stop hook spawned with `verification` set (blocked, then passing, with the check in `gates.jsonl`).
- The base step is tested in `platform/bench/bench.test.ts`, inside the replay harness: a spec with `None:` records `{none}`, a command that exits 0 on the base ends with exit 3 and the question and never starts the fake `claude`, and a command that fails on the base records `base_exit`. The hook test and the base-step test need srt, so they run on macOS only and skip inside the gate.
- **Review fixes.** A `/code-review` pass found that the base run inherited the script's secrets, could leave files in the clone that reached the PR, and counted a command that never finished (exit -1) as failing on the base. It also found that four 180 s checks did not fit the hook's 600 s timeout, and that a `grep` written into the git-ignored `node_modules/.bin` could pass the command. Fixed in `90de8d2`: the base run gets only `PATH` and `HOME`, the clone is reset and cleaned after it, -1 fails the run, the hook's timeout is 900 s, and the verification check runs without `node_modules/.bin` on `PATH` (`systemPath`). The base-pass question is recorded in `run.json`, a spec with no valid section records `{problems}`, and the footer escapes `|`.
- **The benchmark was run by hand after review**, as for #87: `pnpm bench code` at `main` (`7ad416c`), then at the review fixes (`90de8d2`), then at `4f2d8ad`, on 2026-11-28, on macOS. The `90de8d2` run found a defect the factory's commit has too: `pnpm` is installed under the home directory the gate's sandbox denies, so every command calling `pnpm` exited 1 on the base, which counted as proof, and again at every gate. Cases 52 and 60 ended `needs_human` with checks failed. `4f2d8ad` gives the verification check the `tests` scorer's `pnpm` stand-in (`pnpmFunction`, now in `checks.ts`).

## What the numbers said

Only the implement stages changed outcome. Every other stage matches `main` except 55's triage, which ended `needs_human` on both branch runs and `done` on `main`; #89 does not touch triage, so that is run-to-run spread, as #87's run saw too. Totals: `main` $0.83 and 387 s; `4f2d8ad` $0.67 and 337 s (lower because two cases stopped early).

| Case | `main` | `90de8d2` | `4f2d8ad` | The spec's command at `4f2d8ad` |
| --- | --- | --- | --- | --- |
| 52-stage-labels-test | done, tests 1 | needs_human, checks failed (`pnpm` cannot start) | needs_human before any agent | a `node --test` run that already passes on the base, so the run asked whether to rewrite the spec |
| 60-merge-gate-lint | done, tests 1 | needs_human, checks failed (`pnpm` cannot start) | **done, tests 1** | `pnpm exec biome lint --error-on-warnings && pnpm typecheck`: base exit 1, head exit 0 |
| 61-plan-matches-roadmap | done, tests 1 | done, tests 1 | needs_human, checks failed | `pnpm plan && …`: the `plan` script runs tsx's CLI, which cannot open its IPC socket in the sandbox |

What it says: the gate now holds the agent to the command, and the `pnpm` stand-in makes the common `pnpm <script>` and `pnpm exec` commands run. Two problems remain, and both come from the spec agent's command rather than from this change's code:

- **A command that passes on the base** (52) is the question working as the spec intended: no agent starts, at no cost.
- **A command that cannot run in the sandbox** (61: tsx's CLI, which the gate's own tests already avoid) exits non-zero on the base, so it counts as proof, and then blocks the agent until `MAX_BLOCKS`. The base run cannot tell "the behaviour is missing" from "the command cannot run here". Telling the spec prompt what the sandbox allows (`pnpm <script>`, `pnpm exec`, `node --import tsx`, no tsx CLI, no network) is a prompt change for its own ticket, judged by its own benchmark.

The spec agent writes a different command on each run (61's passed at `90de8d2`), so one run per ref shows these failure modes but cannot give rates.
