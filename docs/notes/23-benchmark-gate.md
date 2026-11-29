# 23: Benchmark gate on meta-pull requests (TL-23)

## Expected

A meta-PR runs the benchmark on the current and the proposed factory, posts the comparison, and can merge only if no scorer regressed beyond a stated tolerance.

| Acceptance | Mechanism |
| --- | --- |
| The comparison table is a PR comment with before and after columns | `pnpm bench-gate` (`platform/bench/gate.ts`) writes one Markdown comment: per changed factory, a row per scorer with Before, After, Allowed, Runs and Verdict, then each side's `pnpm bench` summary. `.github/workflows/benchmark.yml` posts it, and edits that same comment on later pushes. |
| A seeded regression is blocked by the gate in a test | `platform/bench/gate.test.ts`: a meta-PR whose head fails a case's checks that passed at the merge-base is blocked, with `tests` named. Separately, a stage that stopped running is blocked, a cost rise past its tolerance is blocked, and a PR that is not a meta-PR benchmarks nothing. |
| It can only be merged if no scorer regressed (from the description) | The workflow sets a `benchmark` commit status on the PR's head, and `main: green checks` requires it. |

TL-22 has not shipped, so no meta-PR exists yet. I expected the work to be in deciding three things TL-22 leaves open: what counts as a meta-PR, where the tolerance lives, and how a job with the API key can run a PR's factory without running the PR's code.

## Happened

**A meta-PR is a PR whose every changed file is under `factories/`.** That is everything the meta-agent may change (TL-22). It also covers a person's prompt or model change, which rule 6 says should be judged the same way. A PR that also touches anything else is not a meta-PR and gets a passing `benchmark` status at once. The files are taken from the merge-base to the head. Without the merge-base, a branch that is behind `main` would seem to change every file `main` changed since.

**Before is the merge-base, not `main`'s tip.** The two refs then differ only by the PR. Each changed factory present on both sides is benchmarked twice. A new or removed factory has nothing to compare with, so the comment says so and does not benchmark it.

**The tolerance is in platform code.** `RULES` in `gate.ts` gives each measure a direction and a tolerance, as a fraction of the before mean. A meta-PR can change anything under `factories/`, scorer files included, so a tolerance kept in `scorer.md` would be one the PR could loosen. The job checks out `main`, so the cases, the scorers and `RULES` are all `main`'s. `tests` may not drop at all. `scope` may drop three tenths, since a patch can rightly touch a file the reference did not, and one run's noise moves it a quarter (below). `cost` may rise a quarter, because one run is noisy; the numbers below show how noisy. `findings` is shown but not gated: fewer is better on an implemented diff and worse on a review-only case, and the count cannot tell which. A measure without a rule is refused, so a new measure is never passed by being left out.

**A run that was scored before and not after is a regression.** I first compared each scorer's mean over the runs either side scored. Then I wrote the case where a head's spec stage fails: its implement stage never runs, the case's failing `tests` score disappears, and the mean looks no worse. So the mean is now taken over the runs both sides scored, and a run lost from the after side blocks every gated scorer that scored it before. That covers a stage skipped because the after side spent its budget first.

**Secrets without running the PR's code.** The API key and `DATABASE_URL` are in the `factory` environment, which deploys from `main` only (#33). A `pull_request` run of a factory branch cannot read them, by design. The workflow is `pull_request_target`, which runs `main`'s workflow on `main`'s checkout. This is the event behind most "pwn request" attacks, so the order of steps matters. No PR code runs before `gate.ts --classify`, run from `main`'s checkout, has said the PR changes nothing outside `factories/`. After that, the code the head runs (`run-issue.sh`, the gates, `package.json` and the lockfile) is the merge-base's, which was `main`'s. The only new input is definitions, which the agents read inside the sandbox production runs use. A meta-PR from a fork is refused rather than benchmarked, since anyone can open one and each costs API spend. A path `git diff` quotes, such as one with non-ASCII characters, does not start with `factories/`, so it makes the PR not a meta-PR. That errs toward not running the PR.

**A status, not a check.** A `pull_request_target` run's check is attached to `main`'s latest commit, not the PR's head, so it cannot satisfy a required check. The job posts a `benchmark` commit status on the head with `GITHUB_TOKEN`: pending first, then success or failure. It gets `statuses: write` and `pull-requests: write`, which commenting on a PR needs (below). The repository does not let Actions approve PRs, so that permission cannot approve one. The factory App has no Commit statuses permission (TL-10), so it cannot set the status itself.

