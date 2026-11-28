# Dashboard

One HTML page that shows, for each factory and each week, what a pull request cost, how long each stage took, how often each gate passed, and how often a human had to change the work. It reads the run log ([`../runlog/README.md`](../runlog/README.md)) and writes nothing to it: it opens it read-only and applies no migrations, so running it against the cloud database cannot change the schema.

```sh
pnpm dashboard                  # .runlog/dashboard.html from SQLite, or from Postgres when DATABASE_URL is set
pnpm dashboard out/index.html   # somewhere else
```

The page is self-contained: inline SVG and CSS, no scripts, no external requests. It can be opened from disk, attached to a note, or put behind any static host.

## What each chart means

Rows are production runs that have ended: `benchmark = false` and `status <> 'running'`. A run belongs to the week, Monday to Sunday in UTC, in which it started. Weeks with no runs stay on the axis as gaps, so the x axis is real time.

| Chart | Definition | Columns |
| --- | --- | --- |
| Cost per PR | The week's total `cost_usd` over the distinct PRs the week's runs produced or reviewed. Failed runs that opened no PR still count, because a shipped PR has to pay for the attempts that did not ship. A week that spent money and produced no PR has no cost per PR, so the chart has a gap there; the table's **Total cost** and **PRs** columns show what it spent. Runs killed before Claude Code reported a cost have a null `cost_usd`, so the total is a lower bound. | `cost_usd`, `repo`, `pr` |
| Time per stage | The median `wall_seconds` of each role's runs, in minutes. One line per role. A role keeps its colour across every factory. Rows from before TL-7 say `implementer`, which reads as `implement`. | `role`, `wall_seconds` |
| Pass rate at each gate | **Checks**: the share of runs that ran gates whose gates all passed when the run ended. **Review**: the share of reviews that raised no findings. A run with `review_findings` set is a review, whatever its role is called. | `checks_passed`, `review_findings` |
| Rework rate | The share of merged PRs that a human changed between hand-off and merge. Counted per PR, not per run, since `rework` is set on every run of a PR. | `rework`, `repo`, `pr` |

A PR whose runs started in two different weeks counts in both. Factory runs on one PR usually finish within an hour, so this is rare, and it keeps every week's numbers computable from that week's rows alone.

The run log records whether all gates passed, not which one failed. Per-check pass rates would need the gate log (`gates.jsonl`) in the run log, which is a schema change for a later stage.

The table under each factory's charts holds the same numbers, for screen readers and for copying into a note.

## Where issues wait

After the production charts, a table shows the `transitions` table (#86): how long issues carried each `factory:*` label. One row per UTC week a stretch began, one column per label, and in each cell the median hours of that week's stretches with how many there were. Only stretches that have ended count; one that has not has no length yet. The agent's own time is the `in-progress` column, so the gap between it and the rest is time spent waiting on a person or a queue. `done` is added after the issue closes, so its stretches are 0 hours and its count is the issues finished that week.

It is a table, not a chart, until there are weeks of data. It needs migration 003 (`transitions`), like the scores need 002: see below.

## Distress

After where issues wait, a section shows the `distress` table (#87): lines agents wrote starting `DISTRESS:` about their environment, such as a tool that was refused or a check they could not run. The table holds the 50 newest lines from production runs (`benchmark = false`), newest first, each with the run's date, factory, role and issue. Lines from one run keep their order; runs that started at the same moment sort by factory, then issue. Under it, a collapsed table holds the benchmark runs' lines, which a replay's agent writes about the replay rather than the live factory. With no production lines the section says so. It needs migration 004 (`distress`), like the waits need 003.

## Benchmark scores

After the distress lines, a section shows the `scores` table (TL-16), for benchmark runs only. Per factory, one row per factory version benchmarked (`factory_sha`, newest first), with the date of its first scored run, how many runs were scored, and each scorer's mean over the runs it graded, with how many that was. A version's every score, with its issue, role and reason, is in a collapsed table under it. A version benchmarked several times is one row, so its means pool the runs.

It is a table, not a chart: versions are not a time axis, and two versions benchmarked on one day would sit on top of each other. A mean hides a case that got worse while another got better; the collapsed table is where to look.

The dashboard opens the run log read-only and applies no migrations, so it needs `scores` and `transitions` to exist: run `pnpm runlog:migrate`, or any factory run or `pnpm bench`, against a run log from before TL-16 or #86.
