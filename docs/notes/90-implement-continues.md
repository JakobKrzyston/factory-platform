# 90: Implement continues the issue's open factory pull request and reads its review

## Expected

Adding `factory:implement` when a review finding or a person's comment sat on the issue's open factory PR started a fresh run from the base branch, on a new branch, and the agent never saw the feedback. The prediction: if `run-issue.sh` detects the open PR, starts from its head, puts the feedback in the prompt and pushes onto the same branch, a second implement run fixes what was criticised on the same PR, and a run with no open PR behaves exactly as before.

## Happened

- `run-issue.sh` has one function, `open_factory_pr`, that the review contract and the pull-request contract both call (the newest open, same-repository `factory/issue-<n>-` PR by creation time). For a pull-request run outside replay, a hit sets `CONTINUING=true`, `BRANCH` to the PR's branch and `PR_HEAD` to its head commit.
- The base branch's dependencies are installed and `base-package.json` copied before the head is fetched by commit and checked out on a local branch of the PR's name.
- The prompt gets a "Review feedback to address" section built by `platform/queue/feedback.ts` (the App's newest `## Findings` comment whatever its age, then trusted `OWNER`/`MEMBER`/`COLLABORATOR` reviews, inline comments and conversation comments written after the head commit's committer date, oldest first, inline ones with path and line), then one fixed paragraph. When there is no feedback the section says so.
- Publishing pushes without `--force`, skips `gh pr create`, replaces the description with `gh pr edit --body-file`, and records `continued: true` with the new `head_sha`. The existing refusals sit before it. `platform/runlog` is untouched, so `rework` still compares the merged head with the last run's `head_sha`.
- `feedback.test.ts` covers trusted and untrusted authors, the cut-off, the `## Findings` lookup, ordering and empty input.

## What the numbers said

- The `pnpm bench code <ref>` comparison of `main` and this branch is deferred to a follow-up, by the owner's decision on the issue. No table is recorded here.
- No live continuation on `JakobKrzyston/factory-sample` has been run yet.
- The no-PR path was not compared byte for byte against `main` with a fake `claude`; it is checked by reading the diff, where every new statement sits behind `CONTINUING == true`.
