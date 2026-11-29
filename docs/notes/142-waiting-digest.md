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

**After.** Due a week after this merges: digest comments on "Waiting on you" per merged factory PR over that week, by the same count. The App still comments on each issue, so the reduction is real only if the owner unsubscribes from per-issue notifications and relies on the digest; the note will say which they did.
