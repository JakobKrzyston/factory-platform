# 142: A digest of what is waiting on the owner

## Expected

#142: the factory takes about 9 minutes from `factory:ready` to `factory:in-review`, but the owner still watches each ticket, because the only signal is the App's issue comments: one per stage, most of them progress. `pnpm queue status` (#95) already lists what needs a person; nothing sends it to them.

| Acceptance | Where |
| --- | --- |
| The workflow posts the digest on its schedule and is silent when nothing changed, shown with a dry-run flag | [What was built](#what-was-built), [Happened](#happened) |
| It runs with the App's token from the `factory` environment and only reads the queue | `.github/workflows/digest.yml` |
| `platform/queue/README.md` says where the digest appears and how often | "The owner's digest" |
| After a week, interruptions per merged PR before and after | [What the numbers said](#what-the-numbers-said) |

I expected the digest to replace most of the owner's checking: one notification for each thing that needs them, instead of five or six per issue that they have to read to sort out.

## Decisions

- **Cadence: hourly, scheduled, during the owner's day.** A post on every transition would be faster, but it would need a step in `factory.yml`'s report path, and the run's minutes don't matter to a person who is answering within the hour. Hours are 12:23 to 03:23 UTC, which is 07:23 to 22:23 in New York in winter (an hour later in summer, since cron is UTC). The daily tick at 06:41 UTC starts runs that end at about 02:00 in New York; their results are posted at 12:23 instead of waking the owner.
- **Where: one issue, "Waiting on you".** It needs no new secret (rule 7), keeps its history in GitHub, and the App can write it with the issues permission it already has. Pinning is a one-time manual step: the REST API cannot pin.
- **No change, no post.** The body is the current digest and is rewritten as ages change, which notifies nobody. A comment, which does notify, is posted only when an issue is shown that the previous body did not list. An issue leaving the lists posts nothing, because the person who moved it already knows. An issue that leaves and comes back, or moves section (`needs-human` to `in-review`, or a run becoming stuck), is new: each key is the section, the issue number and when it entered its state.
- **The comparison lives in the issue.** The body ends with a hidden block listing what it showed, so the digest keeps no state of its own and a rerun reads the same history the owner sees.

## What was built

- `platform/queue/digest.ts`: `digestPlan` (pure) decides the new body and whether to comment; `digestCommand` finds the App's open "Waiting on you" issue, runs `queue status`'s GET-only `gather`, and creates the issue, edits its body or comments. `--dry-run` prints what it would write and writes nothing.
- `.github/workflows/digest.yml`: the schedule above, `workflow_dispatch` (a dry run by default), the `factory` environment, and an App token asked for only issues write and pull requests read. `FACTORY_BOT` is the App's login, so an issue someone else titled "Waiting on you" is not taken for the tracking issue.
- `status.ts` exports `gather`, `getAll` and `isApp` for the digest; its behaviour is unchanged.

## Happened

`pnpm test`: nine tests in `digest.test.ts` cover a new issue (body, no comment), the same issues an hour later (body edited, no comment), nothing changed (no write), a new issue (comment naming it), an issue leaving (no comment), a section move and a return (comment), a run becoming stuck (comment), a body GitHub rewrote with CRLF (no comment) and a body without its key block (every issue new).

A dry run against this repository, on 2026-11-29, read the queue and wrote nothing:

```
$ pnpm queue digest JakobKrzyston/factory-platform --dry-run
would create the tracking issue
would comment: no

--- body ---
What the factory is waiting on a person for, updated hourly through the day. A comment here means something new is waiting.
See platform/queue/README.md.

Nothing is waiting on you.

<!-- factory:digest
-->
```

The live run, with the App's token, can only happen once the workflow is on `main`, because the `factory` environment deploys from `main` only.

## What the numbers said

**Measure.** Interruptions are not logged anywhere, so the measure is notifications per merged factory pull request: the App's comments on the factory issues (before) and the digest's comments (after), alongside how many of them needed the owner.

**Before (the week to 2026-11-29).** 17 factory pull requests merged. Their issues carry 95 App comments, **5.6 per merged PR**. The same issues entered `needs-human` 20 times (1.2 per PR) and `in-review` 15 times (0.9 per PR): about 2.1 events per PR needed the owner, against 5.6 notifications.

**After (the week from the merge of #151, 2026-11-29 22:23 UTC to 2026-12-06 22:23 UTC).** 1 factory pull request merged (#167, for #157). The digest posted **0 comments**, on any of its three tracking issues (#159, #174, #183): **0 per merged PR**. By the baseline's count, #157 carries 4 App comments (4.0 per merged PR), entered `needs-human` 0 times and `in-review` once.

| | Before | After |
| --- | --- | --- |
| Factory PRs merged | 17 | 1 |
| App comments on their issues | 95 (5.6 per PR) | 4 (4.0 per PR) |
| `needs-human` + `in-review` entries | 35 (2.1 per PR) | 1 (1.0 per PR) |
| Digest comments | none existed | 0 |

**The zero is a miss, not a reduction.** Five things started waiting on the owner that week, all on 2026-11-30 between 19:44 and 23:13 UTC: #162, #160 and #157 entered `in-review`, and #161 entered `needs-human` and then `in-review`. The digest announced none of them, for two reasons:

- **The schedule mostly did not run.** The cron asks for 112 runs in the week (16 a day); GitHub started 13, about two a day, some outside the scheduled hours. No run fell between 2026-11-30 04:20 and 2026-12-01 02:42 UTC, so all five events happened in one gap. By the next run, four had already been answered: the owner had found them without the digest.
- **A new tracking issue never comments.** The owner closed #159 at 23:04 that day and #174 the next. The following run opened a new issue each time, with #161 already in its first body, and a first body is by design not a comment. #161's pull request (#170) has been listed for six days and no notification about it was ever sent.

The 13 runs that did happen wrote correctly with the App's token: 3 `created`, 5 `updated`, 5 `unchanged`, and no duplicate issue or hourly comment. The path that comments has still not run live.

**What this says.** The expectation, one notification for each thing that needs the owner, was not met: the owner got none and kept checking by hand. One merged PR against 17 is also too few to compare rates. Whether the owner unsubscribed from per-issue notifications cannot be read from the repository, and with no digest comments there was nothing to rely on instead. Two changes would make the measure worth taking again, each its own ticket: post from the factory's report step on each transition, which the cadence decision above turned down in favour of a schedule that GitHub did not keep; and comment when a newly opened tracking issue already lists something.
