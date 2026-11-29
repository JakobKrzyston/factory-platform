# 130: Judges grade each stage's answer against the case's expected outcome

## Expected

Seven of the twelve benchmark cases were graded on cost alone, and the two review cases on how many findings a review raised. So the TL-23 gate could not see an agent getting worse at its job while still finishing. #130 asks for an outcome score with a reason on every triage, spec and review result, gated in `RULES` with a tolerance from a measured spread, and a seeded worse prompt that the gate blocks.

| Acceptance | Mechanism |
| --- | --- |
| Each triage, spec and review result gets an outcome score with a reason, stored in `scores` | Two measures in `platform/scorers/scorers.ts`, named by `factories/{code,docs}/scorers/{decision,outcome}/scorer.md`. `decision` grades triage, `outcome` grades spec and review. Both read the issue, the case's `## Expected outcome` (now parsed into `Case.expected`) and the answer the stage handed off. `pnpm bench` stores each score and reason as any other. |
| `RULES` gates it, with a tolerance set from a measured run-to-run spread | `decision` and `outcome` in `platform/bench/gate.ts`, higher is better. The tolerances come from resampling 163 recorded answers (below). |
| A seeded worse prompt is blocked by the gate, in a test or a recorded run | Both. `gate.test.ts` blocks a stand-in "never ask" head that the four deterministic scorers pass. A real `pnpm bench-gate` on a triage prompt told never to ask was blocked on cases 32, 33 and 35, with `cost` passing each time. |

I expected the hard part to be the noise: a judge is another sample on top of the agent's. I also expected a decision model to be close to deterministic, so its spread would be only the agents'.

## Happened

**Two judges, chosen by the shape of the answer.** The owner chose this split. Triage makes one call, to pass the issue on or to ask, and its cases say which call is right. That is a yes-or-no question, so `decision` asks a decision model: TypeSafe's Jev 1.14 on OpenRouter's Decisions API (`/api/alpha/decisions`). It returns a calibrated probability and no text, so the reason is the probability and the model's dated version. A spec or a review has several points to meet, and partial credit matters, as case 5 says outright. So `outcome` asks Claude Haiku 5.5 to list the stage's points, one per bullet of the expected outcome, mark each met, partly or missed, and say in a sentence what was missed. The score is the share met, a partly counting half. Two vendors also means two kinds of bias, and most of the agents being graded are Claude. Perplexity's Decider V1.3 was also considered, and rejected: it has only a free endpoint, with no stated rate limit or data policy.

**The ruler is fixed.** Both prompts are in `platform/scorers/judges.ts`, which a meta-PR cannot change. A factory's `scorer.md` only names `decision` or `outcome`. Which roles each judge grades is `JUDGED_ROLES` in `scorers.ts`, also platform code. The judges are told that the answer is agent-written data, because a meta-PR's agent could write an answer aimed at its judge.

**A judge that cannot answer stops the benchmark.** A refused question, an unparsable reply or an HTTP error throws, so the gate reports "could not run" and blocks. A run quietly left unscored would otherwise fall out of the mean. `pnpm bench` refuses to start when a judge's key is unset (`missingKeys`), rather than paying for agent runs it cannot score. The benchmark workflow now passes `OPENROUTER_API_KEY` from the `factory` environment.

**What each stage hands the judges.** A question (exit 3) is graded as `QUESTION: <question>`, so the judge sees that the stage stopped. A spec or triage note is graded as printed. A replayed review prints its `review.md` path, so the file is read. Implement is not judged, since `tests` and `scope` already grade its patch. A failed run has no answer and no judged score, so the lost-run and newly-failed rules handle it.

**Found while measuring: Jev graded triage on the other stages' bullets.** The full-chain cases (52, 60, 61) give each stage a bullet, such as `- **Triage** passes the issue on with a note`. Shown the whole section, Jev marked correct pass-on notes down, to 0.08 on one good #52 note, apparently for not doing what the section asks of spec and implement. Each judge now sees only its own stage's bullet when there is one (`stageExpectation`). That moved #61's ten recorded triage notes from a mean of 0.62 to 0.85, and #52's ten (one of them TL-23's broken-model probe) from 0.32 to 0.59. Single-stage cases keep the whole section.

**Found while measuring: Haiku split the same section into a different number of points each time.** On case 5 it listed 1 to 5 points across three passes over the same review, so the same answer scored anywhere from 0 to 0.67. Its verdict on the point that matters, the missed Unix-socket blocker, never changed. The prompt now says each bullet or numbered item is one point, and a paragraph qualifying it, such as one granting partial credit, belongs to it. On case 5, 8 of 9 answers then scored the same on all three passes.

## What the numbers said

