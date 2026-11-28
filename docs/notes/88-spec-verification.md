# 88: A spec names the command that proves the change

## Expected

A factory PR's Evidence section is checked only for not being empty, and the review agent judges by reading. The benchmark's cases already carry a proof, `checks`, a shell line that exits non-zero at the base and zero on the reference. The prediction was that the spec could carry the same line, as a required `## Verification` section, and that a Stop hook on the `spec` contract could refuse a spec without a valid one using nothing but a parser. The hook is chosen by contract, so it also gates the docs factory's spec agent, whose prompt had to ask for the section too, or every docs spec would be refused until `MAX_BLOCKS` and the run would exit 1.

| Acceptance | Mechanism |
| --- | --- |
| A valid section passes; each malformed shape is refused with a sentence | `parseVerification` in `platform/gates/verification.ts`, reusing the now-exported `sections()` of `pr-description.ts` |
| `QUESTION:` is not blocked | `spec-hook.ts` exits 0 before parsing |
| The docs spec agent asks for the section, and `None: prose only` passes | `factories/docs/agents/spec/agent.md` gained it after `## Checks` |
| Replay behaves like a live run | `run-issue.sh` picks the hook by `$CONTRACT` alone, not by `REPLAY` or factory |

## Happened

- `platform/gates/verification.test.ts` has 18 tests: the three shell tags, `None:`, CRLF, a heading inside a code fence, a block inside a fence nested in another section, and each problem (no section, empty section, empty block, two blocks, two lines, block plus `None:`, other or missing tag, `None:` with no text, prose with neither). The hook is started as a child process and blocked on a missing section (exit 2, one line appended to `gates.jsonl`), let through on a valid code spec, on a docs spec ending `## Verification` / `None: prose only`, and on `QUESTION:`, and let go after `MAX_BLOCKS` earlier failures.
- `pnpm test`: 195 pass, 0 fail, 6 skipped. `pnpm typecheck`, `pnpm lint` and `node --import tsx platform/factory/validate.ts factories/code/ factories/docs/` (`pnpm validate-factory factories/*/`) pass.
- The fake-`claude` test in `platform/bench/bench.test.ts` was extended to run a spec agent in a test factory and in the docs factory under `REPLAY`: it checks that `settings.json` names `spec-hook.ts`, that a spec without the section exits 1 with nothing on stdout, and that a valid spec and a `None:` spec print the marker and exit 0. That test is skipped inside the gate's sandbox, and as the factory wrote it, it could never pass: `run-issue.sh` starts `claude` under `env -i`, so the `FAKE_SPEC` variable never reached the fake. CI caught it. In review, the fake was changed to read its spec from a file beside it, and the test now passes outside the sandbox (201 pass, 0 skipped).
- The owner dropped the `pnpm bench` item from the factory's work, because an unattended agent has no API key. It was run by hand after review instead: `pnpm bench code` at `main` (`8cf3c4a`) and at this branch (`87bab6f`), on 2026-11-28.

## What the numbers said

The parser and the hook behave as specified on every shape in the tests. The command is only parsed, never run.

**Benchmark, `main` against this branch.** No outcome changed, and cost ($0.75 / $0.72) and wall time (371s / 344s) are within run-to-run spread. Every spec stage produced a valid section on its first attempt: each run's `gates.jsonl` has one line, so the hook never had to refuse.

