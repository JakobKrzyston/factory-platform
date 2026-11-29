# #91: a blocking review finding sends the pull request back to implement

## Expected

A review with a `blocking` finding sends the issue back to `factory:implement` itself, at most twice (`MAX_REWORK`), instead of handing a pull request with a known defect to a person. The third blocking review goes to `factory:needs-human`. Making the reviewer state a severity on every finding should refuse a few review attempts at first, and should cost little once the prompt's `path:line — severity: …` format is followed.

## Happened

Pending. The code, tests and documentation are in this pull request. The benchmark and the live runs need paid API access that the unattended run that built this did not have, so the maintainer runs them after merge:

- `pnpm bench code <ref>` on `main` and on this branch: both tables, and for the five review stages how many attempts the review hook refused for a missing severity.
- Live runs: how many pull requests were sent back, how many rounds each took, and the extra cost per pull request.

## What the numbers said

Pending: no benchmark or live-run numbers have been recorded yet, and none are invented here.
