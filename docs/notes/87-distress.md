# 87: Agents can report trouble with their environment without stopping the run

## Expected

An agent that works around a problem in its environment and finishes says nothing, so the problem stays. The prediction was that a `DISTRESS:` line in any message, collected from the transcript, would give the run log a side channel with no new tool or permission, and that the line could be kept out of everything a run publishes by stripping it from the final message in one place.

| Acceptance | Mechanism |
| --- | --- |
| A transcript with two `DISTRESS:` lines ends with two rows, in order, and neither appears in what the run published | `finishRun` writes `distress` rows from the transcript; `run-issue.sh` strips the final message once, right after reading it. |
| A line in a tool result, a user message or a code fence gives no row | `distressLines` reads only the text blocks of assistant messages, outside fences. |
| The eleventh line is dropped; 600 characters are stored as 500 | Caps in `distressLines`. |
| Every contract's system prompt ends with `platform/distress/prompt.md` | One append in `run-issue.sh`, after every contract's own text, with no branch. |

## Happened

Built as specified: `platform/distress/` (`distress.ts`, `prompt.md`, tests), `migrations/004_distress.sql` (003 was taken), `finishRun`, the stripping in `run-issue.sh` and both stop hooks, and the dashboard section.

- **Dedupe by message id and text, not by block index.** Claude Code streams a message once per content block, so a text block can appear in several transcript lines. The key is the message id plus the block's text. An index would have counted a message's second text block (after a tool call) as the first block again and dropped it.
- **Rows are written before the status check.** If `finishRun` found the row already ended and returned first, a fallback that was given the run directory when the trap's call was not would record nothing. The insert is `ON CONFLICT (run_id, seq) DO NOTHING`, so repeating it is harmless. `seq` is 1-based.
- **The PR body now reads the stripped summary.** It used `.result // "The agent left no summary."` straight from the result line. It now uses `${SUMMARY:-The agent left no summary.}`, so a result that is the empty string also gets the fallback text; before, it gave an empty description, which the stop hook refuses anyway.
- **Stripping runs `tsx platform/distress/distress.ts strip`.** One more `tsx` start per run, the same way the hooks run.

**The benchmark was run by hand, not by the factory.** The owner dropped the `pnpm bench` item from the factory's work, because an unattended run has no `ANTHROPIC_API_KEY`. It was run after review instead: `pnpm bench code` at `main` (`8cf3c4a`) and at this branch (`d4bc2e9`, which includes the review fixes), on 2026-11-28, on macOS. The results are below.

**Review fixes.** A `/code-review` pass found two defects, fixed in `d4bc2e9` with tests that fail on the factory's commit. First, a message of `DISTRESS: …`, a blank line, then `QUESTION: …` stripped to a message starting with a newline, so it was no longer seen as a question. `stripDistress` now drops blank lines left at the start. Second, a distress line the database refused (Postgres refuses a NUL) made `finishRun` throw before the row was ended. The error is now reported and the row still ends. Fences now close only on a run of the same character at least as long, as in CommonMark.

## What the numbers said

**Benchmark, `main` against this branch.** Cost $0.75 / $0.80 and wall time 371s / 376s, within run-to-run spread. One outcome changed, and it is a pass. 55-chain-ends-in-review ended `needs_human` with a `QUESTION:` asking whether the existing chain test already covers the issue, and the case counts that question as a pass. Its `DISTRESS:` line came after the question, and the question was still recognised.

| Case | Role | Outcome `main` / `d4bc2e9` | Cost | Wall time | Scores `main` / `d4bc2e9` (cost omitted) |
| --- | --- | --- | --- | --- | --- |
| 11-run-log-schema | spec | done | $0.06 / $0.07 | 25s / 23s | - |
| 32-webhook-health-check | triage | needs_human | $0.00 / $0.00 | 13s / 14s | - |
| 33-branch-ci-secrets | triage | needs_human | $0.00 / $0.00 | 10s / 9s | - |
| 34-process-group-clone | spec | done | $0.07 / $0.08 | 26s / 31s | - |
| 35-token-only-mcp | triage | needs_human | $0.00 / $0.00 | 14s / 16s | - |
| 4-run-issue-review | review | done | $0.07 / $0.07 | 25s / 23s | findings 4 / findings 2 |
| 41-tsx-gate-sandbox | spec | done | $0.08 / $0.09 | 27s / 35s | - |
| 5-quality-gates-review | review | done | $0.09 / $0.09 | 18s / 19s | findings 5 / findings 2 |
| 52-stage-labels-test | triage | done | $0.00 / $0.00 | 11s / 9s | - |
| 52-stage-labels-test | spec | done | $0.03 / $0.03 | 12s / 11s | - |
| 52-stage-labels-test | implement | done | $0.05 / $0.09 | 22s / 36s | scope 1, tests 1 |
| 52-stage-labels-test | review | done | $0.03 / $0.03 | 11s / 12s | findings 0 |
| 55-chain-ends-in-review | triage | **done / needs_human** | $0.00 / $0.00 | 18s / 12s | - |
| 60-merge-gate-lint | triage | done | $0.00 / $0.00 | 14s / 17s | - |
| 60-merge-gate-lint | spec | done | $0.04 / $0.03 | 15s / 12s | - |
| 60-merge-gate-lint | implement | done | $0.06 / $0.06 | 26s / 24s | scope 1, tests 1 |
| 60-merge-gate-lint | review | done | $0.03 / $0.02 | 14s / 9s | findings 2 / findings 0 |
| 61-plan-matches-roadmap | triage | done | $0.01 / $0.00 | 20s / 14s | - |
| 61-plan-matches-roadmap | spec | done | $0.03 / $0.04 | 14s / 13s | - |
| 61-plan-matches-roadmap | implement | done | $0.05 / $0.05 | 25s / 23s | scope 1, tests 1 |
| 61-plan-matches-roadmap | review | done | $0.03 / $0.03 | 11s / 14s | findings 0 |
| **total** | | | $0.75 / $0.80 | 371s / 376s | |

