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
- The fake-`claude` test in `platform/bench/bench.test.ts` was extended to run a spec agent in a test factory and in the docs factory under `REPLAY`: it checks that `settings.json` names `spec-hook.ts`, that a spec without the section exits 1 with nothing on stdout, and that a valid spec and a `None:` spec print the marker and exit 0. That test is skipped when run inside the gate's sandbox (as it was before), and could not be run in the implementing agent's sandbox either, so it has not been seen to pass. It needs a run outside the sandbox.
- No `pnpm bench` run. The maintainer removed that requirement on #87, so the note makes no claim about a spec stage's verification line being right.

## What the numbers said

The parser and the hook behave as specified on every shape in the tests. The command is only parsed, never run: whether a spec's line really fails on the base and passes on the reference is not checked by anything yet. Running it is the next ticket.
