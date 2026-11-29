# Run log

One row per agent run, in a table called `runs`, one row per score a scorer gave a benchmark run, in `scores` (TL-16), one row per stretch an issue spent in a factory state, in `transitions` (#86), one row per `DISTRESS:` line an agent wrote, in `distress` (#87), and one row per call that grouped such a line, in `decisions` (TL-33). The schema is [`migrations/`](migrations/), and the same files run on SQLite (locally, `.runlog/runlog.db`) and on Neon Postgres (in the cloud), so the two cannot drift.

```sh
pnpm runlog:migrate   # SQLite in .runlog/, or Postgres when DATABASE_URL is set (.env.local is read if present)
pnpm test             # applies the migration to a throwaway SQLite file and exercises the table and the writer
```

`runlog.ts` writes the rows. `scripts/run-issue.sh` and `.github/workflows/factory.yml` call it; it applies any pending migration before it writes, so a fresh database needs no separate step. Readers such as the dashboard (`platform/dashboard/`) open it read-only, which skips migrations.

```sh
tsx platform/runlog/runlog.ts start <id> <factory> <role> <factory_sha> <model> <owner/repo> <issue> [benchmark]
tsx platform/runlog/runlog.ts finish <id> <done|needs_human|failed> [run-dir]
tsx platform/runlog/runlog.ts rework <owner/repo> <issue>
```

A migration runs once: applied versions are recorded in `schema_migrations`. To change the schema, add `002_<name>.sql`; never edit a file that has been applied. On Postgres, pending migrations apply in one transaction that first takes an advisory lock, because factory runs that start together each migrate: the first applies them, and the others wait and find nothing pending.

## The cloud database

The cloud run log is a database called `runlog` in the Neon project `factory-platform`, on its `main` branch, next to Throughline's own `neondb`. It is owned by `runlog_writer`, a role created in SQL rather than in the Neon console. Console and API roles join `neon_superuser`, which can read every database; this one cannot read or create anything in `neondb`. Its connection string is the `DATABASE_URL` secret of the `factory` GitHub environment. Run as the project's owner role:

```sql
CREATE ROLE runlog_writer LOGIN PASSWORD '<generated>';
GRANT runlog_writer TO CURRENT_USER;  -- CREATE DATABASE ... OWNER needs it
CREATE DATABASE runlog OWNER runlog_writer;
```

Then `DATABASE_URL=postgresql://runlog_writer:<password>@<host>/runlog?sslmode=require pnpm runlog:migrate`.

## Lifecycle of a row

1. **Start.** `run-issue.sh` inserts the row before it does anything that can fail (clone, key file, agent), with `status = 'running'` and the identity columns, and `benchmark` true when it is a replay (`pnpm bench`, TL-15). `model` is the model the script asked for, such as `sonnet`, until the run ends.
2. **End.** The script's `EXIT` trap ends the row on every exit, in one update: `done` when it opened a PR, `needs_human` when the agent asked a question, `failed` otherwise. The measurements come from the run directory: tokens, cost and the resolved model ID from `transcript.jsonl`; `checks_passed`, `pr` and `head_sha` from `run.json`.
3. **Fallback.** On Actions, the workflow's last step ends the row as `failed` if it is still `running`: the script was killed, cancelled or timed out before its trap ran. It passes the run's directory, so the row still gets the tokens the transcript recorded. `finish` leaves a row that has already ended alone, and reports only an update that ended the row, so this step is safe to run every time.
4. **Rework.** When the issue closes as completed, the workflow's `done` job runs `rework`: for each merged PR of the issue's runs, `rework` is true if the PR's head at merge is not the `head_sha` the last run on it handed off. A PR whose runs recorded no `head_sha` keeps `rework` null, since there is nothing to compare.

A row still `running` long after its start is a run that died without reporting. A workflow run with no row at all is one whose script never got as far as inserting it: the run log was unreachable, or the runner could not be set up after the claim. Either way the agent never started, and the issue moves to `needs-human` with a comment. Joining the two by id (`github-<run id>-<attempt>`) is how TL-12's "every run has a finished row or a failure row" is checked.

Tokens and cost are what Claude Code reports: the result line's `modelUsage`, summed over every model the run called, and its `total_cost_usd`, which is the cost of exactly those tokens. A run killed before its result line has its tokens counted from the transcript's assistant messages, once per message ID, and `cost_usd` null. A result line without `modelUsage` is counted the same way, but keeps its `total_cost_usd`.

## Reconstructing a run

The row says what ran (`factory` and `role` at `factory_sha`, on `model`), on what (`repo`, `issue`), what it produced (`pr` at `head_sha`), how it ended, and what it cost. The linked PR supplies the rest: the diff at `head_sha`, the check runs on that commit, the review comments, and the commits a human added before merge. Nothing needed to explain a run lives only in a log file.

## Columns

| Column | Type | Null while running | Meaning |
| --- | --- | --- | --- |
| `id` | text | no | `github-<run id>-<attempt>` for a run the factory workflow started, so the row joins to its Actions run; otherwise a UUID `run-issue.sh` generates. Text rather than an auto-increment so the same id works in SQLite and Postgres, and rows from a local run and a cloud run never collide. |
| `factory` | text | no | The factory directory name under `factories/`, such as `code`. |
| `role` | text | no | The agent role within the factory, the folder name under `agents/`: `triage`, `spec`, `implement` or `review` since TL-7. Rows from before TL-7 say `implementer`. |
| `factory_sha` | text | no | The commit of this repository whose factory definition ran. Without it a row cannot say which prompt, model setting and gates produced the result, and two benchmark runs of different definitions would look identical. A run from a checkout with uncommitted changes gets `<commit>-dirty-<12 hex>`, a hash of `git diff HEAD`, so it never shares the commit's value. Untracked files mark it dirty but are not in the hash. |
| `model` | text | no | The model ID the harness ran, such as `claude-opus-5-5`, from the transcript's first line. Until the run ends, or if it ended before the harness started, the model it asked for, such as `sonnet`. Recorded per run because the agent file can change between runs. |
| `repo` | text | no | `owner/name` of the repository the issue and PR belong to. Makes `issue` and `pr` links rather than bare numbers. |
| `issue` | integer | no | The GitHub issue number the run worked on. |
| `pr` | integer | yes | The pull request number the run opened, pushed to or reviewed. Stays null for runs that never touch a PR, such as triage or a run that failed first. |
| `head_sha` | text | yes | The PR's head commit when the run ended: what an implementer pushed, or what a reviewer reviewed. Pins the run's output exactly, and is what `rework` compares the merged PR against. |
| `benchmark` | boolean | no | True for replay runs (TL-15). Production metrics filter on `benchmark = false`. Defaults to false. |
| `status` | text | no | `running` until the run ends, then `done` (the role finished its work), `needs_human` (it stopped with a question, matching the `factory:needs-human` label) or `failed` (it crashed, timed out or its gates never passed). A check constraint keeps `status = 'running'` exactly when `ended_at` is null. |
| `started_at` | timestamptz | no | When the harness started, in UTC. Writers pass ISO 8601 strings (`Date#toISOString()`), which SQLite stores as sortable text. |
| `ended_at` | timestamptz | yes | When the harness exited, in UTC. |
| `wall_seconds` | integer | yes | Elapsed seconds from start to end. Derivable from the timestamps, but stored so the dashboard does no date arithmetic, which differs between SQLite and Postgres. |
| `input_tokens` | integer | yes | Uncached input tokens, the API's `input_tokens`. |
| `output_tokens` | integer | yes | Output tokens. |
| `cache_read_tokens` | integer | yes | Input tokens read from the prompt cache. Agent runs read most of their context from cache, so `input_tokens` alone understates a run's size by orders of magnitude. |
| `cache_write_tokens` | integer | yes | Input tokens written to the prompt cache. With the three input counts, cost can be recomputed from list prices and checked against `cost_usd` (TL-12 must match the provider within 5%). |
| `cost_usd` | numeric(10,6) | yes | The run's cost in US dollars as the harness reports it. Exact decimal in Postgres; SQLite stores it as a float. |
| `checks_passed` | boolean | yes | True if every gate check passed when the run ended, false if any failed. Null for a role that runs no gates. Which checks ran, and their output, are the check runs on `head_sha`. |
| `review_findings` | integer | yes | For a `review` run, the number of findings it raised: the bullets of its review's last `## Findings` section. Null for other roles, and for a review without that section. An implementer's findings are those of the review runs on the same `pr`. A review run records no `head_sha`, so `rework` still compares against the implementer's hand-off; the commit it reviewed is `reviewed_sha` in its `run.json` and in its PR comment. |
| `rework` | boolean | yes | Set on a PR's runs when the PR merges: true if a human changed it between hand-off (`head_sha` of the last factory run) and merge, false if it merged as handed off. Null until then, for runs with no PR, and for runs that recorded no `head_sha`. |

## Scores

`pnpm bench` grades each benchmark run with the factory's scorers (`platform/scorers/`, `factories/<name>/scorers/`) and writes one row per scorer that applied, in [`migrations/002_scores.sql`](migrations/002_scores.sql). A scorer that does not apply to a run, such as `scope` on a triage run, writes nothing. Scores are their own table, not columns on `runs`, so a new scorer is a new file under `scorers/`, not a migration.

| Column | Type | Meaning |
| --- | --- | --- |
| `run_id` | text | The `runs` row graded. Postgres enforces the reference; SQLite, which leaves foreign keys off by default, does not. |
| `scorer` | text | The scorer's folder name under `factories/<factory>/scorers/`, such as `tests`. One score per scorer per run: the pair is the key. |
| `score` | double precision | The number. What it means is in the scorer's `scorer.md`: a 0 or 1, a share, a count or dollars. |
| `reason` | text | Why, on one line, such as `the case's checks failed (exit 1): ...`. Never empty. |

The scores do not record which version of the scorers gave them: `pnpm bench` uses the checkout it runs in, whose commit is not stored. Two benchmark runs compared in one checkout are graded alike.

## Transitions

The runs time the agents; `transitions` times the waits between them, such as an issue sitting in `factory:needs-human` until a person answers, or in `factory:in-review` until a person merges. `pnpm queue dwell` writes it from the issue's label events (`platform/queue/README.md`), in [`migrations/003_transitions.sql`](migrations/003_transitions.sql). The factory workflow's `done` job runs it for each issue that closes, so a row is written once the issue's stretches have all ended. Running it again for an issue rewrites the same rows.

| Column | Type | Meaning |
| --- | --- | --- |
| `repo` | text | `owner/name` of the issue's repository. |
| `issue` | integer | The issue number. |
| `label` | text | The `factory:*` label the issue carried, whole, such as `factory:needs-human`. Trigger labels (`factory:ready`, `factory:spec`, ...) and the shared states alike. |
| `entered_at` | timestamptz | When the label was added: the `labeled` event's time, in UTC. An issue that carried a label twice has two rows for it, so the key is `repo`, `issue`, `label` and `entered_at`. |
| `left_at` | timestamptz | When the label was removed. On a closed issue no stretch ends after the close: a label still on at the close, or removed after it (the `done` job removes `factory:in-review` moments later), ends at the close, so the job's own delay is not counted as review time. `factory:done`, which the `done` job adds after the close, ends where it began. Null for a label still on an open issue. |
| `seconds` | integer | Elapsed seconds from `entered_at` to `left_at`, null while `left_at` is. Stored for the same reason as `wall_seconds`: the dashboard does no date arithmetic. |

The table has no `factory` column: when two factories serve one repository, a stretch cannot yet say whose it was.

## Distress

An agent may write a line starting `DISTRESS:` in any message to say what in its environment got in the way (#87; the decision is in `docs/ARCHITECTURE.md`). `finishRun` reads the run directory's `transcript.jsonl` and writes one row per line to `distress`, from [`migrations/004_distress.sql`](migrations/004_distress.sql). It does so before it looks at the row's status, so the workflow's fallback step records the lines of a run killed before its trap; running it again changes nothing (`ON CONFLICT DO NOTHING`).

| Column | Type | Meaning |
| --- | --- | --- |
| `run_id` | text | The run that wrote the line, `runs.id`. |
| `seq` | integer | The line's place in the run, 1-based, in transcript order. With `run_id` it is the key. |
| `text` | text | The line without `DISTRESS:`, trimmed, never empty. |

Only assistant messages' text outside code fences is read, never tool results or user content, so an issue or a file cannot forge a line. A run keeps at most 10 lines, of at most 500 characters each; later lines and later characters are dropped. A run with none writes no rows.

## Decisions

TL-33 (#136): `finishRun` groups each distress line by platform area with one `choice` call to OpenRouter's Decisions API (`platform/distress/group.ts`, areas in `platform/distress/areas.ts`, model `typesafe/jev-1.14-20261014`), and logs each call in `decisions`, from [`migrations/005_decisions.sql`](migrations/005_decisions.sql). Only lines of the run with no `decisions` row are asked, so the fallback step's second `finishRun` costs nothing. The step is bounded by a timeout, and any error in it is reported to stderr and never stops the run's row from ending. With `OPENROUTER_API_KEY` unset nothing is asked and no row is written, so a later `finishRun` with the key groups the lines. `runs` is unchanged.

| Column | Type | Meaning |
| --- | --- | --- |
| `run_id` | text | The run, `runs.id`. |
| `seq` | integer | The distress line, `distress.seq`. With `run_id` it is the key. |
| `model` | text | The model asked. |
| `question` | text | The question key, `area`. |
| `answer` | text | The area id, or `unsorted` when the confidence was below 0.8 or the call was refused, unanswered, failed or timed out. |
| `probability` | double | The probability of the chosen area, when the API gives one; null otherwise. |
| `confidence` | double | The answer's confidence; null when there was no answer. |
| `input_tokens` | integer | Input tokens, null when the API does not report them. |
| `cost_usd` | double | The API's usage cost; null when there was no answer. |
| `latency_ms` | integer | The measured time of the call. |

## Dialect differences

The SQL is the same; what comes back is not quite. SQLite returns booleans as `1`/`0` and `cost_usd` as a float; the Postgres driver returns `true`/`false` and `cost_usd` as a string such as `"4.271350"`. SQLite also does not enforce column types (the table is not `STRICT`, because `STRICT` only accepts SQLite's own type names). Readers and writers convert at the boundary.
