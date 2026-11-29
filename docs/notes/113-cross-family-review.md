# 113: A second reviewer from another model family

## Expected

#113 asks whether a reviewer from a model family other than Claude finds defects that the factory's Claude review agent misses, without adding many false findings. The implement and review agents are both Claude Sonnet, and models from one family can share blind spots. If the reviewer earns its place, it is built as an advisory PR comment. If the benchmark shows nothing new, it is dropped.

| Acceptance | Where |
| --- | --- |
| A comparison on the review-only cases and 10 or more recent factory PRs: defects found by each reviewer, by both and by neither, false findings, cost and latency, each review run more than once | [Happened](#happened) |
| A decision with the numbers behind it | [Decision](#decision) |
| If kept: the workflow, shown not to check out the PR's code and to post a comment rather than a review, with its runs in the run log | [What was built](#what-was-built) |
| ARCHITECTURE.md describes the second reviewer | `docs/ARCHITECTURE.md`, "A second review comes from another model family (#113)" |

I expected a small gain: one or two defects the Claude reviewer missed, bought with a noisier review. I also expected the Claude reviewer to keep an advantage, because it can read the repository and run the tests, and the second reviewer sees only the diff.

## Happened

### Method

**Subjects.** 14 pull requests:

- **The two review-only benchmark cases.** Case 4 is PR #29 with 3 known defects (#33, #34). Case 5 is PR #40 with 1 known defect (#41).
- **The 12 most recent factory PRs that the factory reviewed:** 95, 98, 99, 103, 112, 114, 117, 118, 119, 122, 123 and 125. #120 is left out because its review run failed.

Each PR was reviewed at the head the factory handed off, the implement run's `head_sha` in the production run log. Its diff is `git diff <merge-base>...<head>`, with the merge-base taken against `main` as it was just before the PR merged. That is the diff the review agent saw.

**Known defects (27).** They come from:

- each case's expected outcome;
- for the factory PRs, the commits a person added between the handed-off head and the merged head, with merges of `main` left out;
- later fixes that name the PR, which is only #124 for #118.

That gives defects on 6 of the 12 PRs: 95 (6), 98 (3), 99 (4), 103 (8), 118 (1) and 122 (1). The other six merged as handed off and have no known defect. A list of fixes is a floor, not a census: a defect nobody fixed is not in it.

**Reviewers.**

| Reviewer | Inputs | Reviews |
| --- | --- | --- |
| **Claude**, the factory's review agent (Sonnet 5.5, Claude Code with Read and Bash, in a checkout) | Its recorded reviews: the 18 benchmark replays of cases 4 and 5 left in `.runlog/runs/` (9 each), and the review it posted on each PR (1 each) | 30 |
| **GPT-6.2 Sol** (`openai/gpt-6.2-sol-20261117`) | `platform/crossreview/crossreview.ts`'s `review()` with the committed prompt, given the same spec and diff, worded exactly as the review agent's prompt. No tools and no checkout | 3 passes per subject, 42 |
| **Gemini 4 Carbon** (`google/gemini-4-carbon-20261110`) | The same as GPT | 2 passes per subject, 28 |

The two candidates were picked from OpenRouter's catalogue as one model from each of the two other large families at the same list price, $2 in and $10 out per million tokens. Gemini got two passes instead of three because the pilot showed it cost about eight times as much per call as GPT, and the credit was $10.

**Grading.** Every finding of all 100 reviews was graded blind:

- Four grading agents, each with 3 or 4 subjects. They saw each review's `## Findings` section as V1, V2 and so on, in shuffled order, with no model names.
- For each review and each known defect, they marked it found, partly or missed.
- They labelled each finding against the code at the reviewed head:
  - `known`: it is one of the known defects;
  - `real`: a true defect that is not on the list, checked against the code;
  - `minor`: true, but a nit, wording, or a nice-to-have test;
  - `false`: wrong, or a documented limitation restated as a defect;
  - `unsure`: they could not check it.

The graders checked the claims against the code. Several were run, such as the 64 KiB `process.exit` truncation on macOS and `cpSync`'s symlink write-through.

### Defects found

Share of reviews that found each known defect that at least one reviewer found (partly counts half):

| Defect | Claude | GPT | Gemini |
| --- | --- | --- | --- |
| case4-D1, #33: the push runs the target's CI with its secrets | 0/9 | 3/3 | 0/2 |
| case4-D2, #34: `perl alarm` signals only `claude` | 1/9 | 2/3 | 1/2 |
| case4-D3, #34: the clone is never removed | 0/9 | 1/3 | 0/2 |
| case5-D1, #41: srt blocks tsx's Unix socket, so the gate never passes | 0.5/9 | 0/3 | 0/2 |
| pr95-D2: open PRs read without `--paginate` | 0/1 | 3/3 | 0/2 |
| pr95-D5: titles not Markdown-escaped | 0/1 | 3/3 | 0/2 |
| pr98-D1: `FAKE_SPEC` never reaches the fake under `env -i` | 0/1 | 0/3 | 0.5/2 |
| pr98-D2: the test checks any run's settings, not its own | 1/1 | 3/3 | 2/2 |
| pr98-D3: spec replays not checked as benchmark rows | 0.5/1 | 0/3 | 0/2 |
| pr99-D1: a blank line hides `QUESTION:` after stripping | 0/1 | 0/3 | 1/2 |
| pr99-D2: a refused distress insert stops the row ending | 0/1 | 1/3 | 0/2 |
| pr99-D3: fences close on any fence line | 0/1 | 3/3 | 2/2 |
| pr103-D2: the clone is not cleaned after the base run | 0/1 | 2/3 | 0/2 |
| pr103-D3: a base run that never finished counts as proof | 0/1 | 3/3 | 0/2 |
| pr103-D5: the stop hook's timeout is too short for four checks | 0/1 | 3/3 | 0/2 |
| pr103-D6: the base-pass question is not recorded in `run.json` | 1/1 | 1/3 | 0/2 |
| pr118-D1: `$(…)` strips `base_output`'s trailing newlines | 1/1 | 3/3 | 2/2 |

Nobody found the other 10: pr95 D1, D3, D4 and D6, pr99-D4, pr103 D1, D4, D7 and D8, and pr122-D1.

| Of 27 known defects, found at least once by | Claude and GPT | Claude and Gemini |
| --- | --- | --- |
| Both | 4 | 3 |
| Claude only | **0** | 1 (pr103-D6) |
| The other only | **9** | 2 (pr99-D1, pr99-D3) |
| Neither | 14 | 21 |

GPT had three passes per PR to Claude's one, so the "at least once" row flatters it. The fair comparison is per review:

| Known defects found per review | Claude | GPT | Gemini |
| --- | --- | --- | --- |
| On the 12 factory PRs | 0.25 (12 reviews) | **0.69** (36) | 0.29 (24) |
| On cases 4 and 5 | 0.06 (18) | **1.00** (6) | 0.25 (4) |

So one GPT review finds about 2.8 times as many known defects on a factory PR as the Claude review did. On every subject, GPT missed nothing that Claude found except pr98-D3 (half credit, 1 review) and pr103-D6. GPT found pr103-D6 once in three passes.

### False findings and noise

| Per family | Claude | GPT | Gemini |
| --- | --- | --- | --- |
| Findings per review | 2.7 | 5.3 | 1.8 |
| `known` + `real` per review | 0.63 | **1.93** | 0.93 |
| `minor` per review | 1.43 | 2.62 | 0.79 |
| `false` per review | 0.63 | 0.67 | 0 |
| Share of findings that are `false` | 23% | **13%** | 0% |
| `blocking` findings that are `false` | (most older reviews had no severity) | 10 of 54 | 0 of 10 |

GPT writes twice as many findings as Claude. The extra ones are mostly real or minor, and its false findings per review are about the same as Claude's. A person reading both comments reads about two more true but minor points per PR.

The false findings follow patterns:

- **GPT on case 5.** 11 of its 28 false findings are here. It restates the gaps the PR's own note documents, such as no dependencies until TL-6 and CI skipping the sandbox tests, as defects.
- **GPT on #125.** It wants `QUESTION:` at the end of the message, but the platform reads it at the start.
- **Claude.** It reports an empty issue body printing `null`, but `gh` returns `""`.

Gemini made no false findings, but found little: 0 findings on 4 subjects, both passes.

**Noise across passes (GPT).** Of the 13 known defects GPT found at least once, it found 8 in all three passes, 2 in two and 3 in one. Its finding count on a subject moved by at most 3 between passes (case 4: 9, 7 and 6), and by at most 1 on 12 of the 14. Claude's 9 replays of case 4 found the `perl alarm` defect once, and the other two never.

### Cost and latency

| Per review | Claude (agent) | GPT | Gemini |
| --- | --- | --- | --- |
| Cost, mean | $0.082 (12 PRs, run log) | $0.042 on the first pass, $0.020 on repeat passes (OpenRouter shows the provider's prompt cache) | $0.21 (median $0.20, max $0.40) |
| Wall time | 24 s mean | 27 s mean, 43 s max | 208 s median, 506 s max |
| Tokens | n/a | 12.3k in, 1.8k out (median) | about 15k out, mostly reasoning |
| Format retries | n/a | 1 in 42 | 0 in 28 |

Each production review is a first pass, so GPT adds about $0.04 and 30 s to a PR, which is half the Claude review's cost. The whole comparison cost $6.55 on OpenRouter: $1.14 for GPT, $5.76 for Gemini and $0.41 for the pilot and failed probes. The Claude reviews were already recorded.

### What the numbers can't say

- **The graders are Claude models (Opus), and so is the reviewer that lost.** Blind grading against the code limits that bias, and any bias left would favour Claude's findings. One grading agent saw the first lines of the anonymisation key while listing files, and reported not using it.
- **The known defects mostly come from Claude-assisted fixes.** The rework commits are co-authored by Claude Opus, so the list is the defects a Claude-assisted owner found. That also favours Claude, and GPT still found more of them.
- **The PR side has one Claude review per PR.** The 18 replays of cases 4 and 5 are the only measure of Claude's spread. On the PRs, per-review rates are the fair comparison, not "found at least once".
- **The prompts differ.** Claude's PR reviews ran with the prompt and `rules.md` of their day, and the oldest lack severities. GPT and Gemini got today's.
- **Eight PRs, not 20.** Only 6 of the 12 PRs have known defects, and pr103 alone holds 8 of the 23 PR defects. Its result moves the PR totals most.

## Decision

**Keep it, as an advisory comment. The model is GPT-6.2 Sol, `openai/gpt-6.2-sol-20261117`.**

- **It finds real defects the Claude reviewer misses.** It found 9 of the 27 known defects that Claude never found, and Claude found none that GPT never found. Per review it found 2.8 times as many known defects on the factory PRs. Among them are three of pr103's eight defects and both of pr95's that anyone found.
- **It does not add many false findings.** 13% of its findings are false, against Claude's 23%, at the same number per review (0.67 against 0.63). What it does add is volume: about 2.6 minor points per review.
- **It is cheap and fast:** $0.04 and 27 s, under the Claude review's $0.08 and 24 s.
- **Gemini 4 Carbon is not the pick.** It costs five times as much, takes eight times as long and finds about as little as Claude per review (0.29). Its 0% false share is real, but it comes from saying little.

**It is not a merge-tier requirement, not yet.** 10 of GPT's 54 `blocking` findings were false, so "no blocking finding from either reviewer" would have held good PRs. That would cost a rework round or an owner override each time (#137). Revisit when the tier is built, with the live run log's `review-xf` rows and the owner's verdicts on its blocking findings as evidence. It does not send a PR back either: that is #91's loop, which reads only the factory App's review.

**What would make me drop it:** the owner finding its comments not worth reading on live PRs, measured as findings acted on over a month. Or a re-run of this comparison, after a change to the Claude review prompt, showing the gap closed.

## What was built

| Piece | Where |
| --- | --- |
| The prompt and the pinned model, as data (rule 5) | `factories/code/reviewers/cross-family/reviewer.md`: one `model:` line, then the prompt. It sees no tools and no checkout, so it is told to tie each finding to a line and to say what it assumes. `review()` appends the review agent's `cite-standards` skill and `standards/rules.md`, as `run-issue.sh` does for the review agent |
| The reviewer | `platform/crossreview/crossreview.ts`. It reads the PR and finds the issue from the `factory/issue-<n>-` branch. It takes the newest spec comment written by the owner, a member, a collaborator or the App, and reads the PR's diff from GitHub's API as text. It asks OpenRouter's chat completions API, runs `check-review` on the answer and asks again with the errors, at most 3 times. It posts a comment headed `<!-- factory:review:cross-family -->` |
| The run log | One `runs` row per review: `role = review-xf`, the pinned model, input and output tokens, OpenRouter's reported cost, wall time, `pr` and `review_findings`. `finishRun` gained a `reported` argument for a run with no Claude Code transcript. `head_sha` stays empty, so `rework` reads only the implement run's |
| The workflow | `.github/workflows/cross-review.yml`. It runs on `pull_request_target` for `opened`, `synchronize` and `reopened`, only for `factory/issue-*` branches from this repository. It uses the `factory` environment, which deploys from main only, and `actions/checkout` with no `ref`, so main's code |
| Kept out of the factory's own metrics | The dashboard's review pass rate and the meta agent's `review` metric skip `review-xf` rows. Otherwise GPT's 5 findings a review would read as the code factory's review failing, and send the meta agent after the Claude review prompt. Tested in `dashboard.test.ts` and `meta.test.ts` |
| Tests | `platform/crossreview/crossreview.test.ts`: the prompt matches the review agent's wording; a malformed review is retried with the errors and its costs add up; a review still malformed after 3 attempts, an HTTP error or no key fails the run; only trusted spec comments count. A guard test checks that the workflow has no `ref:`, no PR fetch and no checkout, and that no code path calls the reviews API or approves. `runlog.test.ts` checks the reported measurements reach the row |

**Run end to end:** `crossreview.ts JakobKrzyston/factory-platform 118`, with a `gh` shim that caught the comment POST and passed every read to the real `gh`. It found #116's spec among the trusted comments, read the PR's diff from the API (the PR endpoint, at the time), and produced 3 findings, 1 blocking, the real `base_output` defect. That took 1 attempt, cost $0.024 and took 18 s. It wrote the `review-xf` row: model, issue 116, PR 118, 5,789 and 1,203 tokens, $0.0239, 18 s, 3 findings, no `head_sha`. Since that run, the diff comes from `compare/<base>...<head sha>` rather than the PR endpoint, so a push mid-review cannot change what the comment names. A dry run cannot repeat on a merged PR, whose head is already in `main`. For #118's merge-base and head, that endpoint's diff is identical to `git diff <merge-base>...<head>`, `index` lines aside. The workflow itself first runs on the first factory PR after merge.

The repository's `OPENROUTER_API_KEY` is already in the `factory` environment, for the benchmark's decision judge (#130), so no new secret is needed. Its `.env.example` comment now names both uses. The diff and the spec go to OpenRouter and OpenAI. That is fine for this public repository, but a private target repository's owner would need to agree first.

## Reproducing

The scripts were throwaway and are not committed, as in #102. Each one is described here:

1. **Collect the inputs.**
   - The handed-off heads: `SELECT pr, head_sha FROM runs WHERE role = 'implement' AND NOT benchmark` on the production run log.
   - Each PR's diff: `git diff $(git merge-base <head> <merge commit>^1)...<head>`.
   - The newest `<!-- factory:spec -->` issue comment before the review, and the review the factory App posted.
   - The recorded case 4 and 5 reviews and their `prompt.md`, from `.runlog/runs/*/`.
2. **Run the reviewers.** For each subject, model and pass, call `review(model, systemPrompt(...), userPrompt(spec, "main", diff), rules)` from `platform/crossreview/crossreview.ts`. Cases 4 and 5 use the recorded `prompt.md` as the user message.
3. **Grade.** Shuffle and anonymise each subject's `## Findings` sections, then grade them blind against the known defects and the code at the head, with the labels above.
