# 143: A merge-ready label and one batch pass for approving factory PRs

## Expected

#102's merge-tier assessment found that no merged factory PR would have qualified for auto-merge. The only false approvals were people merging past a real `blocking` finding: #63, and #118 before its review had posted. Its recommended next step was a merge-ready label and batch approval, which keeps rule 1 and is a two-way door.

| Acceptance | Where |
| --- | --- |
| Replayed over the merged factory PRs, the label rule applies to neither #63 nor #118, and the note lists the others it would have labelled | [Replay](#replay-the-label-over-23-merged-factory-prs) |
| The batch command refuses to run with the factory App's token, in a test | `platform/queue/approve.test.ts`, "refuses the factory App's token" |
| A PR whose head moves after labelling loses the label before the batch pass can merge it, in a test | `approve.test.ts`, "head moved after labelling"; `platform/gates/merge-ready.test.ts`, "head moves" |
| Owner interruptions per merged PR and `factory:in-review` dwell, before and after | [Before](#before-owner-sittings-and-in-review-dwell); after is owed, [below](#left-open) |

I expected the label to be the easy part. The work would be the batch pass: making sure nothing it shows can change under the owner between looking and merging.

## Happened

**The label is a rule on the current head.** `notReady` (`platform/gates/merge-ready.ts`) lists the reasons a PR does not qualify:

- it is not a factory PR, by TL-34's own test (`isFactoryPr`, now shared);
- the `review` status is not `success`. It is checked even if a ruleset stops requiring it, because the label promises TL-34's review passed;
- a status the base branch's rulesets require has not reported or has not passed. Statuses and the newest check run of each name both count, and neutral and skipped pass, as GitHub counts them;
- `descriptionProblems` objects to the agent's part of the body. The footer `run-issue.sh` appends is cut off first, because its table would otherwise count as text under an empty last section (tested);
- a review thread is unresolved.

Nothing is remembered between runs. A push gives the PR a head with no checks yet, so the label comes off by the same rule that put it on.

**Which events.** `.github/workflows/merge-ready.yml` judges every open PR, not only the one that changed, so a newer run makes a running one moot and the order of events does not matter. It runs on `pull_request_target` for pushes and description edits, and on `workflow_run` when CI, the benchmark gate or the review gate finishes. A `status` trigger would never fire, because those statuses are set with `GITHUB_TOKEN`, and its events start no workflow. I left out `pull_request_review` and `pull_request_review_comment`. Both run the PR's own copy of the workflow, which would let an agent-written branch run code with a token that can write labels. So a thread a person opens takes the label off only at the next push or check run. The batch pass reads the threads itself, so such a PR still cannot be merged by it.

**The batch pass trusts the label for nothing but the list.** `pnpm queue approve <owner/repo>` works like this:

1. It asks `GET /user` who the token is. An App installation token and `GITHUB_TOKEN` cannot read it, and a Bot account is no person, so it stops before reading anything else (tested).
2. It judges each labelled PR again at its current head. One that fails loses the label and is not shown (tested: labelled at A, read at B with no checks).
3. It prints the title, link, size, head, the first line of the Risk section and every finding of the factory's review with its severity. The issue named rubber-stamping as the new risk, so the findings are printed in full, not counted.
4. For each PR the owner confirms, it marks the draft ready, approves with `commit_id` set to the head it showed, and merges with `gh pr merge --merge --match-head-commit <sha>`. A push in between makes GitHub refuse the merge, and `require_last_push_approval` would refuse it anyway.

The approval is the owner's own review, so the rulesets and the App's rights are unchanged, and the factory still cannot approve or merge.

**`pnpm queue status`** lists in-review issues whose PR carries the label under **Merge-ready (pnpm queue approve)**, above **Waiting for merge**. The hourly digest (#142) shows the same section, and a PR becoming merge-ready counts as new there, so it posts a comment that notifies the owner (tested).

## What the numbers said

### Replay: the label over 23 merged factory PRs

I replayed the rule over every factory PR merged by 2026-11-29: #102's 20, plus 144, 145 and 150. The throwaway script, not committed, called `readHead` and `notReady` at each merged head, with two changes for history:

- **Review:** `review` came from TL-34's `reviewStatus`, using only the comments posted before the merge, because only #150 has the status itself.
- **Benchmark:** `benchmark` counted as required only where it reported, because TL-23 postdates most of these PRs.

Descriptions and threads are as they stand today.

| Result | PRs |
| --- | --- |
| **Not labelled:** `review` failure, 1 blocking finding | **63** (also has a bare `Implements TL-`) |
| **Not labelled:** `review` pending, merged 22 s before its review posted | **118** |
| **Not labelled:** `review` pending, its review run failed | 120 |
| **Not labelled:** description ends with `Implements TL-` and no number | 53, 62, 70 |
| **Labelled** | 77, 78, 95, 98, 99, 103, 104, 112, 114, 117, 119, 122, 123, 125, 144, 145, 150 |

Neither #63 nor #118 would have been labelled. They are the only two of #102's 20 PRs that needed a fix after merge; #144, #145 and #150 came later and were not checked for one. The bare-trailer check postdates 53, 62 and 70, so today's factory would not have written those descriptions.

**The label is not a verdict on the code.** A person changed six of the 17 labelled PRs before merging them (78, 95, 98, 99, 103 and 122 in #102's ground truth). The table judges their merged heads, after those changes. At the hand-off head, the factory's last commit, #98 and #122 had failing `checks`, so they would not have carried the label. #78, #95, #99 and #103 had green checks and a clean review, so they would have been labelled while still needing a person's change. That is 4 of the 15 PRs labelled at hand-off. Merge-ready means the gates have nothing left to say, not that reading the diff is optional, and that is why the pass prints the findings.

### Before: owner sittings and in-review dwell

**Owner sittings.** I took every action by the owner on each PR up to its merge from the PR timeline and commits: comments, reviews, commits, ready-for-review, labels and the merge. Actions less than 30 minutes apart count as one sitting (throwaway script, not committed).

| | Before (23 merged factory PRs, 11-12 to 11-29) |
| --- | --- |
| Sittings touching each PR, mean | 1.83 (42 in all) |
| PRs touched in one sitting only, the merge | 13 |
| PRs touched in 3 or more | 63 (4), 118 (5), 53, 70, 95, 120 (3 each) |
| Distinct owner sittings across all 23 | 18, so **0.78 per merged PR** |

**`factory:in-review` dwell,** from the run log's `transitions` table in Neon:

| | Before |
| --- | --- |
| Stretches | 21 |
| Total | 92.8 h (30.2 h without #85's 62.6 h) |
| Median | 0.13 h (8 min) |
| 90th percentile | 6.8 h |

The owner already merges several PRs per sitting: 18 sittings for 23 PRs. The median PR waits 8 minutes, so most were merged while the owner was there. The pass can cut sittings only where several PRs are ready at once, and it removes the clicking within a sitting more than the sittings themselves. #102 predicted as much: batch approval saves no wall-clock time while the owner is away.

## Left open

- **After.** The "after" columns need batch passes that have not happened yet. Once about ten factory PRs have merged through `pnpm queue approve`, rerun both measurements the same way and add the column. For dwell: `SELECT count(*), sum(seconds)/3600.0, percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds)/3600 FROM transitions WHERE label = 'factory:in-review' AND entered_at > '<merge date>'`.
- **Not yet run on GitHub.** The workflow takes effect from `main`, so it first runs on the first PR event after this merges. `pnpm queue setup` creates the label with its colour. Without that, the first `POST` creates it with GitHub's default colour.
- **`review` is not yet required on `main`.** `GET /rules/branches/main` today lists only `checks` and `benchmark`, so `pnpm merge-gate` has not been rerun since TL-34. The label checks `review` itself, so this does not weaken it.
- **Review threads and description edits** change the label only at the next CI, benchmark gate or review gate run (see Happened and the trigger change below).

## Trigger change, 2026-11-30

The label workflow no longer runs on `pull_request_target`. The Happened section describes the first version.

- **Why.** Runs share one concurrency group, and a newer one cancels an older one. A cancelled `pull_request_target` run shows on the PR as a failed `label` check. #158 got one: editing the description of #152, already merged, started a run that cancelled #158's. `workflow_run` runs belong to `main`, so a cancelled one does not show on a PR.
- **What it costs.** A push no longer starts a label run itself, so a stale label stays until the first of the three gates finishes (the review gate took 15 s on #158). A description edit waits for the next such run. The batch pass judges each PR again at its head, so neither lets a PR through.
- **The December 2 block.** From 2026-12-02 GitHub blocks `pull_request_target` in public repositories unless an Actions event policy allows it. `benchmark` is required and comes only from a `pull_request_target` workflow, so PRs could not have merged. A repository policy, "Allow pull_request_target in the gates", now targets `benchmark.yml`, `review.yml`, `cross-review.yml` and `merge-ready.yml` and allows `pull_request_target`, `issue_comment` and `workflow_run`. By GitHub's docs a policy permits only the events it lists, so a new event on one of those four must be added to it, and so must a new workflow that uses `pull_request_target`. The block itself has not been observed.
