# 177: A triage question no longer blocks a PR that cannot reach triage

## Expected

#170 changed only `factories/code/agents/implement/agent.md`, and the benchmark gate blocked it on `cost`, `outcome`, `scope` and `tests`. Triage of case 60 ended `done` before and `needs_human` after, so its spec, implement and review never ran, and the gate counts every lost run as a regression.

| Acceptance | Where |
| --- | --- |
| How often triage of each implementation case asks a question, from recorded runs | [What the numbers said](#what-the-numbers-said) |
| The rule changes to match | `unreachedRoles` in `platform/bench/gate.ts`, and `reuse` in `platform/bench/bench.ts` |
| Replaying #170's results through the gate passes, in a test | `gate.test.ts`. The same results, with every stage run again, are blocked on the four scorers the gate named |
| A seeded change that makes triage stop is still blocked | `gate.test.ts`: the same results from a change to the triage agent |

I expected to set a rerun rule from the measured rate.

## Happened

**The recorded runs cannot set a rate.** There are 44, but the triage prompt changed on 2026-11-29 (#141), and 6 of the 44 use today's. That leaves 1 question in 6. A rerun rule would also loosen the gate for a change that makes triage stop some of the time, since it passes whenever the second try does.

**So the rule does not depend on the rate.** A run reads its own folder under `agents/` and, from the rest of the factory, only `skills/` (`scripts/run-issue.sh`). When a PR changes only agents' folders, the stages before the first one it changes are identical on both sides. The gate runs them once, at the merge-base, and the head starts from their results. A PR that changes triage, `skills/`, `factory.yaml` or anything else runs every stage on both sides, so nothing is loosened for a change that could have caused the stop.

**It also makes the comparison fairer.** Implement now gets the same spec on both sides. Reusing triage and spec also skips the triage-only and spec-only cases on the head's side.

**The replay has one part that is not recorded.** #170's after side has no implement or review for case 60, because triage stopped it. The test uses the before side's for those two. Triage's question itself is not in the run's logs, so why it asked is unknown.

## What the numbers said

**Triage, per implementation case.** Sources: the local run log's benchmark rows for the `code` factory (2026-11-12, 11-28 and 11-29), and the four benchmark runs on GitHub that reached these cases (#127 twice, #133, #170; two sides each). Runs in other checkouts that only the notes report are left out, so that none is counted twice.

| Case | Runs | Questions | On today's prompt |
| --- | --- | --- | --- |
| 52 | 14 | 0 | 0 of 2 |
| 60 | 14 | 1 | 1 of 2 |
| 61 | 16 | 0 | 0 of 2 |
| All | 44 | 1 (2.3%, 95% interval 0.1% to 12%) | 1 of 6 (17%, 0.4% to 64%) |

38 runs on the three earlier triage prompts had no question. Nine of those used #127's and #133's reworded one.

**What that rate costs.** The gate blocks when triage passes a case on before and stops it after. Over the three cases that is 6.5% of harmless PRs at 2.3%, and 36% at 17%. For a PR that does not reach triage it is now 0.

## Left open

- **A harmless change to triage itself** can still be blocked at the rate above. A rerun, or a measured rate on today's prompt, would address it. About 20 triage runs per case would cost about 20 cents, but they need a key.
- **Implement stops too.** 7 of 43 recorded implement runs on these cases ended in a question (5 of them on case 52), several because the spec's verification command already passed on the base. A PR that changes implement can be blocked by one, because the gate cannot tell that stop from one the PR caused. This change does not cover it.
- **If triage asks before**, the case has no implement run on either side, so the comparison has one case fewer. The Runs column shows it.
