# 116: The implement agent sees how the verification command failed on the base

## Expected

#116 (PR #118, `c2640c3`) gives the implement agent the last 4000 characters of the base run's output, so a command that crashed on the base is visible at the start of the run. `run.json` records it as `verification.base_output`. The factory's run could do neither of the evidence steps. It had no API key for `pnpm bench`, and it ran on Linux, where the sandbox-gated bench subtest skips. The prediction was that both would pass on a Mac with srt, because the change only adds data to the prompt and to `run.json`.

## Happened

- **The sandbox-gated subtest ran and failed.** `node --import tsx --test platform/bench/bench.test.ts` on macOS ran "a verification command that passes on the base ends the run with a question, and claude is never called" (not skipped), and it failed: `base_output` was `'marker-on-stderr'`, not `'marker-on-stderr\n'`. This is the blocking finding PR #118's review raised. The PR merged before the rework ran. `BASE_OUTPUT=$(jq -r …)` passed the tail through a shell variable, and command substitution strips trailing newlines. The prompt assertion would also have failed: it expected a blank line before the closing fence.
- **The fix.** `run-issue.sh` now builds `VERIFICATION_JSON` in jq, straight from `BASE_RESULT`, so `base_output` is `output_tail` verbatim. The prompt still trims trailing newlines, so the fence closes on the next line. The test's prompt regex now expects that. The prompt text is the same before and after the fix.
- **`pnpm test` with srt** (`@anthropic-ai/sandbox-runtime` from `node_modules`, macOS, outside any sandbox): 252 tests, 252 passed, 0 failed, 0 skipped. The bench subtest reports `ok 1 - a verification command that passes on the base …`. PR #118's 8 skips were the sandbox tests: they skip off macOS (`NO_SANDBOX`, `gates.test.ts`, `scorers.test.ts`), and the factory runs on Linux. `pnpm typecheck` and `pnpm lint` pass.

## What the numbers said

`pnpm bench code fdfc97d` (`c2640c3^`, before #116), then `pnpm bench code 41de9e1` (`main`, with #116), `--max-usd 5`, on 2026-11-29, on macOS. Tokens are sums of the run log's benchmark rows for each `factory_sha`.

| | `fdfc97d` (before) | `41de9e1` (`main`) |
| --- | --- | --- |
| Stages run | 21 | 20 |
| Cost | $0.76 | $0.65 |
| Wall time | 354 s | 340 s |
| Tokens: input, output | 146, 42,741 | 132, 39,656 |
| Tokens: cache read, cache write | 835,697, 277,546 | 739,881, 250,156 |
| Implement stages done, checks passed | 3 of 3 | 2 of 3 (52 stopped before any agent) |

| Implement case | `fdfc97d`: command, base exit, head exit | `main`: command, base exit, head exit, prompt section |
| --- | --- | --- |
| 52-stage-labels-test | `… queue.test.ts 2>&1 \| grep -q "factory.yml" && …`: 1, 0, done | `… --test-name-pattern="factory.yml" … \| grep -q "^# pass [1-9]"`: 0, the base-pass question, no agent, $0 |
| 60-merge-gate-lint | `pnpm exec biome lint --error-on-warnings scripts/check-merge-gate.ts`: 1, 0, done | `pnpm exec biome lint --error-on-warnings && pnpm typecheck`: 1, 0, done; the section showed Biome's `noExplicitAny` warning (1943 characters) |
| 61-plan-matches-roadmap | `pnpm exec node --import tsx --test platform/plan/plan.test.ts`: 1, 0, done | `node --import tsx --test platform/docs/plan.test.ts`: 1, 0, done; the section showed `Could not find 'platform/docs/plan.test.ts'` |

**Verdict: no regression.** Every implement agent that started on `main` got the new section, with output that reports missing behaviour, and passed the gate. 52's stop is #89's base-pass question: the spec agent wrote a command that already passes. The base run decides that before the prompt exists, so #116 cannot cause it, and #89 and #107 saw the same stop. The other differences are run-to-run spread on stages #116 does not touch: 55's triage (`needs_human` before, `done` on `main`) and review finding counts. Cost and tokens are lower on `main` only because 52 stopped early. Neither run had a command that crashed on the base, so this benchmark shows the section does no harm. It does not show the section catching a crash. The bench test's `boom` case covers that.
