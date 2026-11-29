# 34: A factory PR merges only after a review without a blocking finding (TL-34)

## Expected

#102's shadow run found two factory PRs merged with a real `blocking` finding: #63 four minutes after its review, and #118 22 seconds before its review posted. TL-34 makes that impossible without the owner saying so: a required `review` commit status that is unmet until the factory's review of the head has posted with no `blocking` finding.

| Acceptance | Mechanism |
| --- | --- |
| `review` is `pending` until the review of the head posts, `failure` on a `blocking` finding, `success` otherwise; a PR the factory did not open passes at once | `reviewStatus` in `platform/gates/review-status.ts`, set by `.github/workflows/review.yml` on every push to a PR and every comment on one |
| `main: green checks` requires it; only the owner overrides, and the description names the override | `.github/rulesets/main-green-checks.json`, applied by `pnpm merge-gate`. An `OWNER` comment whose first line is `/review-override <sha>` gives `Overridden by <login> for <sha>` |
| A test: blocking fails, a new head with a clean review passes, no review stays pending | `platform/gates/review-status.test.ts` |
| Replayed over the 20 merged factory PRs, fails exactly #63 and #118, holds #120 | Below |

I expected the work to be the plumbing: which events to listen to, and how to find "the factory's review" without trusting a comment anyone could write.

## Happened

**A factory PR is one a Bot opened from a `factory/` branch of this repository.** That is what `run-issue.sh` makes, and `queue done` already finds the factory's PR by the same branch prefix. Only collaborators and the App can push branches here, and `GITHUB_TOKEN` cannot open PRs (TL-10). A person's PR on a `factory/` branch is not a Bot's, so it passes. Every other PR gets `success`, `Not a factory PR`, at once.

**The review is the PR author's own comment that names the commit.** `run-issue.sh` ends every review with ``Reviewed unattended at `<sha>` ``. The gate takes the newest comment by the PR's author, the App, whose last such line names the commit, and counts its `blocking` findings with `checkReview`, the parser the review's Stop hook and `check-review` use. A person's copy of a clean review is not the App's, so it counts for nothing (tested).

**The status follows the newest commit the factory pushed, not the head.** This was the one real decision, and the replay made it. With the literal reading, "the review of the current head", six of the 20 PRs would have been held as well as #120: 78, 95, 98, 99, 103 and 122, which a person reworked after the review. Each would have needed an override, 7 in 20, where the issue's blast radius counts only a wrong `blocking` and a failed review run. A person's commits are covered by that person's approval, which rule 1 still requires. So the gate finds the newest commit whose GitHub author or committer is the App and judges the review of that commit. A rework by the factory is a new App commit, so it waits for its own review. A person who pushes over a blocking review leaves the status at `failure` until the owner overrides it. Commits cannot be dressed as a person's: `run-issue.sh` keeps the git directory outside the agent's working tree, so the agent cannot set the commit identity.

**The override names the commit.** `/review-override f479833` (7 or more characters) on the first line, from a comment whose `author_association` is `OWNER`. A collaborator's comment, a shorter prefix or the command mid-sentence does nothing (tested). Naming the commit means an override never carries over to a rework the owner has not seen. The `pending` and `failure` descriptions print the exact line to type.

**Comments start the job.** The factory posts its review as a comment with the App's token, and the App's comments start workflows (`GITHUB_TOKEN`'s do not). So `issue_comment` (created, edited, deleted) re-reads the PR, as `pull_request_target` does on a push. Both run `main`'s workflow on `main`'s checkout, and nothing from the PR runs: the script reads the PR, its commits and its comments through the API. A run that breaks sets `error`, so a crash cannot leave an earlier `success` standing on that head.

## What the numbers said

`tsx platform/gates/review-status.ts JakobKrzyston/factory-platform <pr> --dry-run` on each of the 20 PRs in #102's candidate 9, at their merged heads, with every comment as it stands today:

| Result | PRs |
| --- | --- |
| `failure`, 1 blocking finding | **63**, **118** |
| `pending`, no review of the factory's commit | **120** (its review run failed) |
| `success` | 53, 62, 70, 77, 78, 95, 98, 99, 103, 104, 112, 114, 117, 119, 122, 123, 125 |

That is exactly the acceptance: two failures, one hold, and nothing else stopped. The six reworked PRs pass because their reviews of the factory's last commit had no `blocking` finding. #118 merged before its review posted, so at merge time the gate would have shown `pending`, not `failure`: held either way. A person's PR, #139, gives `success`, `Not a factory PR`.

## Left open

- **PRs open when the ruleset changes have no `review` status** until their next push or comment. Any comment sets it.
- **Not yet run on GitHub.** The workflow takes effect from `main`, so its first real run is the first PR event after this merges. `pnpm merge-gate` must run after the merge, not before. Run first, it would hold every open PR, this one included, waiting on a status nothing yet sets.
