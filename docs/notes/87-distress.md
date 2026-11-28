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

**The benchmark comparison was dropped.** The issue asked for `pnpm bench code <ref>` on `main` and on this branch, because every agent's prompt changes. The owner dropped that item in the issue comments: it calls the Anthropic API with `ANTHROPIC_API_KEY`, which an unattended run does not have, and it costs money. So this note records no benchmark tables, no scorer means and no distress lines from a benchmark run, and claims no result. The owner may run it after merge: `pnpm bench code <main-sha>` and `pnpm bench code <merge-sha>`, then compare the tables and read the `distress` rows the second run wrote.

## What the numbers said

They come from the tests and the run in this checkout, not from a benchmark:

- `pnpm test` passed with 192 tests and 6 skipped. The new ones: `platform/distress/distress.test.ts` (both pure functions and the strip command), `finishRun` writing two rows once and none for a run without lines, migration 004's constraints, the dashboard section with rows and with none, and both hooks on messages with distress lines.
- The replay test in `platform/bench/bench.test.ts` was extended to replay agents under all four contracts with a fake `claude` that writes a `DISTRESS:` line in a message and another in its result, and to check that each system prompt ends with `platform/distress/prompt.md`, that nothing printed or written as review text has the line, and that each run has its row. **It was skipped where the work was done:** it skips inside the gate's sandbox, and outside it could not copy this checkout's stray dotfiles. It has not been run. `bash -n scripts/run-issue.sh` passes, and the strip command was run by hand: `printf 'a\nDISTRESS: x\nb' | node --import tsx platform/distress/distress.ts strip` printed `a\nb`.
- `pnpm validate-factory factories/*/` reported both factories valid. It was run as `node --import tsx platform/factory/validate.ts factories/*/`, because tsx's own CLI cannot listen on its socket in this sandbox.
