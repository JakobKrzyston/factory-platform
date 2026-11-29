# Queue

The factory's work queue is GitHub issue labels. An issue's one `factory:*` label is its state, so every transition is a label change in the issue's timeline, made by the factory App.

Some labels start an agent (TL-7): each factory's triggers, `factories/<name>/triggers/` (TL-17). The code factory has four, below; the docs factory has four more, `factory:docs`, `factory:docs-spec`, `factory:docs-implement` and `factory:docs-review`, in the same chain (TL-19). Adding the label starts that role; while it works the issue is `in-progress`; when it succeeds the factory adds the next label, which starts the next role:

```
 human adds
factory:ready ──triage──▶ factory:spec ──spec──▶ factory:implement ──implement──▶ factory:review ──review──▶ factory:in-review ──▶ factory:done
                  │                       │                            │                            │        a human reviews       PR merged,
                  └───────────────────────┴────────────┬───────────────┴────────────────────────────┘        and merges            issue closed
                                                       ▼
                                              factory:needs-human   question, failure, timeout, or a PR missing its risk or
                                                                    evidence, with a comment saying which; a human answers or
                                                                    fixes it and re-adds the label of the role that stopped

 rework: a review with `blocking` findings (exit 5) sends the issue back,
 factory:review ──blocking, at most MAX_REWORK = 2 times per issue──▶ factory:implement
 (the third blocking review goes to factory:needs-human instead)
```

