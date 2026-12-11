# 22: the meta-agent proposes factory changes from the run log

## Expected

An agent that reads the dashboard's data, picks the worst metric, and opens a PR against the responsible factory's files with a one-paragraph hypothesis. Acceptance:

- The meta-agent cannot touch `platform/` or application code; the validator and branch rules enforce it.
- Each proposal PR states the metric it targets and the expected direction.

## What was built

A fourth factory, `factories/meta/`, shaped like the maintenance factory (#94): a weekly schedule trigger and one agent, `improve`. It runs under a new platform contract, `meta`, because no existing contract fits. `pull-request` would let the agent change anything, and `issues` cannot change files. The contract, in `scripts/run-issue.sh`, `platform/meta/` and the stop hook:

1. **Picks the metric in platform code** (`platform/meta/meta.ts`). It reads the run log read-only, as the dashboard does. The candidates are the checks pass rate, review pass rate and rework rate of every factory but the meta factory, over the last 28 days. A metric needs at least 5 outcomes, and the one with the largest share of outcomes that went wrong wins. The agent never holds `DATABASE_URL`: it gets the result as a brief in its prompt, with the other metrics and the target factory's distress lines (#87).
2. **Scopes the change** to the target factory's `agents/`, `skills/` and `README.md`, minus its review agents when the metric is the review pass rate.
3. **Opens a draft PR** titled `Raise`/`Lower` `the <factory> factory's <metric>`. Its footer has `Targets`, `Expected direction` and `Scope` rows, written by the platform from the brief. The agent's description must have a one-paragraph `## Hypothesis`.

How the acceptance criteria are met:

| Criterion | Enforced by |
| --- | --- |
| Cannot touch `platform/` or application code | The agent's `Edit` and `Write` permissions cover only the scope's paths. The Stop hook refuses to let it finish while a changed path is out of scope. `run-issue.sh` checks the staged diff after the run and opens no PR if a path is still out of scope. **Branch rule:** on a `factory/issue-<n>-meta-...` branch, the gate's classify step fails the `benchmark` status, which `main` requires, unless every changed file is under `factories/`. **Validator:** a factory may hold only Markdown and YAML, so the agent cannot add code even within its scope. |
| States the metric and the expected direction | The PR title and the footer's `Targets` and `Expected direction` rows, written by the platform, plus the Hypothesis the Stop hook requires. |

Decisions worth defending:

- **Only the three rates are candidates.** Each is a share of outcomes, so "worst" needs no exchange rate between dollars, minutes and percentages. Cost and time are tradeoffs, not failures, and the benchmark gate already blocks a cost rise of more than a quarter.
- **The routing and the ruler are out of scope.** The first draft allowed the whole factory folder minus `scorers/`. Review found it still let the agent move the review pass rate without better work: rewire `triggers/` to skip the review stage, or to point it at a new, softer review agent. It could also edit `factory.yaml` to stop serving the repository, so no runs and no bad outcomes. So the scope is what agents do (`agents/`, `skills/`, `README.md`), never which run or how they are graded. Editing the review agent itself is out when the target is the review pass rate, since a review that says less is not a better factory.
- **The branch keeps the queue's `factory/issue-<n>-` prefix**, so merging still moves the tracking issue to `done` and records rework. `-meta-` after it is what the branch rule matches.

## What happened

All new behaviour is tested without network or credentials:

- `platform/meta/meta.test.ts`: the measures match the dashboard's definitions; the pick obeys the window, the minimum sample, the exclusion of its own factory and the tie order; the scope's denied folders; the brief's title, target line and prompt; the Hypothesis check.
- `platform/meta/run.test.ts`: `run-issue.sh` end to end, with a fake `claude` that edits the clone and then runs the real Stop hook from its `settings.json`, a fake `gh`, and a seeded SQLite run log.
  - An empty log prints `No metric to improve: ...`, and no agent starts.
  - A change to `platform/x.ts` is refused by the hook (exit 2, naming the file) and again after the run, and nothing is pushed.
  - A change to the review agent while the target is the review pass rate is refused, and so is a change to a trigger.
  - A change to the implement agent opens a draft PR titled `Raise the code factory's review pass rate`, with the footer rows, on `factory/issue-7-meta-...`. The pushed diff is that one file.
- `platform/bench/gate.test.ts`: the branch rule through the CLI the workflow runs. A meta agent's branch that changes `platform/x.ts` exits 1; the same branch changing only `factories/` passes; a code factory branch changing `platform/` passes.
- `pnpm test`: 307 tests pass. `pnpm typecheck`, `pnpm lint` and `pnpm validate-factory factories/*/` pass.

## What the numbers said

What the pick would choose from the production run log on 2026-11-29, by the same computation as `measure`, run as SQL over the last 28 days:

| Factory | Checks failed | Reviews with findings | PRs a person changed |
| --- | --- | --- | --- |
| code | 7 of 27 (26%) | 15 of 19 (79%) | 6 of 19 (32%) |
| docs | 0 of 1 | 1 of 1 | 0 of 1 |

The docs factory has fewer than 5 outcomes on every metric. So the first brief targets the code factory's **review pass rate, 21% over 19 reviews**, direction up, with `factories/code/agents/review/` out of scope beside the routing and the scorers.

## The first run

The schedule opened issue #161, `Weekly factory improvement (2026-11-30)`. It took two attempts:

| Attempt | Factory run | Status | Cost | Wall time |
| --- | --- | --- | --- | --- |
| 1 | 46498352991 | needs_human | $0.056359 | 22 s |
| 2 | 46534353219 | done | $0.051233 | 32 s |

- Cost and wall time of the improve run: as above, from `runlog.runs` in Neon.
- The PR, its hypothesis, and whether a person reading the factory agrees with the cause it names: the second attempt opened draft PR #170, `Raise the code factory's review pass rate`, which the owner marked ready on 2026-12-01. It adds one paragraph to `factories/code/agents/implement/agent.md`, asking the implementer to check its own diff against what the review agent checks before it hands in. The footer has `Targets` (17% over 23 reviews), `Expected direction` (up) and `Scope`. Whether a person agrees with the cause:
- The gate's comparison: the benchmark gate's comment on #170 says blocked. `cost`, `outcome`, `scope` and `tests` regressed, mostly because case `60-merge-gate-lint` was scored before the change but not after. `decision` is ok at 0.84 → 0.8.

The cross-family review of #170 failed: its run log row has status `failed` after 1 s.

Judge the first four proposals before trusting the loop: if fewer than half have a hypothesis a person agrees with, the prompt needs work.