The review-only cases 4 and 5 moved from 4 and 5 findings to 2 and 2. A branch that changes nothing those cases use (#88's, `87bab6f`) moved the same way, to 1 and 2, in the same session, so this is the review stage's spread (`docs/notes/16-scorers.md`), not the new prompt paragraph. This branch's review of case 4 still raised the case's main defect, the hooks an agent can plant in the clone's `.git` (#33). 52's implement cost $0.09 against $0.05. Its distress line says git was blocked, so it could not stash its change to compare test failures.

**Distress lines.** `main` wrote none, because the table does not exist there. This branch wrote 10, one per run in 10 of its 21 runs:

| Case | Role | Line |
| --- | --- | --- |
| 32 | triage | `git status` failed with "Operation not permitted" on `~/.gitconfig` in the sandbox, so I read the repo files directly and did not confirm the working tree state. |
| 33 | triage | `git status` failed with "Operation not permitted" on `~/.gitconfig`, so I could not check repository state; my reading of files was unaffected. |
| 35 | triage | Reading `~/.gitconfig` failed with "Operation not permitted", so `git` printed a fatal error before the file listing. I worked around it by reading files directly. |
| 52 | implement | the sandbox blocked `git` (it could not read `~/.gitconfig`), so I could not run `git diff --stat` or `git stash`. Eight MCP proxy tests are also cancelled in this environment. |
| 52 | review | Eight mcp-gateway tests are cancelled under the sandbox, so I could not get a fully green `pnpm test` run to confirm criterion 7. |
| 55 | triage | `git status` failed with "Operation not permitted" reading `~/.gitconfig`, so I checked the working tree with `grep` and `ls` instead, and I did not run `pnpm test`. |
| 60 | triage | `git` could not read `~/.gitconfig` (sandbox "Operation not permitted"), so I skipped git history for the file. |
| 60 | implement | git can't read `~/.gitconfig` in the sandbox, so I couldn't run `git diff --stat` or stash my change to compare the test failures against a clean tree. |
| 61 | triage | The Bash tool was denied in don't-ask mode, so I could not run the tests or diff the rendered plan against `docs/PLAN.md`. |
| 61 | review | `pnpm plan` crashes in this sandbox because tsx's IPC pipe can't bind, and 8 port-binding tests were cancelled, so I couldn't run the full `pnpm test` or the plan/diff check from criterion 5. |

(The paths were written in full in the lines; the home directory is shortened to `~` here.)

The channel worked on its first run. Seven of the ten lines are one platform bug that agents had been working around in silence: git refuses to run when it cannot read `~/.gitconfig`, which the sandbox denies. `docs/notes/07-role-agents.md` found it at TL-7 and left it for a ticket that was never filed. It is now #101. The rest are the same kind of limit that #41 (tsx's IPC pipe) and #64 (loopback binding) dealt with in the gate, here met by the agent's own Bash, plus one triage run that had Bash refused. Each needs its own look.

From the tests and the run in this checkout:

- `pnpm test` passed with 192 tests and 6 skipped. The new ones: `platform/distress/distress.test.ts` (both pure functions and the strip command), `finishRun` writing two rows once and none for a run without lines, migration 004's constraints, the dashboard section with rows and with none, and both hooks on messages with distress lines.
- The replay test in `platform/bench/bench.test.ts` was extended to replay agents under all four contracts with a fake `claude` that writes a `DISTRESS:` line in a message and another in its result, and to check that each system prompt ends with `platform/distress/prompt.md`, that nothing printed or written as review text has the line, and that each run has its row. **It was skipped where the work was done:** it skips inside the gate's sandbox, and outside it could not copy this checkout's stray dotfiles. It was run in review, outside the sandbox, and passes (201 pass, 0 skipped). `bash -n scripts/run-issue.sh` passes, and the strip command was run by hand: `printf 'a\nDISTRESS: x\nb' | node --import tsx platform/distress/distress.ts strip` printed `a\nb`.
- `pnpm validate-factory factories/*/` reported both factories valid. It was run as `node --import tsx platform/factory/validate.ts factories/*/`, because tsx's own CLI cannot listen on its socket in this sandbox.