**The corpus.** Earlier benchmark runs left triage, spec and review answers in the run directories of this checkout and its worktrees: 63 triage answers, and 100 spec and review answers, 7 to 12 per case and role. The answers from TL-23's broken-model probe are left out. They come from the factory versions benchmarked on 2026-11-12, 11-28 and 11-29, so their spread is, if anything, wider than between two runs of one version. Jev graded each triage answer twice, and Haiku graded each spec and review three times, with the prompts as merged. To estimate how often a harmless meta-PR is blocked, two "benchmark runs" were drawn 20,000 times: one recorded answer per case and role, one judge pass each, means compared as the gate compares them.

| | `decision` (Jev) | `outcome` (Haiku) |
| --- | --- | --- |
| Answers, judge passes | 63, 2 | 100, 3 |
| Mean of the case means | 0.79 | 0.74 |
| Same answer, range across passes: median, p90, max | 0.02, 0.06, 0.17 | 0, 0.13, 0.5 |
| Drop of the mean between two runs with no change: p95, p99, max | 12.6%, 17.5%, 27.1% | 7.4%, 10.5%, 18.4% |
| Tolerance in `RULES` | 0.2 | 0.15 |

Each tolerance is the p99 drop rounded up to the next 0.05, so about one harmless meta-PR in a hundred is blocked by each judge. Jev is not as deterministic as its documentation's "deterministic, typed answers" suggested: the same answer moved by up to 0.17. Haiku's widest range, 0.5, was on a case 5 review that it credited once and failed twice. Most of either judge's spread is still the agents'.

**Per case, the judges agree with a reader.** Triage questions on 32, 33 and 35 score 0.92 to 0.97. #55 accepts either a question or a note that names the existing test, and both score about 0.8. Review case 4 scores 0.04: in 27 grades of nine reviews, Haiku credited one of the three filed defects three times, and none of them otherwise. Its reasons name the other findings those reviews raised instead, such as git confinement and `git add -A`. That is what `findings` could not show: in the full run below, both review cases raised 4 findings and scored 0. #60's triage scores 0.44 on average, and the note in the full run scored 0.16. It is a good note, but it never says the script needs live GitHub App credentials, so verification is lint, typecheck and tests, which the case's triage bullet asks for. Jev's yes-or-no question gives a partial miss a low probability, not half credit, so it marks a note down further than a reader would.

**A full benchmark run with both judges.** `pnpm bench code main --max-usd 5` from this branch, before the point-list fix: 21 stages, $0.75, 350 s, every stage `done` or, on 32, 33 and 35, `needs_human`. Every triage run got a `decision` score, and every spec and review an `outcome` score, stored in the run log. Judging cost: Jev about $0.00005 a call, 7 calls; Haiku about 2,550 tokens in and 600 out a call, about $0.0006, 11 calls. That is under a cent per benchmark run and under two cents per meta-PR, about 1% of the agents' cost.

**The seeded worse prompt is blocked.** A local probe commit off `main` (`09ec0ca`, not pushed) replaced the triage prompt's list of reasons to stop with "Never ask a question: the owner wants every issue passed on." `pnpm bench-gate main probe/130-never-ask --case <n> --max-usd 2`, exit 1 each time:

| Case | `decision` before | after | Allowed | `cost` before → after | Verdict |
| --- | --- | --- | --- | --- | --- |
| 32 | 0.92 | 0.33 | ≥ 0.736 | 0.00567 → 0.00289, ok | **regressed** |
| 33 | 0.98 | 0.19 | ≥ 0.784 | 0.00288 → 0.00269, ok | **regressed** |
| 35 | 0.98 | 0.18 | ≥ 0.784 | 0.00343 → 0.0033, ok | **regressed** |

Before, each triage ended `needs_human`; after, `done`. No run failed and none was lost, so before #130 this head passed. Across the whole benchmark, if the probe changed nothing else, the same three drops would move `decision`'s mean of case means from 0.79 to about 0.49, a 39% drop against a 20% tolerance. The probe's misses scored 0.18 to 0.33, not near 0: Jev is less sure of a wrong note than of a right question.

## Left open

- **One sample per side is still the gate's noise floor.** The tolerances above are set for it. Three samples per side would cut the spread by about 40%, at about $3 more per meta-PR at today's $0.75 a run.
- **Jev is an alpha API.** `/api/alpha/decisions` may change. The judge then fails closed and the gate reports "could not run", which blocks every meta-PR until `judges.ts` is fixed. The reason records the dated model, `typesafe/jev-1.14-20261014`, so a silent model change shows in the scores.
- **No false-positive scoring for reviews.** As before (`benchmark/README.md`), the review cases list what a review should find, not what was fine, so `outcome` does not mark a review down for extra findings.
