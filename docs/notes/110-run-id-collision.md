# 110: Run IDs and branches stay unique when two runs of one issue start in the same second

## Expected

`scripts/run-issue.sh` named each run `<UTC second>-<owner>-<repo>-<issue>` and created its directory with `mkdir -p`. Two runs of one issue that start in the same second got the same directory, and the second overwrote the first one's `run.json`, transcript and `changes.patch` without an error. The replay test in `platform/bench/bench.test.ts` replays four agents against issue 7 one after another, so whenever two of them started in the same second it counted 3 directories instead of 4. The prediction: if the directory's name carries a suffix that is unique by construction, the test stops flaking, and a test that forces every run into the same second shows it without relying on timing.

## Happened

- `run-issue.sh` now creates the run directory with `mktemp -d .runlog/runs/<stamp>-<owner>-<repo>-<issue>-XXXXXX`, and the run ID is the directory's name. `mktemp` creates the directory atomically and picks another name if one exists, so two runs cannot share one, even when they start at the same moment. The ID still starts with the stamp, so the IDs still sort by time, and the repository and issue number are still in it. The directory is now created before the run log row instead of after the clone is set up, so a run that fails early, such as on an invalid definition, leaves an empty directory. `runlog finish` already handled a directory with no files in it.
- Nothing parses the old format. `runlog finish` gets the directory's path, the bench harness and its tests list `.runlog/runs/` and read files by name, and the Actions workflow passes `.runlog/runs/*/`. The run log stores its own row ID (`RUN_LOG_ID`), not the run ID.
- The replay test puts a `date` in its `PATH` that prints `20261128T000000Z` for the stamp's format and runs the real `date` for anything else, so all four replays start "in the same second". Against `main`'s `run-issue.sh` it now fails every time with `1 !== 4`; with this change it passes.
- The branch a pull-request run pushes had the same flaw: `factory/issue-<n>-<stamp>`, unique only to the second, so a second pull-request run of one issue in the same second would have failed to push. It is now `factory/issue-<n>-<stamp>-<suffix>`, with the run directory's suffix. Everything that reads these branches (`platform/queue/queue.ts`, `platform/queue/status.ts`, the review contract in `run-issue.sh`) matches the `factory/issue-<n>-` prefix and picks the newest PR by its creation time, not by the branch name, so none of them changes. The replay test checks that the build run's `run.json` records a branch ending in its run directory's suffix; against the script with only the directory fix, that check fails.

## What the numbers said

- `node --import tsx --test platform/bench/bench.test.ts`, 20 back-to-back runs on macOS, 2026-11-28: 20 passed, 6 of 6 tests each.
- Eight `mktemp -d` calls with one template, started at once: eight directories.
