# 107: Spec prompts say what the gate's sandbox lets a verification command run

## Expected

#89 runs the spec's verification command in the gate's sandbox twice: on the base, where it must fail, and at every gate, where it must pass. A command that cannot run in the sandbox fails on the base for the wrong reason, counts as proof, and then blocks the agent until `MAX_BLOCKS`. In #89's benchmark, case 61's spec wrote `pnpm plan && git diff --exit-code docs/PLAN.md && …`, and the `plan` script runs tsx's CLI, which cannot open its IPC socket there. The prediction: if the spec prompt says what the sandbox allows, the spec agent writes commands that can run there, with no code change.

## Happened

- One paragraph in the `## Verification` section of both `factories/code/agents/spec/agent.md` and `factories/docs/agents/spec/agent.md`: no network, no home directory and so no `git`; `pnpm <script>` runs the base `package.json`'s script (a script the change adds is not there); `pnpm exec <bin>` runs a dependency's binary, and a bare binary name is not found; any other `pnpm` subcommand, `pnpm run` included, exits 127; `node --import tsx <file>` works, tsx's CLI does not. `pnpm validate-factory factories/*/` passes.
- Each claim was checked before it went in, by running a command through `platform/gates/verify-base.ts run` (the base run's own path) on a copy of the checkout, with `$HOME` denied as `run-issue.sh` denies it. Exits: `node --import tsx -e …` 0; `pnpm exec tsc --version` 0; `pnpm typecheck` 0; `pnpm run typecheck` 127; bare `tsc` 127; `pnpm exec tsx --version` and `pnpm plan` 1 (tsx's CLI); `ls ~` 1; `curl https://example.com` 56.
- **One fact the issue did not list:** `git` exits 128 in the sandbox on macOS (`fatal: unable to access '~/.gitconfig': Operation not permitted`). Case 61's `git diff --exit-code docs/PLAN.md` would have failed the same way even with a working `pnpm plan`. So the paragraph also says `git` fails.

## What the numbers said

`pnpm bench code` at `main` (`dfa72b7`), then at this branch (`bf8a2cf`), on 2026-11-28, on macOS. Totals: `main` $0.75 and 365 s; branch $0.64 and 332 s (lower because 52 stopped before any agent).

| Case | `main`: command, base exit, head exit, outcome | branch: command, base exit, head exit, outcome |
| --- | --- | --- |
| 52-stage-labels-test | `pnpm test 2>&1 \| grep -q "factory.yml queues the same labels as STAGES" && pnpm test`: 1, 0, done, tests 1 | `pnpm exec tsc --noEmit -p . && node --import tsx --test --test-name-pattern="factory.yml" platform/queue/queue.test.ts 2>&1 \| grep -q "^# pass 1$"`: 0, needs_human before any agent (the question) |
| 60-merge-gate-lint | `pnpm exec biome lint --error-on-warnings scripts/check-merge-gate.ts`: 1, 0, done, tests 1 | `… scripts/check-merge-gate.ts && pnpm typecheck`: 1, 0, done, tests 1 |
| 61-plan-matches-roadmap | `node --import tsx --test platform/plan/plan.test.ts`: 1, 0, done, tests 1 | the same command: 1, 0, done, tests 1 |

Every base exit of 1 is the behaviour missing (a test name not yet in the output, a lint warning not yet fixed, a test file not yet written), not the sandbox. In both runs no implement stage ended with the verification check failing because of the sandbox, which is the acceptance.

What it says, and what it does not:

- On the branch, every command stays within the paragraph: `pnpm <script>`, `pnpm exec`, `node --import tsx`, and no `git` or tsx CLI.
- `main` did not reproduce #89's failure this time: its 61 spec wrote the same `node --import tsx` command as the branch's. So this pair of runs shows the prompt change does no harm, but not that it fixes anything. As #89's note says, the spec agent writes a different command each run, and one run per ref cannot give rates.
- 52 on the branch is the base-pass question, as at #89's `4f2d8ad`: the command checks a test that already passes on the base. That is the spec agent choosing a weak test, not the sandbox, and the question stops it at no cost. 55's triage `needs_human` on the branch is the run-to-run spread #87 and #89 saw; nothing here touches triage. If sandbox failures come back in later runs, the next ticket is having the base run tell them apart, which this ticket left out of scope.