| Case | Role | Outcome `main` / `87bab6f` | Cost | Wall time | Scores `main` / `87bab6f` (cost omitted) |
| --- | --- | --- | --- | --- | --- |
| 11-run-log-schema | spec | done | $0.06 / $0.07 | 25s / 24s | - |
| 32-webhook-health-check | triage | needs_human | $0.00 / $0.00 | 13s / 13s | - |
| 33-branch-ci-secrets | triage | needs_human | $0.00 / $0.00 | 10s / 16s | - |
| 34-process-group-clone | spec | done | $0.07 / $0.07 | 26s / 24s | - |
| 35-token-only-mcp | triage | needs_human | $0.00 / $0.00 | 14s / 19s | - |
| 4-run-issue-review | review | done | $0.07 / $0.06 | 25s / 14s | findings 4 / findings 1 |
| 41-tsx-gate-sandbox | spec | done | $0.08 / $0.05 | 27s / 21s | - |
| 5-quality-gates-review | review | done | $0.09 / $0.09 | 18s / 20s | findings 5 / findings 2 |
| 52-stage-labels-test | triage | done | $0.00 / $0.00 | 11s / 11s | - |
| 52-stage-labels-test | spec | done | $0.03 / $0.03 | 12s / 13s | - |
| 52-stage-labels-test | implement | done | $0.05 / $0.06 | 22s / 22s | scope 1, tests 1 |
| 52-stage-labels-test | review | done | $0.03 / $0.02 | 11s / 8s | findings 0 / findings 1 |
| 55-chain-ends-in-review | triage | done | $0.00 / $0.00 | 18s / 10s | - |
| 60-merge-gate-lint | triage | done | $0.00 / $0.00 | 14s / 12s | - |
| 60-merge-gate-lint | spec | done | $0.04 / $0.04 | 15s / 15s | - |
| 60-merge-gate-lint | implement | done | $0.06 / $0.05 | 26s / 23s | scope 1, tests 1 |
| 60-merge-gate-lint | review | done | $0.03 / $0.03 | 14s / 8s | findings 2 / findings 0 |
| 61-plan-matches-roadmap | triage | done | $0.01 / $0.00 | 20s / 17s | - |
| 61-plan-matches-roadmap | spec | done | $0.03 / $0.03 | 14s / 15s | - |
| 61-plan-matches-roadmap | implement | done | $0.05 / $0.07 | 25s / 29s | scope 1, tests 1 / scope 0, tests 1 |
| 61-plan-matches-roadmap | review | done | $0.03 / $0.02 | 11s / 10s | findings 0 |
| **total** | | | $0.75 / $0.72 | 371s / 344s | |

The review-only cases 4 and 5 use nothing this branch changes, yet their finding counts moved from 4 and 5 to 1 and 2. That is the spread of the review stage on identical inputs (`docs/notes/16-scorers.md` saw 3 / 2 against 4 / 5), not an effect of this change. 61's implement scored `scope 0` because it put its test in the file its spec's verification command named, `platform/plan/render-plan.test.ts`, not the reference's `plan.test.ts`. A spec agent naming its own file was seen on `main` before (TL-16's note), so one run does not show this change causes it.

**Would each line prove the change?** Read by a person against the case's base and reference (`benchmark/<case>/case.md`):

| Case | Verification line | Fails on the base? | Passes on the reference? | Proves it? |
| --- | --- | --- | --- | --- |
| 11-run-log-schema | `pnpm test && pnpm typecheck` | no, the base's tests pass | yes | **no**: passes before any change |
| 34-process-group-clone | `pnpm exec tsx --test platform/runner/limit.test.ts` | yes, no such file | no, the reference changes only `run-issue.sh` and `ARCHITECTURE.md` | **no** |
| 41-tsx-gate-sandbox | `node -e '…/(^\|[;&\| ])tsx /…' && ! grep -rn "bin/tsx" platform && pnpm test` | yes, the base's `test` script calls `tsx` | probably | plausibly |
| 52-stage-labels-test | `node --import tsx --test --test-name-pattern="factory.yml" … \| grep -Eq "^# pass [1-9]" && ! git diff --quiet HEAD -- platform/queue/queue.test.ts` | yes | no: the reference is committed, so `git diff --quiet` succeeds | **no**: it depends on the working tree, and the spec called it weak |
| 60-merge-gate-lint | `pnpm exec biome lint --error-on-warnings && pnpm typecheck` | yes, two warnings | yes | **yes** |
| 61-plan-matches-roadmap | `node --import tsx --test platform/plan/render-plan.test.ts` | yes, no such file | no, the reference's test is `plan.test.ts` | **no**: right for the factory's own change, which follows the spec, not for the reference |

One of six clearly proves its change, and one more plausibly does. The gate checks the line's shape, not its meaning, and the spec agent writes shapes that pass easily. Two kinds of failure show up: a command that already passes (11), which #89's base step catches before implement starts; and a command tied to a file name or the working tree (34, 52, 61), which nothing catches yet, because the factory's own implementer will make the named file. The review agent, which sees the spec, is the only check on the second kind for now.
