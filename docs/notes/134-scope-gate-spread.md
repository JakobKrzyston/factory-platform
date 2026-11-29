# 134: The scope gate, set from a measured spread of recorded patches

## Expected

The benchmark gate blocked two harmless meta-PRs on `scope` alone: #127 and #133. Each reworded one sentence of the triage prompt. The 0.3 tolerance came from reasoning about #127, not from a measured spread. #134 asks for `scope`'s rule or tolerance to be set from the spread of recorded patches. The replay of #127's and #133's before and after scores through `compare` must pass, and a seeded patch far outside a case's files must still be blocked.

| Acceptance | Mechanism |
| --- | --- |
| The rule or tolerance in `gate.ts` is set from a measured spread, with the numbers in a note | This note. `RULES.scope` now has a tolerance of 0, and case 61's `files` lists the paths its expected outcome already accepted. |
| Replaying #127's and #133's before and after scores through `compare` passes, in a test | `gate.test.ts` rebuilds each run's patch from the files the run log's `scope` reasons named. It scores them with main's measure and cases, then compares. |
| A seeded far-outside patch is still blocked, in a test | `gate.test.ts`: `biome.json` alone on 52, `biome.json` beside 52's test, and a workflow file beside 61's test. All three are blocked. |

I expected to choose between the issue's alternatives: a new-file rule, counting runs that left scope, or not gating. I also expected the spread to show agents wandering a little on every case.

## Happened

**All the noise is one case, and most of it is a case defect.** Of 43 recorded patches, 52's and 60's never left their files. 61's left them 7 times in 17. Four of those 7 created the new test somewhere other than `platform/plan/plan.test.ts`, such as `platform/docs/plan.test.ts`. The case's expected outcome accepts that in so many words: "or another new test file under `platform/`". The other four strays edited `scripts/render-plan.ts` (one run did both). That edit is one line, guarding the entry point so the test can import it. The issue names that file, and it happened at every factory version measured. #133's "wholly outside" after patch was exactly those two: a test in `platform/docs/` and the guard.

**The mean cannot separate one case's drift from a real regression.** With two or three implement runs, one case going from 1 to 0 moves the mean by a third or a half. A real regression, a patch that edits only `biome.json`, moves it the same way. Any tolerance that passes the first passes the second. The resampling below confirms it. Two of the issue's alternatives also fail against the data. A "new outside file" rule blocks #127, whose after patch touched `render-plan.ts` and whose before patch did not. Counting runs, with one allowed to stray, passes a single seeded `biome.json`. Without a file list that knows what 61 accepts, every rule blocks harmless drift, passes a real regression, or both.

**So the fix is the case, and then the gate can be strict.** A case's `files` may now hold globs (`path.matchesGlob`), and `benchmark/README.md` says it lists every path a correct patch may touch, not only the reference PR's. Case 61 lists `platform/plan/plan.test.ts, platform/**/*.test.ts, scripts/render-plan.ts`. Its implement bullet now says why `render-plan.ts` is in scope. Against those lists, all 43 recorded patches score 1. `scope` now gets `tests`' rule: it may not drop at all. That also blocks the case a mean with tolerance hid: a patch that edits the right file and `biome.json` too scores 0.5 on one run of three, a 17% drop that 0.3 passed.

**The cases are main's.** `benchmark/` is outside `factories/`, so a meta-PR cannot widen a case's `files` to pass its own gate, just as it cannot change `RULES`.

**The replay rebuilds the patches, not only the scores.** #133's recorded scores, 0.75 before and 0.5 after, are also what a real regression would score. So no rule on those two numbers both passes #133 and blocks a far patch. The test rebuilds each run's patch from the files its run-log reason named. It scores the patches with main's measure and main's cases, and compares those scores.

## What the numbers said

**The corpus.** There are 28 implement patches with exit 0 in the run directories of this checkout and its worktrees (`changes.patch`). There are 15 more on GitHub, from the cloud run log's `scope` rows, whose reasons name the outside files: #127's two runs and #133. That makes 43 in all, from factory versions benchmarked on 2026-11-12, 11-28 and 11-29.

| Case | Patches | `scope` as recorded: 1, 0.5, 0 | With 61's files widened |
| --- | --- | --- | --- |
| 52 | 11 | 11, 0, 0 | all 1 |
| 60 | 15 | 15, 0, 0 | all 1 |
| 61 | 17 | 10, 3, 4 | all 1 |

**Resampled harmless meta-PRs.** I drew two benchmark runs 20,000 times: one recorded patch per case per side, compared by the gate's mean rule. "Two cases" is a side where 52's implement asked a question, as on #127 and #133.

| Files, tolerance | Three cases blocked | Two cases blocked |
| --- | --- | --- |
| As recorded, 0.1 (the first rule) | 28.9% | 28.4% |
| As recorded, 0.3 (the rule until now) | 13.6% | 18.4% |
| As recorded, 0.5 | 0% | 0% |
| 61 widened, 0 (this change) | 0% | 0% |

At 0.3, about one harmless meta-PR in six was blocked, which is what #127 and #133 ran into. 0.5 also passes everything, but it passes a patch that leaves 52's files entirely when three cases are compared: 1 to 0.67 is inside a 0.5 tolerance.

## Left open

- **0% is fit to the same 43 patches.** A widened case passes every drift seen so far, not drift yet to come. With 0 strays in 43, the 95% upper bound on a run's stray rate is about 7%, so up to about one harmless meta-PR in five could still be blocked. The gate fails closed. When it blocks, the comment's run summary names the outside file, and a person decides whether that file belongs in the case's `files`.
- **More samples per side** would narrow every scorer's spread, at about $3 more per meta-PR. That is still the owner's decision. This change does not depend on it.
