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
- The benchmark was **not run**. The unattended agent has no API key, and the maintainer decided that the benchmark is not part of this PR's acceptance. Because this change alters a gate (CLAUDE.md rule 6), `pnpm bench code <ref>` must be run after merge, on `main` before this change and on the merge, for cases 52, 60 and 61, which should all still end `done` with `tests` 1. The maintainer asked for a separate issue to automate that run; the agent could not file it, as `gh` was not authenticated.

## What the numbers said

No measured numbers. The added wall time is one extra run of the verification command per implement run, in the same sandbox as a gate check and bounded by the 180 s per-check timeout; the base install already happens, so nothing else is added. The after-merge benchmark should record each case's command with its base and head exit codes and the wall-time difference.