The review agent marks each finding `blocking`, `should fix` or `nit`. When `scripts/run-issue.sh` posts a review with at least one `blocking` finding it exits 5, printing the pull request's URL and then the number of blocking findings. `queue report` then moves the issue to the review trigger's `rework` label (`factory:implement`; `factories/README.md`) with a comment that starts with the line `<!-- factory:rework -->` and says which round it is, and the implement run that follows continues the same pull request (#90). `MAX_REWORK` is in `queue.ts`, not in the definition, so a factory cannot raise it. `queue report` counts the rounds so far as the issue's comments that start with the marker and were written by a Bot, so the count lives in the issue's timeline and a person cannot forge it. Once `MAX_REWORK` rounds are used, or when the trigger has no `rework`, the issue goes to `needs-human` with a comment linking the pull request: a person fixes it, merges it, or adds `factory:implement` for another round. A review with only `should fix` and `nit` findings, or none, goes to `in-review` as before. A replay (`REPLAY`) exits 0, so the benchmark does not loop.

The chain is the code factory's triggers: each `trigger.yaml` names its label, its agent and the label its success moves to (`factories/README.md`). Each role's definition is `factories/code/agents/<role>/agent.md`. The queue itself knows only the states every factory shares, `STATES` in `queue.ts`: `in-progress`, `in-review`, `needs-human`, `proposed` and `done`. `factory:proposed` is the label on an issue an `issues` agent proposed ("Proposed by a factory agent. A person adds factory:ready to queue it."); it starts no agent and nothing moves an issue out of it but a person adding `factory:ready`. `platform/factory/` refuses a factory whose chain does not end at `in-review`.

`.github/workflows/factory.yml` runs on every `issues` event:

- **Any `factory:*` label added**: the `route` job runs `queue route`, which finds the factory listing this repository and its trigger on that label. A label that is no trigger's, such as the `in-progress` the App adds itself, stops there. Otherwise, for the code factory **`factory:ready`, `factory:spec`, `factory:implement` or `factory:review`**, the `run` job claims the issue (that label to `in-progress`), prepares the runner, and runs `scripts/run-issue.sh <agent>` on it. `queue report` then words what happened and moves the issue. On success it posts the trigger's `comment.md` and then moves the issue to the trigger's `next`: the triage note before `spec`, the spec (headed `<!-- factory:spec -->`) before `implement`, a link to the draft PR before `review`, and a pointer to the review before `in-review`. The comment goes first so it is on the issue before the role that reads it starts. Otherwise the issue moves to `needs-human` with a comment. A PR whose description still lacks its risk or evidence after the stop hook gave up refusing it (TL-8, `factories/code/skills/pr-description/SKILL.md`) also goes to `needs-human` instead of `review`, with a comment listing what is missing, so the reviewer never runs on a PR a person must fix first. The person fills the description in, then adds `factory:review` or merges. A run that times out, is cancelled or whose runner cannot be set up also ends at `needs-human`. The script writes the run's row in the run log (TL-12, `platform/runlog/README.md`). The run's settings, transcript and `run.json` are uploaded as an artifact named after the issue and the role.
- **`factory:implement` added while a factory pull request is open** (#90): the run continues that pull request instead of starting over. "Open" means the issue's newest open `factory/issue-<n>-...` PR from this repository. The agent starts from the PR's head, its prompt gains a "Review feedback to address" section (the review agent's newest `## Findings` comment, plus every review, inline comment and conversation comment from the owner, members and collaborators written after the head commit), and the run pushes a new commit to the same branch without forcing, opens no second PR and replaces the PR's description. The PR's draft or ready state is left alone. The same refusals apply: no push if the checks failed, if `.github/` changed, if nothing changed, or if the issue was closed. To start fresh instead, close the pull request before adding the label. Nothing sends a PR back automatically: a person adds the label.
- **Issue in any factory state closed as completed**: the factory's PR says `Closes #N`, so merging it does this, whether or not the review agent has finished, and from `needs-human` after a person filled in an incomplete description. The `done` job moves the issue to `done` only if the factory's PR (a `factory/issue-<n>-...` branch of this repository) is what merged; an issue a human closed without one keeps its label. It also records on the issue's runs whether a human changed the PR before merging (`rework`), and how long the issue waited in each state (`queue dwell`).

A closed issue moves only to `done`. A run that ends after a human closed the issue still posts its comment but leaves the label alone, and implement opens no PR for an issue closed during its run.

`needs-human` is a state, not a failure. When the agent cannot go on without a person's decision, it ends its run with `QUESTION:` and the question. The quality gate's stop hook (TL-5) lets that stop through without running the checks. `run-issue.sh` then exits 3, and the workflow posts the question as a comment. To answer, reply on the issue and add the label of the role that asked again, or `factory:ready` to start over. When an answer to implement changes the spec, add `factory:spec` instead: the reviewer judges the diff against the spec alone, so the spec has to carry the answer. The next run's prompt includes comments from the owner, members and collaborators, the people who can add labels, and from the factory App itself, so the question sits beside its answer, and the implementer sees the triage note and the spec. The reviewer sees none of them: its prompt is the latest spec comment and the PR's diff. Nobody else's comments reach the agent. The issue body does, whoever wrote it, so it is treated as untrusted and the run's confinement is what makes that safe.

## One run per issue

The `run` job's concurrency group is the issue number, and the group does not cancel a run in progress. GitHub lets at most one job in the group run at a time; another waits. The next role's run starts while the previous one is still uploading its artifact, and waits there. When a waiting run starts, it claims the issue only if the issue is still open and still carries the label that started it. The first run removed that label, so a duplicate stops without doing anything.

## Secrets

The workflow's secrets are in a GitHub environment called `factory` that deploys from `main` only. A workflow running a factory branch's code, such as CI on the agent's PR, cannot read them even if it names the environment (#33). The agent itself never holds them: `run-issue.sh` gives it only `PATH` and `HOME`, and Claude Code's sandbox gives Bash its own process namespace, so it cannot read the script's environment either. The script's own git commands do run with the App token, so the clone's git metadata is kept outside the clone, where the agent cannot write: it cannot commit, or plant a hook or config that those commands would run.

## Setting up a repository

```sh
pnpm queue setup <owner/repo>            # the state labels, the trigger labels of every factory serving the repository, and the factory environment; needs gh signed in as an admin; rerun when STATES or a trigger changes
gh secret set ANTHROPIC_API_KEY --env factory --repo <owner/repo>
gh secret set FACTORY_APP_PRIVATE_KEY --env factory --repo <owner/repo> < factory-app.pem
gh variable set FACTORY_APP_ID --env factory --repo <owner/repo> --body <app-id>
gh secret set DATABASE_URL --env factory --repo <owner/repo>      # the run log's Neon connection string
```

Without `DATABASE_URL` the run log is a SQLite file on the runner, uploaded with the run's artifact and in no shared table.

The factory App (TL-10) must be installed on the repository with read-write Contents, Issues and Pull requests.

## Waiting time

```sh
pnpm queue dwell <owner/repo> <issue>   # one issue's stretches in each factory:* label, into the run log's transitions table
pnpm queue dwell <owner/repo> --all     # the same for every issue closed as completed with a factory:* label, for a backfill
```

The workflow's `done` job runs the first form when an issue closes, and `--all` picks the same issues that job runs on. It reads the issue's `labeled` and `unlabeled` events, ignores labels that do not start with `factory:`, and writes one row per stretch the issue carried each label (`platform/runlog/README.md`). Running it twice writes the same rows. GitHub's events API is eventually consistent, and the `done` job reads it seconds after moving the issue to `done`, so the command rereads the events for up to 30 seconds until they end with the labels the issue carries now. If they still don't match, it fails rather than writing a wrong row, and rerunning the job fixes it. It needs `gh` signed in, and `DATABASE_URL` for the cloud run log; `pnpm queue` reads `.env.local` if it is there.

`pnpm queue route <owner/repo> <label>`, `pnpm queue claim <owner/repo> <issue> <label>`, `pnpm queue report <owner/repo> <issue> <factory> <trigger> <exit-code> <output-file> <run-url>`, `pnpm queue set <owner/repo> <issue> <label> [comment.md]`, `pnpm queue done <owner/repo> <issue>` and `pnpm queue dwell <owner/repo> <issue>` are what the workflow calls. Labels are given whole, e.g. `factory:needs-human`. Run by hand with `gh` signed in, they move an issue the same way.

`pnpm queue tick <owner/repo> [--date YYYY-MM-DD]` runs the factories' schedule triggers. For each trigger of a factory listing the repository that fires on the date (UTC, today by default; every `day` trigger, and `week` triggers on a Monday) it creates an issue titled `<title> (<date>)` with the body from `issue.md`, then adds the trigger's label in a separate call, which starts that label trigger's agent. A trigger whose `title` is the start of an open issue's title is skipped, so a loop whose last issue is still open does not pile up. It prints one line per schedule trigger: `created` with the issue's URL, or `skipped` with why. A date that is not a real `YYYY-MM-DD` exits 2. The workflow that calls it must put the factory App's token in `GH_TOKEN`, not `GITHUB_TOKEN`: events caused by `GITHUB_TOKEN` start no workflow, so the label would start nothing. `.github/workflows/factory-schedule.yml` calls it once a day (06:41 UTC) and on demand (`workflow_dispatch`), with the App's token and one tick at a time, so two ticks cannot both open a trigger's issue.

`pnpm queue status <owner/repo> [--markdown]` is for the owner, not the factory's workflow; the digest below posts it for them. It lists the open work waiting on a person, oldest first, each section omitted when empty: **Needs you** (`factory:needs-human`, with the first line of the App's newest comment), **Merge-ready** (`factory:in-review` whose newest open factory pull request carries the `merge-ready` label), **Waiting for merge** (the other `factory:in-review` issues, with the newest open factory pull request or `no open pull request`) and **Stuck** (`factory:in-progress` for more than 60 minutes, so a run that died without reporting). It prints `Nothing is waiting on you.` when all are empty. `--markdown` prints headings and linked list items. It is read-only (GET requests only, nothing written to GitHub or the run log) and exits 0 whatever it finds; it exits non-zero only when `gh` cannot read GitHub. For a question, the line shown is the question the agent asked. The App's login is `FACTORY_BOT` when set, otherwise any comment author ending in `[bot]`.

## The owner's digest

The owner does not have to run `queue status`: the digest sends it to them (#142). `.github/workflows/digest.yml` runs `pnpm queue digest <owner/repo>` every hour from 12:23 to 03:23 UTC (07:23 to 22:23 in New York in winter), with the App's token from the `factory` environment. What arrives overnight, such as runs the 06:41 tick starts, is posted at 12:23.

It appears in one open issue titled **Waiting on you**, opened by the App the first time the digest runs, and again if someone closes it. Pin it once by hand to keep it at the top of the issue list. Its body is always the current `queue status --markdown`, rewritten when an age or the list changes; an edit sends no notification. The digest **comments** on the issue only when it shows something the previous body did not: an issue that entered `needs-human` or `in-review`, a run that became stuck, a pull request that became `merge-ready`, or an issue that moved between those or left and came back. The comment starts `New since the last digest:` with the issue numbers, followed by the whole digest. An issue leaving the lists, which a person did, posts nothing, and an hour with nothing new posts nothing. GitHub notifies the issue's subscribers of each comment, and the owner is subscribed by watching the repository or by subscribing on the issue once.

The body ends with a hidden `<!-- factory:digest ... -->` block listing what it showed, one line per issue with its section and when it entered its state; that list is what the next run compares against. An edit by hand that removes the block makes the next run treat every issue as new.

`queue digest` reads the queue with the same GET requests as `queue status` and writes only the tracking issue: it creates it, edits its body, or comments on it. The App's token is asked for issues write and pull requests read and nothing else. `--dry-run` prints what it would write (`would create`, `would update`, `would comment`, then the body and the comment) and writes nothing; a manual run of the workflow (`workflow_dispatch`) is a dry run unless `dry_run` is unticked. A real run prints `created`, `updated`, `commented` or `unchanged`. The workflow sets `FACTORY_BOT` to the App's login, so an issue someone else titled `Waiting on you` is ignored.

## Merge-ready pull requests

A factory pull request carries the `merge-ready` label while its current head has a passing `review` status (TL-34), every status the base branch requires passing, a description with its Risk and Evidence, and no unresolved review thread (#143, `platform/gates/merge-ready.ts`). `.github/workflows/merge-ready.yml` sets and removes it on every open PR after each push to a PR and each CI, benchmark gate and review gate run. A rule decides it, never a model. `tsx platform/gates/merge-ready.ts <owner/repo> <pr|--all> --dry-run` prints each verdict and why, and changes nothing. `pnpm queue setup` creates the label.

```sh
pnpm queue approve <owner/repo>   # with gh signed in as yourself
```

`approve` is the owner's batch pass. It refuses to start unless GitHub says the token belongs to a person, so the factory App's token and `GITHUB_TOKEN` cannot run it. For each open PR labelled `merge-ready`, oldest number first, it judges the PR again at its current head. A PR that no longer qualifies loses the label and is skipped with the reasons. Each PR that still qualifies is printed with its title, link, size, the first line of its Risk section and every finding of the factory's review, then `Approve and merge #N at <sha>? [y/N]`. On `y` it marks the draft ready, approves it at that commit and merges it with a merge commit and `--match-head-commit`, so GitHub refuses the merge if the head moved after it was shown. A failed merge is reported and the pass goes on. The approval is the owner's own review, so `main: human merges` is satisfied as before.