**A symbolic link is refused.** While reviewing the diff I noticed `run-issue.sh` reads `agent.md` and the skills with the API key in its own environment. A meta-PR that replaced a definition with a link to `/proc/self/environ` would put that environment into an agent's prompt. `metaChange` refuses a changed path that is a link or a submodule, and that fails the gate rather than passing it. `pnpm validate-factory` does not check for links, and the production runs only ever read `main`'s definitions, which a person reviewed.

**A failed stage is cheaper, so a newly failed run blocks.** See the numbers: on a triage-only case, a head whose triage agent named a model that does not exist failed in 2 seconds for $0 and passed. A failed run still reports a cost, often 0, and no other score, so `cost` reads it as an improvement. On a case whose later stages depend on triage, the lost-runs rule catches it. Nothing runs after review, though, so a broken review agent passed every case. The gate now blocks any run that ended `failed` after but ran and did not fail before (`newFailures`). It does not count `needs_human` after `done`: case 55's triage did exactly that with no change at all. A stage that still finishes but answers worse is invisible to the four scorers. That needs an outcome measure, which is #130.

## What the numbers said

Each run is `pnpm bench-gate` on this Mac, from this branch's checkout at `a997ca2`, against a probe commit off it that changed only `factories/code/agents/triage/agent.md`.

**A harmless change passes.** The probe reworded one sentence of the triage prompt. `--case 55`, 34 seconds, under one cent:

| Scorer | Before | After | Allowed | Runs | Verdict |
| --- | --- | --- | --- | --- | --- |
| cost | 0.004 | 0.003 | ≤ 0.004 | 1 | ok |

Both runs ended `needs_human`. The merge-base's triage of this case ran again in the next probe and ended `done`, at $0.00231 against $0.00359 the first time. That is a 36% spread with no change at all, so on a one-case run the 25% cost tolerance would flag noise. Across the whole benchmark, the spec, implement and review runs, at 3 to 8 cents, dominate the mean. 25% is a starting value, to revisit once real meta-PRs give a spread. A triage run's outcome on this case also changes from run to run, and nothing grades it yet.

**A broken model, on a triage-only case, passes.** `model: no-such-model`, `--case 55`. After: `failed` in 2s, cost 0. Verdict `ok`, exit 0: the gap above. With the newly-failed-run rule, the same probe at `f502ed0` is blocked (exit 1, "55-chain-ends-in-review triage failed"), with `cost` still `ok`.

**The same broken model, on a case with a full chain, is blocked.** `--case 52` (triage, spec, implement, review), exit 1, $0.14 and 60 seconds of agent time. Before, all four stages ended `done` and implement's patch passed the case's checks. After, triage failed in 2 seconds, so the case ended there:

| Scorer | Before | After | Allowed | Runs | Verdict |
| --- | --- | --- | --- | --- | --- |
| cost | 0.00278 | 0 | ≤ 0.00347 | 1, 3 lost | **regressed** |
| findings | - | - | - | 0, 1 lost | not gated |
| scope | - | - | - | 0, 1 lost | **regressed** |
| tests | - | - | - | 0, 1 lost | **regressed** |

On the one run both sides had, triage, cost went down. Every gated scorer is blocked by the runs it lost, which is the rule above doing its job. Comparing means alone would have passed this head.

**The first run on GitHub (after #126 merged) blocked a harmless change, and could not comment.** Two throwaway draft PRs off `main` at `289310e`. #128 changed only a stage note: `benchmark` was `success`, "Not a meta-PR", posted by `github-actions[bot]`, and the `factory` environment accepted the `pull_request_target` job. #127 reworded one sentence of the triage prompt, like the local probe, and ran all twelve cases on each side:

| | Runs | Cost | Mean cost per run | Agent time |
| --- | --- | --- | --- | --- |
| Before, `289310e` | 20 | $0.615 | $0.0324 | 331s |
| After, `2aa5c3a` | 20 | $0.546 | $0.0287 | 310s |

`tests` held (60 and 61 passed on both sides; 52's implement asked a question on both). `scope` blocked it. Only 60 and 61 handed off a patch, and after, 61's patch also touched `scripts/render-plan.ts`: 1 to 0.5 on that run, a mean of 1 to 0.75, against a 10% tolerance. A triage prompt edit reaches implement only through the triage note, and the same edit kept 61 in scope locally, so this is one run's noise. The reviews' `findings` moved as much: 5 to 3, 4 to 2 and 3 to 0, which is why that count is not gated. `scope`'s tolerance is now 0.3, so one case of two drifting half out passes, and two do not. The real fix for noise is more than one sample per side; at about $0.60 a side, three samples would cost about $3.60 per meta-PR.

The comment step got `Resource not accessible by integration (HTTP 403)` with `issues: write`: `GITHUB_TOKEN` needs `pull-requests: write` to comment on a PR, even through the issues API.
