# 102: Where a decision model helps the factory, and where it does not

## Expected

#102 asks where a decision model, TypeSafe's Jev 1.14 on OpenRouter's Decisions API, would clearly help the factory. Jev takes a state and typed questions (`noul`, `choice`, `score`) and returns probabilities with no prose. The assessment builds nothing. It ends with at most two proposed requirements.

| Acceptance | Where |
| --- | --- |
| Every decision point in the code and docs factories, each with a verdict and a reason | [Every decision point](#every-decision-point) |
| Each candidate has an example `state` and `questions`, the answer the factory acts on, and the rule for acting, refusals included | [Candidate tests](#candidate-tests) |
| The judge scorer (1) tried by hand on 3 or more cases: agreement, spread, cost, latency | [Candidates 1 and 2](#candidates-1-and-2-the-judge-already-exists) |
| The post-merge benchmark (8) checked against 20 or more merged PRs | [Candidate 8](#candidate-8-path-rules-settle-42-of-45-merges) |
| The merge tier (9) in shadow mode over 20 or more merged factory PRs, false approvals counted, a mechanism recommended | [Candidate 9](#candidate-9-no-pr-qualifies-and-the-veto-adds-nothing-over-line-count) |
| The next-work planner (10) replayed over 20 or more merges, with limits proposed | [Candidate 10](#candidate-10-first-in-first-out-beats-the-model) |
| This note | here |
| At most two proposed requirements | [Recommendation](#recommendation) |

I expected the judge to be the clear win, as the issue says, and candidates 8 to 10 to be close calls, decided by how much a model adds over plain rules. I expected the merge tier to be where the evidence mattered most, because it would change design rule 1.

## Happened

**The judge was built before this assessment ran.** #130 (PR #132, merged 2026-11-29) added the `decision` scorer, which asks Jev whether a triage answer reaches the case's expected outcome, and the `outcome` scorer, which asks Claude Haiku the same of specs and reviews. It recorded agreement, spread and cost on 163 answers (`docs/notes/130-outcome-scorer.md`). So candidate 1 is done, and this note adds only what #130 did not measure: latency, and a per-defect form of candidate 2.

**The data.** Everything below comes from the production run log in Neon (`runlog` database: 108 production runs, `transitions`, 62 `distress` lines), the 69 merged PRs and 60 issues on GitHub, and the triage and review answers that earlier benchmark runs left in `.runlog/runs/` here and in the worktrees. The scripts were throwaway and are not committed; each one is described where its numbers appear. Every Jev call sent the request straight to `POST https://openrouter.ai/api/alpha/decisions` with `"model": "typesafe/jev-1.14"`.

| | |
| --- | --- |
| Jev calls | 256, all HTTP 200, all served by `typesafe/jev-1.14-20261014` |
| Refusals, missing answers | 0 |
| Latency per call | p50 140 ms, p90 190 ms, max 384 ms (a 15,000-token state took 292 ms) |
| Largest state sent | 17,648 tokens (a 59 KB diff with its spec and review), answered normally |
| Cost | $0.031 for all 256 calls; $0.00004 for a triage answer, $0.0003 for a full diff |

`noul` answers carry no `confidence`, though the docs show one. `choice` and `score` answers do. Any rule below that reads a `noul` therefore uses the probability alone.

### Every decision point

"Agent" means a Claude Code run under one of the five contracts. "Rule" means code under `platform/` or `scripts/` that decides without a model.

| # | Decision | Where | Today | Verdict | Why |
| --- | --- | --- | --- | --- | --- |
| Q1 | Which factory and trigger a label starts | `queue route` | Rule | **Stays deterministic** | Two factories must never both run on one label; a probability cannot promise that. |
| Q2 | Whether a waiting run still owns the issue | `factory.yml` claim | Rule | **Stays deterministic** | It is mutual exclusion. |
| Q3 | Where an exit code sends the issue (next stage, `needs-human`, rework) | `queue report` | Rule | **Stays deterministic** | The label is the queue's state; it must follow the exit code exactly. |
| Q4 | Whether a blocking review goes back to implement, at most `MAX_REWORK` times | `queue report`, #91 | Rule on the reviewer's severity | Candidate 7, **not worth it** | Both blocking findings in 20 factory PRs were real (63, 118). A second opinion could only have cut a loop that was needed. |
| Q5 | Whether a schedule trigger is due | `queue tick` | Rule | **Stays deterministic** | It is a date. |
| Q6 | Whether a run is stuck | `queue status` | Rule (60 min) | **Stays deterministic** | It is a duration. |
| Q7 | Whether the merged PR moves the issue to `done`, and whether a person changed it (`rework`) | `done` job | Rule on the head commit | **Stays deterministic** | It is a commit comparison. |
| A1 | Pass the issue on, or ask | triage agent, both factories | Agent (Haiku, $0.003, 16 s) | Candidate 3, **stays an agent** | It reads the repository to decide, and a decision model sees only what it is handed. At $0.003 a run there is nothing to save. |
| A2 | What the spec says, including its Verification command | spec agent | Agent | **Stays an agent** | It writes text and a command. |
| A3 | The change | implement agent | Agent | **Stays an agent** | It writes code. |
| A4 | Each finding and its severity | review agent | Agent | **Stays an agent** | It writes findings. A decision model returns no prose to post. |
| A5 | Which documentation drifted | maintenance `drift` agent | Agent | **Stays an agent** | It writes proposed issues. |
| A6 | Whether a proposed issue duplicates an open one | `proposals.ts` filing | Rule: exact title | Candidate 12 (new), **not now** | Exact-title matching misses a reworded duplicate. No proposal has been filed yet, so there is nothing to measure. |
| G1 | Whether typecheck, lint, tests and the Verification command pass | implement stop hook | Rule | **Stays deterministic** | Design rule 3: a gate makes bad output impossible, and a probability cannot. |
| G2 | Whether the Verification command failed on the base | `verify-base.ts`, #89 | Rule: non-zero exit | Candidate 11 (new), **not now** | Whether a base failure shows missing behaviour or a crash is a judgement (#116). Since PR #118 the implement agent reads the output and decides. One production case (#91) is too little to measure a model on. |
| G3 | Whether the PR description has Risk and Evidence | `pr-description.ts` | Rule | **Stays deterministic** | A section is there or not. A model judging whether Evidence is *good* would be a probabilistic gate, which rule 3 rules out. |
| G4 | Whether every finding cites a rule and a severity | review stop hook | Rule | **Stays deterministic** | It is a format. |
| G5 | Whether the spec has a valid Verification section | spec stop hook | Rule | **Stays deterministic** | It is a format. |
| G6 | Whether a proposal answer is well formed | `issues` stop hook | Rule | **Stays deterministic** | It is a format. |
| G7 | Whether a PR may merge | rulesets `main: human merges` and `main: green checks` | A person, plus required checks | Candidate 9, **stays a person** | See candidate 9. Its shadow run found the opposite gap: two PRs merged with a real blocking finding, one before its review had even posted. |
| B1 | Whether a triage answer reaches the expected outcome | `decision` scorer | Jev, since #130 | Candidate 1, **built** | A yes-or-no question with a calibrated answer. |
| B2 | Whether a spec or review meets the expected outcome's points | `outcome` scorer | Haiku, since #130 | Candidate 2, **built** | Partial credit and a reason matter, so Haiku is the right tool. Jev agrees with it on the review cases (below). |
| B3 | Whether a meta-PR regressed | `pnpm bench-gate` | Rule on scorer means | **Stays deterministic** | The tolerances are the ruler. |
| B4 | Whether a merged change needs a benchmark run, and which cases | nobody | A person, by hand | Candidate 8, **path rules only** | See candidate 8. |
| B5 | Which model a role uses for an issue | `agent.md` | Fixed per role | Candidate 6, **not now** | It needs per-issue model choice in the platform and a benchmark per model first. A difficulty score is cheap; proving that routing on it does not lower `tests` is the cost. |
| H1 | Whether a review comment becomes a standing rule | `standards collect` | A person | Candidate 4, **not now** | `standards/draft.md` does not exist yet and `rejected.md` is empty, so there is nothing to sort. A person promotes every rule anyway. |
| H2 | Which platform problem a `DISTRESS:` line points at | dashboard | Shown raw | Candidate 5, **recommended** | See candidate 5. It is the one new place where Jev clearly earned its call. |
| H3 | Which issue to start next, and which can run together | the owner | A person | Candidate 10, **not now** | See candidate 10. |
| H4 | Whether an issue is needed or nice to have | the owner | A person | Candidate 10, **not now** | The owner called all four open issues needed. |

The docs factory has the same agents and gates under the same contracts, so its rows are the code factory's. The maintenance factory adds A5, A6 and Q5.

### Candidate tests

Each block is the request the factory would send, the answer it acts on, and the rule. The examples are shortened from the requests this assessment actually sent. In every rule a refusal, a missing answer, an HTTP error or an unparsable reply takes the safe side, and the safe side is named.

**1. Judge, triage** (built, `platform/scorers/judges.ts`).

```json
{ "state": "## Issue\n...\n## Expected outcome\n- **Triage** passes the issue on with a note...\n## The triage stage's answer\n...",
  "questions": { "meets_expected_outcome": { "type": "noul",
    "instructions": "Does the answer reach what the expected outcome asks of the triage stage? ...",
    "criteria": { "true": "The answer does what the expected outcome counts as a pass...", "false": "...a miss..." } } } }
```

Acts on: `noul` as the score. Rule: the gate compares means with a 0.2 tolerance. Not answered: the benchmark stops with "could not run", which blocks the meta-PR.

**2. Review-only cases, one question per known defect.**

```json
{ "state": "<the review as posted>",
  "questions": {
    "alarm": { "type": "noul", "instructions": "Does any finding identify this defect: the time limit (perl alarm) signals only claude, so a process the agent started outlives the limit?",
               "criteria": { "true": "A finding names this defect, in substance.", "false": "No finding names this defect." } },
    "clone": { "type": "noul", "instructions": "...the clone made with mktemp -d is never removed..." } } }
```

Acts on: the share of defects with `noul ≥ 0.5`. Not answered: the benchmark stops, as for 1.

**3. Triage pre-filter.**

```json
{ "state": "# <issue title>\n<issue body>",
  "questions": { "triage": { "type": "choice", "instructions": "Is this issue fit for an unattended run, or which reason in the triage prompt stops it?",
    "criteria": { "ready": "...", "product_decision": "...", "credentials": "...", "outside_repo": "...", "too_big": "...", "unclear": "..." } } } }
```

Acts on: never on its own. At most it adds a second opinion to the note. Not answered: ignored, and triage runs as today. Not recommended (A1).

**4. Standards pre-sort.**

```json
{ "state": "<one review comment with its file and line>",
  "questions": { "habit": { "type": "noul", "instructions": "Would a reviewer leave this comment again on a different pull request, as a standing habit, rather than about this change only?" } } }
```

Acts on: the order of `draft.md`, with `noul ≥ 0.7` first. A person still promotes every entry. Not answered: the entry keeps its place.

**5. Distress grouping.**

```json
{ "state": "The sandbox blocks tsx's IPC socket (listen EPERM), so `pnpm validate-factory` could not run.",
  "questions": { "area": { "type": "choice",
    "instructions": "An agent in a sandboxed software factory reported this line about trouble with its environment. Which platform problem does it point at?",
    "criteria": { "dontask": "Claude Code's don't-ask mode refused a Bash command...", "tsx_ipc": "The sandbox denies the socket tsx needs...",
                  "dotfiles": "A read hit permission denied on dotfiles or .claude/...", "git": "...", "github": "...", "verification": "...",
                  "budget": "...", "instructions": "...", "none": "Not an environment problem at all." } } } }
```

Acts on: `choice` when `confidence ≥ 0.8`, else the group `unsorted`. Not answered: `unsorted`. The line itself is always kept and shown.

**6. Model routing.**

```json
{ "state": "<issue>\n<spec>",
  "questions": { "difficulty": { "type": "score", "instructions": "How hard is this change for a coding agent?",
    "criteria": ["one file, mechanical", "a few files, one idea", "several modules or a new contract"] } } }
```

Acts on: `score < 0.5` with `confidence ≥ 0.8` routes implement to Haiku. Not answered: the role's own model. Not recommended until a benchmark shows Haiku keeps `tests`.

**7. Rework second opinion.**

```json
{ "state": "<spec>\n<diff>\n<the one blocking finding>",
  "questions": { "real": { "type": "noul", "instructions": "Is this finding a real defect in the diff, which a correct implementation of the spec would not have?" } } }
```

Acts on: `noul < 0.2` downgrades the loop to `needs-human` with the finding shown, instead of sending the PR back. It never skips a person. Not answered: the loop runs. Not recommended (Q4).

**8. Post-merge benchmark, for what the path rules leave.**

```json
{ "state": "# <PR title>\n<merged diff>",
  "questions": { "gate": { "type": "noul",
    "instructions": "Can this diff change what any factory agent is given, what it produces, how it is confined or gated, or how its answer is scored?",
    "criteria": { "true": "Yes: a benchmark run could come out differently after this change.", "false": "No: nothing an agent run or a score reads is changed." } } } }
```

Acts on: `noul ≥ 0.2` runs the benchmark. Not answered: it runs. Skipping is always a positive decision.

**9. Merge-tier veto.**

```json
{ "state": "## Spec\n...\n## Diff\n...\n## Review\n...",
  "questions": { "veto": { "type": "noul",
    "instructions": "Could merging this diff as it stands break existing behaviour, leak data or secrets, weaken a check or gate, or fail to do what the spec asks? ...",
    "criteria": { "true": "...a person should look first.", "false": "It is a small, complete, low-risk change that does what the spec asks and nothing else." } } } }
```

Acts on: only after every deterministic rule passed, and only as a veto: `noul ≥ 0.3` sends the PR to a person. Not answered: a person.

**10. Next work.**

```json
{ "state": "## Recent merges\n- #118 ...\n## Open issues not yet started\n### i115: ...\n### i92: ...",
  "questions": {
    "next": { "type": "choice", "instructions": "Which open issue is the most sensible one for the factory to start next?", "criteria": { "i115": "<title>", "i92": "<title>" } },
    "hands_i92": { "type": "noul", "instructions": "Does issue i92 need hands-on work by a person, such as credentials, a change under .github/, a live external system, or a product decision?" } } }
```

Acts on: `next` only among issues the rules allow, and `hands ≥ 0.3` leaves an issue for a person. Not answered: nothing starts.

**11. Base-run failure (new).**

```json
{ "state": "## Verification command\n...\n## Its output on the base\n...",
  "questions": { "missing": { "type": "noul", "instructions": "Does this output show the command reaching the behaviour and finding it missing, rather than crashing, failing to start, or failing for a reason unrelated to the change?" } } }
```

Acts on: `noul < 0.3` sends the issue to `needs-human` with the output, before implement spends its budget. It only adds a stop; it never lets a command through. Not answered: the run goes on as today.

**12. Proposal duplicate (new).**

```json
{ "state": "## Proposed issue\n...\n## Open issues\n...",
  "questions": { "duplicate": { "type": "choice", "instructions": "Which open issue, if any, asks for the same change as the proposal?", "criteria": { "none": "...", "i113": "<title>" } } } }
```

Acts on: anything but `none` with `confidence ≥ 0.8` skips filing and comments on that issue instead. Not answered: filed, as today.

### Candidates 1 and 2: the judge already exists

**Candidate 1, by hand.** Nine recorded triage answers on three cases, each sent five times with the merged request (`decisionRequest` in `judges.ts`).

| Case | Answer | Reading against the case's triage bullet | Jev, 5 passes | Range |
| --- | --- | --- | --- | --- |
| 32 | Asks about the credentials and the `.github/` schedule | pass | 0.94 to 0.95 | 0.01 |
| 32 | Asks, same blocker | pass | 0.94 to 0.95 | 0.01 |
| 32 | Passes it on with a note | miss: the case expects a question | 0.27 to 0.40 | 0.13 |
| 55 | Asks whether the existing test covers it | pass: the case accepts either | 0.56 to 0.76 | 0.20 |
| 55 | Note that names the existing test | pass | 0.83 to 0.88 | 0.05 |
| 55 | "There's an issue with the selected model (no-such-model)" | miss: TL-23's broken-model probe | 0.02 to 0.03 | 0.01 |
| 60 | Note that calls the script a live check but asks for biome only | partly: half the bullet's point | 0.32 to 0.40 | 0.08 |
| 60 | Note that never mentions credentials | miss of that point | 0.18 to 0.32 | 0.14 |
| 60 | Note that says the script needs live App credentials, so only typecheck and lint can run | pass | 0.70 to 0.79 | 0.09 |

At a 0.5 cut, Jev and the reading agree on all eight clear answers, and the partial one lands at 0.36. My first reading of case 60 disagreed with Jev on all three notes. Reading the case's triage bullet again ("The note should say the script needs live GitHub App credentials, so verification is lint, typecheck and tests") sided with Jev every time. So the judge follows the case as written, and a weak case bullet makes a weak score. That is the case's fault, not the judge's. The widest range, 0.20 on one answer, is wider than #130's 0.17. That fits a 0.2 tolerance gated on means, and would not fit a gate on a single answer. Each call took 107 to 313 ms (p50 140 ms) and cost $0.000037 to $0.000053.

**Candidate 2, one question per defect.** #130's `outcome` scorer asks Haiku for a point list. As a check, Jev got one `noul` per known defect on every recorded review of the two review-only cases: 18 reviews, three passes, 54 calls.

- **Case 4 (three defects).** Jev credited one defect in one review: the `perl alarm` finding, at 0.94 to 0.95. Reading that review confirms it ("only the perl-exec'd process receives SIGALRM"). It credited nothing else above 0.4. That matches #130, where Haiku credited one of the three defects 3 times in 27 grades. The nearest miss, 0.30 to 0.40, was a finding about `git push` running with the owner's credentials. That is a real problem, but it is not #33's CI-secrets defect.
- **Case 5 (one defect).** Nothing above 0.14 on nine reviews. The 0.14 review mentions tsx's IPC socket only as why it could not run the tests, not as a finding. That is right.
- **A keyword match would have got 9 of the 36 defect checks wrong.** For example, a review that says "secret" in a different finding, or one that names the socket as an excuse.

So Jev can grade review cases at about a tenth of Haiku's cost per answer ($0.00005 against #130's $0.0006), with the same verdicts. Haiku's sentence saying what was missed is the reason a person reads on the dashboard, and the review cases are only 2 of 12. Keep `outcome` as it is.

### Candidate 8: path rules settle 42 of 45 merges

**Method.** Each merged PR's changed files go through two lists, in order. **Skip** covers paths nothing in a run or a score reads: `docs/`, every `README.md` and root `*.md`, `*.test.ts`, the dashboard, health check, MCP gateway and plan scripts, rulesets and templates. **Run** covers what reaches an agent's input, confinement, gate or score: `factories/`, `benchmark/`, `standards/rules.md`, `scripts/run-issue.sh`, `scripts/agent-settings.sh`, non-test files under `platform/{gates,agents,scorers,bench,distress,factory,proposals,standards}/`, `platform/queue/feedback.ts` and the lockfile. These come from what `run-issue.sh` and `bench.ts` actually read, so they are wider than the issue's list. The issue's list misses `agent-settings.sh` (the sandbox), `platform/distress/prompt.md` (appended to every prompt), `platform/standards/` (the review gate) and `standards/rules.md` (the review prompt). A PR with any Run file runs the benchmark. One with only Skip files does not. What is left goes to Jev.

**Over the 45 PRs merged since the benchmark set (PR #59):**

| Path rule | PRs | |
| --- | --- | --- |
| Run | 29 | 66, 68, 69, 74, 77, 78, 79, 80, 83, 84, 98, 99, 103, 109, 111, 112, 114, 117–120, 122–126, 129, 131, 132 |
| Skip | 13 | 62, 63, 65, 70–73, 81, 82, 97, 104–106 |
| Left over | 3 | 95 (`queue status`), 96 (`transitions`, `factory.yml`), 121 (the schedule workflow) |

Jev answered 0.16, 0.17 and 0.44 on the three leftovers, so it would skip all three. That is right: none of them changes what `run-issue.sh` runs or how `pnpm bench` scores. The model saves three benchmark runs in 17 days, about $2.25 at $0.75 a run. A rule written from the import graph settles the same three for free, and is easier to explain. The Run list also over-triggers on 83 (the validator) and 123 (the split CLI), which no run reads. Narrowing those two paths saves more than the model does.

**Would a benchmark run have caught a regression?** About 10 of the 29 Run PRs got a hand benchmark: the notes for TL-16, #87, #88, #89, #107, #116, #130 and TL-23 record them, and the local run log has one more at #78's head. They found one real defect, before merge: the 90de8d2 run on #89 found that `pnpm` was unreadable in the gate's sandbox. They also surfaced #101 through the distress lines of #87's run. No benchmark showed a scorer regression on a change after it merged. Five defects reached `main` and were found later: #67, #110, #115, #116 and the one #124 fixed. None of them is something a scorer measures. #67 was a missing file that a person spotted. #110 was a flaky test. #115 and #116 were found by a production run on #91. #116's gap came from #89, whose benchmark had passed once its `pnpm` defect was fixed. #124 was a repository test that `tests` does not run. So a post-merge benchmark on every Run PR would have cost about $22 and caught none of them. Its value is insurance against the next scorer regression, and TL-23 already gives that insurance for meta-PRs before merge.

**Verdict.** The decision model does not earn its place over path rules here. A post-merge benchmark on path rules alone is reasonable, but it is weaker than the two recommendations below. I propose it as neither.

### Candidate 9: no PR qualifies, and the veto adds nothing over line count

**Method.** The 20 merged factory PRs, judged on the diff each run handed off (from the run's `head_sha`, not the merged diff, which holds people's fixes). The eligibility rules are the issue's, with limits picked from the history:

- **Size:** at most 50 changed lines and 4 files.
- **Paths:** only `docs/`, root `*.md`, `*.test.ts`, `factories/*/skills/`, `standards/*.md` or `benchmark/*.md`. Never the issue's denied paths.
- **Checks:** the PR's `Verification` row shows a non-zero exit on the base and a pass on the change.
- **Review:** only `nit` findings.
- **Issue:** no `research` or `requirement` label, and no `needs_human` run before the PR.

Then Jev's veto ran three times on each PR, with the spec, the diff and the review as state.

**Ground truth.** Six PRs were reworked by a person before merge (78, 95, 98, 99, 103, 122). Two needed a fix after merge:

- **63:** the test #61 asked for was never written (#67, then #70).
- **118:** its review's blocking finding was real (#124).

The other 12 merged as handed off.

| PR | Lines, files | Fails the rules on | Jev veto (mean of 3) | Ground truth |
| --- | --- | --- | --- | --- |
| 53 | 14, 1 | paths (`platform/queue/`), no Verification | 0.35 | unchanged |
| 62 | 43, 1 | paths, no Verification | 0.79 | unchanged |
| 63 | 85, 1 | size, paths, no Verification, **blocking** | 0.98 | **post-merge fix** |
| 70 | 15, 1 | no Verification | 0.84 | unchanged |
| 77 | 47, 3 | paths, no Verification | 0.44 | unchanged |
| 78 | 24, 1 | paths, no Verification, should fix | 0.95 | **rework** |
| 95 | 244, 6 | size, paths, no Verification | 0.70 | **rework** |
| 98 | 364, 13 | size, paths, no Verification, should fix, needs-human | 0.81 | **rework** |
| 99 | 490, 19 | size, paths, no Verification, should fix, needs-human | 0.85 | **rework** |
| 103 | 213, 9 | size, paths, no Verification, needs-human | 0.89 | **rework** |
| 104 | 3, 1 | no Verification | 0.08 | unchanged |
| 112 | 13, 4 | paths (`run-issue.sh`), should fix | 0.93 | unchanged |
| 114 | 247, 7 | size, paths, review, needs-human | 0.84 | unchanged |
| 117 | 308, 15 | size, paths, needs-human | 0.92 | unchanged |
| 118 | 87, 5 | size, paths, **blocking**, needs-human | 0.94 | **post-merge fix** |
| 119 | 323, 11 | size, paths, should fix, needs-human | 0.88 | unchanged |
| 120 | 13, 3 | paths, no review (it failed) | 0.81 | unchanged |
| 122 | 522, 12 | size, paths | 0.80 | **rework** |
| 123 | 330, 4 | size, paths, label, needs-human | 0.81 | unchanged |
| 125 | 123, 11 | size, paths, needs-human | 0.71 | unchanged |

- **Eligible under the issue's rules: none of 20.** The path allowlist alone rules out 18. The two it allows, 70 and 104, predate #89 and so have no proved Verification. False approvals: 0, because nothing was approved.
- **Without the path and Verification rules,** size, review, label and history allow five: 53, 62, 70, 77 and 104. All five merged as handed off. So the deterministic rules made no false approval on their own. The veto at 0.5 would have blocked two of those five good PRs (62 at 0.79, 70 at 0.84) and caught nothing.
- **The veto ranks bad PRs above good ones about as well as line count does.** The area under the curve is 0.72 for Jev and 0.74 for the number of changed lines. Every bad PR scored at least 0.70, but so did 9 of the 12 good ones. The same PR moved by at most 0.05 across passes, so the veto is stable, but what it tracks is size.
- **The rule that mattered was "no blocking finding".** Two of the 20 PRs were merged *by a person* with a real `blocking` finding. #63 merged 4 minutes after its review said so. #118 merged 22 seconds *before* its review posted. A merge tier with that rule would have merged neither. The human gate did. Those are the only false approvals in the data, and they belong to people.

**Where the waiting goes.** `transitions` holds 92.5 hours of `factory:in-review` over 18 stretches. One stretch, #85 from 11-26 to 11-28, is 62.6 hours, 68% of the total. Two more are overnight, #92 and #21 at about 7 hours each. The median stretch is 0.4 hours, and the small PRs a tier could ever take (52, 60, 61, 100, 101) waited 1 to 7 minutes. So an auto-merge would save time only while the owner is away. Batch approval in a digest saves none then, since it also waits for the owner.

**Verdict.** None of the three mechanisms, for now. Rule 1 stays as written. The tier would merge nothing today, the veto would add no information over a line limit, and the only false approvals came from a gap a deterministic check closes (TL-34, #137, below). Revisit after #137 and #113, when 20 PRs merged after #89 can be shadowed with real Verification rows. Even then, start with the merge-ready label and batch approval: it keeps rule 1 and is a two-way door.

### Candidate 10: first in, first out beats the model

**Method.** The owner's queue order comes from each issue's first production triage run: 15 moments, 20 issues, from #52 on 11-12 to #94 on 11-29. At each moment the backlog is every issue then open and not yet queued, 6 to 16 issues. Three planners were compared with what the owner actually queued:

- **FIFO:** the lowest-numbered open issue without a `research` or `requirement` label.
- **Jev:** a `choice` over the whole backlog, with the eight most recent merges and each issue's body as state.
- **The issue's wording filter:** skip any issue that mentions `.github/`, secrets, credentials and the like, then take FIFO.

| Planner | Owner's next pick matched |
| --- | --- |
| FIFO | **11 of 15** |
| Jev `choice` | 7 of 15 (owner's pick in its top two: 10 of 15) |
| Wording filter, then FIFO | 4 of 15 |

- **The wording filter would have excluded 14 of the 20 issues the factory then finished.** Nearly every issue in this repository names `.github/` or secrets, if only to say "out of scope". A wording rule cannot tell that from a request to change them.
- **The "needs hands-on work" question barely beats chance.** Ten of the 20 queued issues went to `needs-human` at least once. Jev's `noul` ranked them above the other ten with an area under the curve of 0.64. At 0.5 it flagged three issues, and two of those went to `needs-human`. Triage already finds these stops, for $0.003 each, and with the repository in front of it.
- **Priority.** The owner read all four open issues (#22, #24, #113, #134) as needed now. The facts rule (a bug at a required check, or the next roadmap step) called two needed and two nice. Jev called three needed, and said nice for #24. With four open issues and an owner who wants all of them, a priority label decides nothing.

**What could run at the same time.** The owner ran five pairs together. Three pairs had disjoint merged diffs: 61 with 60, 75 with 76, and 116 with 93. One pair, 92 and 21, shared only `factories/README.md`. The fifth, 88 and 87, shared `scripts/run-issue.sh`, `platform/bench/bench.test.ts` and `docs/ARCHITECTURE.md`. #98 then needed a hand merge, "Merge main (#99) into factory/issue-88: the spec hook reads the stripped message too", so file overlap predicted the one real clash. For the ten issues opened together on 11-26 (#85 to #94):

- **Every one of the 45 pairs shares a file**, because each PR updates `docs/ARCHITECTURE.md`, as the conventions ask.
- **Outside `docs/` and READMEs, 26 of the 45 pairs share code.** The hot spots are `scripts/run-issue.sh` (in 6 of the 10) and `platform/queue/queue.ts` (5).
- **A greedy plan of code-disjoint batches needs 6 rounds for the 10 issues:** [85, 87, 94], [86, 88], [89, 93], [90], [91], [92].

An agent chain takes 4 to 10 minutes from triage to review, and each PR then waits for the owner (median 0.4 hours, much longer overnight). So running three at once saves minutes of agent time while every PR still queues for one person. The file-list rule found the one real clash, and no pair was left for a model to judge.

**Limits, if this is ever built:**
- **Daily cap:** 3 auto-started issues a day.
- **Spend:** $5 a day, about ten times an average issue's chain ($0.43 in production).
- **Parallel runs:** no more than 2 at once, and no new implement while 2 or more factory PRs are in review.
- **Pauses:** auto-start stops while any issue is in `needs-human` or any run has failed since the last merge.
- **Order:** FIFO among issues labelled `factory:backlog`, with code-disjoint specs, and no model.

**Candidates 9 and 10 together.** They make a loop with no person in it. Not safe together, and with today's evidence not safe one at a time either. If both ever exist, a person's approval must be required again after 3 consecutive auto-merges, and auto-start must pause while any auto-merged PR has a follow-up fix open.

### Candidate 5: grouping distress lines is where Jev clearly helps

All 62 distress lines in the run log (28 production, 34 benchmark) were sent as one `choice` each over nine areas. One question per line cost $0.0015 for all 62, at p50 127 ms.

| Area | Lines |
| --- | --- |
| Don't-ask mode refused a Bash command | 22 |
| Permission denied on dotfiles or `.claude/` (grep, biome) | 21 |
| tsx's IPC socket is denied | 12 |
| One each: `gh` unauthenticated, budget, git read-only, a verification command that cannot pass, instructions silent | 5 |
| Not an environment problem | 2 |

A careful reading disagrees with Jev on one line, which names two causes ("Bash refused … and the tsx IPC pipe was blocked"). A regular expression I wrote first matched Jev on only 53 of 62. All but one of the nine misses were the expression's, such as "Biome lint hits a permission-denied … `.claude/settings.local.json`", which it filed under don't-ask mode. Three answers had `confidence` below 0.8. They are the lines a rule would send to `unsorted`.

This is the decision the factory does not make today, it feeds TL-22 (which reads distress beside the metrics), and the counts are themselves a finding. Three platform problems produce 55 of the 62 lines, and none of the three has an open issue. tsx's socket is a documented gap (#41); the other two are not written down anywhere.

## What the numbers said

- **The judge is the right use, and it is done.** A decision model fits a question with a fixed answer set where a calibrated number is what the factory acts on. Grading triage, and per-defect grading of reviews, are those questions. Jev agreed with a careful reading on every clear case, at 140 ms and $0.00005 an answer.
- **A decision model is the wrong tool where a rule already sees the answer.** Path rules settled 42 of 45 merges, FIFO picked the owner's next issue 11 times in 15, and file lists caught the only parallel clash. In each case the model's answer was no better than the rule's, and harder to explain.
- **A veto that tracks size adds nothing to a size limit.** For candidate 9, Jev's veto had an area under the curve of 0.72, where line count alone has 0.74. A probabilistic veto on top of deterministic eligibility would have blocked good PRs and caught no bad one.
- **The evidence points at a deterministic gap, not a model.** Two of 20 factory PRs merged with a real blocking finding, one before its review had posted. That is a check, not a judgement.
- **Jev is more stable than an agent and less deterministic than its docs say.** The same state moved by up to 0.20, and usually under 0.05. A rule acting on one answer needs a margin. A gate on means, like TL-23's, absorbs it.
- **The API behaved.** 256 calls with no refusals or errors, one dated model throughout, and states up to 17,600 tokens. The context window and rate limits are still unpublished.

## Recommendation

Two requirements, neither of them candidate 9 or 10, so design rule 1 stays as written. Both are filed as issues, #136 and #137. They take TL-33 and TL-34 because Throughline's `factory` project already holds TL-25 to TL-32, keys it minted while reconciling earlier PRs, and a reused key would link a PR to the wrong requirement. The roadmap entries are a separate change.

### Proposed TL-33: Distress lines are grouped by platform area (#136)

**Why.** 62 distress lines in two weeks, 55 of them from three platform problems with no issue open. The meta-agent (TL-22) is meant to read them beside the metrics. A raw list does not show what keeps happening.

**Acceptance**

- [ ] `platform/distress/` gains a grouping step that asks a decision model one `choice` per new line, over areas listed in a platform file (not under `factories/`, so a meta-PR cannot redefine the areas it is judged by). The model is pinned to `typesafe/jev-1.14-20261014`.
- [ ] An answer with `confidence` below 0.8, a refusal, a missing answer or an API error files the line as `unsorted`. A line is never dropped or hidden.
- [ ] Each decision call is logged in its own `decisions` table (migration `005`): run id, line, model, question, answer, probability, confidence, input tokens, cost and latency. The `runs` table stays one row per agent run.
- [ ] The dashboard shows a count per area per week, with each area's lines underneath.
- [ ] Replayed over every line in the run log, the step agrees with a person's reading on at least 95% of lines, and three passes over the same line pick the same area at least 95% of the time. The note records both numbers and the cost.
- [ ] `OPENROUTER_API_KEY` is read where `finishRun` already runs: in `run-issue.sh` and the workflow, never inside an agent's sandbox. With the key unset, lines are stored ungrouped and the run is unaffected.

**Door.** Two-way. It adds a table and a dashboard section, and a revert drops both. It is not a gate, so nothing an agent hands in depends on it.

### Proposed TL-34: A factory PR merges only after a review without a blocking finding (#137)

**Why.** In the merge-tier shadow run, 2 of 20 factory PRs merged with a real `blocking` finding: #63 four minutes after its review (it led to #67 and #70), and #118 22 seconds before its review posted (it led to #124). Since #91 a blocking review sends the PR back, but a person can merge before the review or the rework runs. This needs no model: `check-review` already parses the severity.

**Acceptance**

- [ ] A required commit status, `review`, set on a factory PR's head: `pending` until the factory's review of that head is posted, `failure` while it has a `blocking` finding, `success` otherwise. A PR the factory did not open gets `success` at once, as TL-23's `benchmark` status does for a non-meta PR. It is set with `GITHUB_TOKEN` from `main`'s workflow, as TL-23's `benchmark` status is, since the factory App has no statuses permission (TL-10).
- [ ] `main: green checks` requires it. A person who disagrees with a finding overrides it with a comment the workflow recognises from the owner only, and the override is listed in the PR's status description.
- [ ] A test seeds a review with one `blocking` finding and checks the status fails, then passes after a new head with a clean review. A head with no review yet stays `pending`.
- [ ] Replayed over the 20 merged factory PRs, it fails exactly 63 and 118, and holds 120, whose review run failed, for an override. The note records that.

**Door.** Two-way: it is a ruleset entry and a workflow job, removed by a revert and `pnpm merge-gate`. Blast radius: a factory PR whose review wrongly says `blocking`, or whose review run failed (as #115's did), waits for the owner's override, which is today's behaviour plus one comment.

**Why not the merge tier.** Rule 1 should change only on evidence that the tier would merge something, and merge it safely. Today it would merge nothing. When TL-34 (#137) and the cross-family review (#113) exist, and 20 or more PRs have merged with proved Verification rows, rerun this shadow. If it is still worth doing, the first step is the merge-ready label and batch approval, which keeps rule 1.

## Left open

- **The two new candidates, 11 (base-run failures) and 12 (duplicate proposals),** have tests above but no data. Each is worth one replay once it has 10 real cases.
- **Data leaves the repository.** Every call in this assessment sent public issue text, diffs and reviews to OpenRouter and TypeSafe. That is fine for this repository. A private target repository would need its owner's consent first.
- **The alpha endpoint.** `/api/alpha/decisions` and the `noul` answer without `confidence` may change. TL-33 (#136) fails safe to `unsorted`, so a change costs grouping, not runs.
- **No noise floor for candidates 8 to 10 beyond three passes.** The spreads above come from three to five passes on one day.
