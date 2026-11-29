# factories

One folder per factory. A factory is data: every file here is a definition, and the code that reads and runs it lives in `platform/` (rule 5 in `CLAUDE.md`). A resource's name is its path: the factory is named by its folder, each agent by its folder under `agents/`, each trigger by its folder under `triggers/`. Creating a factory is copying a folder; splitting one is moving agent and trigger folders.

There are five: [`code/`](code/README.md), the first; [`docs/`](docs/README.md), a copy of it for documentation-only changes (TL-19); [`maintenance/`](maintenance/README.md), a weekly loop whose one agent proposes fixes for documentation the code contradicts (#94); [`meta/`](meta/README.md), a weekly loop whose one agent changes another factory's definitions to move that factory's worst metric (TL-22); and [`personal/`](personal/README.md), a weekly loop whose one agent posts a research digest from feeds the platform fetches (TL-24). All serve this repository, so no trigger label may be two factories': `platform/factory/definitions.test.ts` checks that each label starts only its own factory.

```
factories/<name>/
  factory.yaml                      which repositories it serves, which agent is the foreman
  agents/<agent>/agent.md           one agent: its contract, model, tools, budget, time limit, prompt
  agents/<agent>/skills/<skill>/    skills for that agent only
  triggers/<trigger>/trigger.yaml   the label that starts an agent, and the label its success moves to
  triggers/<trigger>/comment.md     the comment posted when that agent succeeds
  triggers/<trigger>/question.md    optional: added to the comment when that agent asks a question
  scorers/<scorer>/scorer.md        how a benchmark result is graded (TL-16)
  skills/<skill>/SKILL.md           skills shared by every agent in the factory
  reviewers/<reviewer>/reviewer.md  optional: a reviewer outside Claude Code, its pinned model and prompt (#113)
```

`platform/factory/factory.ts` reads `factory.yaml` and the triggers, and refuses a factory whose files are missing or malformed or whose chain does not end with a human. `platform/agents/agent.ts` reads `agent.md`. Both refuse an unknown field.

`pnpm validate-factory factories/<name>` checks a whole factory before it merges (TL-20, `platform/factory/validate.ts`). It runs what the readers refuse, and also checks that every `agent.md` and `scorer.md` parses, that a `pull-request` or `meta` agent's factory has `skills/pr-description/`, that every folder under `scorers/` holds a `scorer.md` naming a measure that exists, that every file is Markdown or YAML, and that no line looks like a secret. It prints each problem with its file and exits 1. CI runs it on every factory in every pull request, and `pnpm test` runs it too, so the stop hook refuses a broken factory as well.

## Splitting a factory

`pnpm split-factory <from> <to> --agents a,b [--scorers x,y]` moves the named agents, the triggers that call them and the listed scorers out of `factories/<from>/` into a new `factories/<to>/` (TL-21, `platform/factory/split.ts`). `<to>` copies `repositories` and the shared `skills/`; the other scorers stay in `<from>`.

- The moved agents must be a contiguous run at the **start** or the **end** of `<from>`'s chain, and not the whole chain. Any other selection is refused, naming the cut.
- The half that holds the old entry trigger keeps the old entry label and foreman, and its last trigger's `next` becomes `factory:in-review`. The other half starts on a new entry label, `factory:<to>` (or `factory:<from>` when the start of the chain moved), and its foreman is that entry trigger's agent.
- A `rework` edge that crosses the cut is refused, and so is a new entry label that another factory serving the same repository already uses.
- A schedule trigger goes with the label trigger it names, and is rewritten if that label was renamed.
- Both results are validated before anything is written; if either fails, nothing changes.
- There is no automatic handoff between the two factories: a person starts the second by adding its entry label, so every chain still ends with a human. `pnpm queue setup` creates the new label on GitHub.
- The run log is not touched, so run rows keep the factory name they were written with.

## The YAML files

`factory.yaml` and `trigger.yaml` are plain `key: value` lines. A value may be double-quoted, a list is written `[a, b]`, and a line starting with `#` is a comment. Nothing else (no nesting, no multi-line values), so a YAML 1.2 parser reads them the same way as the platform's reader. Quote a value YAML would read as a number, such as the colour `"5319E7"`.

## factory.yaml

```yaml
repositories: [JakobKrzyston/factory-platform]
foreman: triage
```

| Field | Required | Meaning |
| --- | --- | --- |
| `repositories` | yes | The `owner/name` repositories whose issues this factory works. A label added to an issue in any other repository starts nothing from this factory. `pnpm queue setup <owner/repo>` creates the trigger labels of every factory listing that repository. |
| `foreman` | yes | The agent that first sees every issue: the agent of the entry trigger, the one trigger no other trigger's `next` leads to. It must name a folder under `agents/`. While the queue does the dispatching, the foreman decides whether the issue goes on at all; when an agent dispatches the others itself, this field already names it. |

There is no `name` field: the factory's name is its folder, and that name is what the run log records. Settings such as the model belong to each agent's `agent.md`, so there are no factory-wide defaults.

## triggers/&lt;trigger&gt;/trigger.yaml

```yaml
on: label
label: factory:ready
agent: triage
next: factory:spec
color: "0E8A16"
description: Queued for the factory. Adding this label starts the triage agent.
```

| Field | Required | Meaning |
| --- | --- | --- |
| `on` | yes | What starts the run: `label`, a label added to an issue. The other kind, `schedule`, is described below. |
| `label` | yes | The label that starts the run. It starts with `factory:`, the queue's prefix, because an issue carries one `factory:*` label at a time and moving it removes the others. No two triggers in a factory share a label. |
| `agent` | yes | The agent the run starts: a folder under `agents/` holding an `agent.md`. |
| `next` | yes | The label the issue moves to when the agent succeeds: another trigger's `label`, which starts that trigger's agent, or `factory:in-review`, where a human takes over. Following `next` from any trigger must reach `factory:in-review` without looping, so every chain ends with a human. |
| `rework` | no | Only on a trigger whose agent has the `review` contract: the label a review with `blocking` findings sends the issue to, another trigger's `label` whose agent has the `pull-request` contract, so its pull request is continued. The queue does this at most `MAX_REWORK` (2) times per issue, a cap in `platform/queue/queue.ts` that a definition cannot raise; after that the issue goes to `factory:needs-human`. Following `next` for the loop check never follows `rework`. |
| `color` | yes | The label's colour on GitHub, six hex digits, quoted. |
| `description` | yes | The label's description on GitHub. |

The trigger's name is its folder. `pnpm queue route` gives the workflow the factory, trigger and agent a label starts, and `pnpm queue report` reads the trigger's two Markdown files to word the run's comment.

### A schedule trigger

A schedule trigger starts a factory with nobody adding a label. It does one thing: `pnpm queue tick` opens an issue and adds a label to it. Everything after that is the label queue, so the run log, the comments, `needs-human` and the one-run-per-issue rule apply unchanged. `.github/workflows/factory-schedule.yml` runs the tick once a day, at 06:41 UTC.

```yaml
# triggers/weekly/trigger.yaml
on: schedule
every: week
label: factory:drift
title: Weekly documentation drift check
```

| Field | Required | Meaning |
| --- | --- | --- |
| `on` | yes | `schedule`. |
| `every` | yes | `day` or `week`. A week trigger fires on Mondays, UTC. There is no cron syntax. |
| `label` | yes | The label added to the new issue. It must be the `label` of a label trigger in the same factory, which then starts its agent. Two schedule triggers may name the same label. |
| `title` | yes | The new issue's title. The date is appended: `Weekly documentation drift check (2026-11-30)`. A trigger whose `title` is the start of an open issue's title does not open another, so a loop whose last issue is still open does not pile up. |

`triggers/<trigger>/issue.md` beside it is the body of the issue it opens, and must not be empty. A schedule trigger has no `agent`, `next`, `color`, `description` or `comment.md`. It takes no part in the foreman rule or the chains, and `pnpm queue route` ignores it.

## triggers/&lt;trigger&gt;/comment.md

The comment posted on the issue when the agent succeeds, before the issue moves to `next`, so the next agent can read it. `{output}` is replaced by what `scripts/run-issue.sh` printed (a triage note, a spec, a pull request's URL) and `{run_url}` by the Actions run. The spec trigger's comment starts with `{output}`, because the spec's first line is the `<!-- factory:spec -->` marker the review agent finds it by. Only the spec's comment may start with that marker, so the triage comment starts with a heading.

## triggers/&lt;trigger&gt;/question.md

Optional. When the agent stops with a question, the queue posts it quoted, says to answer and add the trigger's label again, and then adds this file's text. The code factory's implement trigger uses it to say when to go back to `factory:spec` instead.

What the platform posts for a failure, a question and an incomplete pull request description is otherwise the same for every trigger: `report` in `platform/queue/queue.ts`.

## agents/&lt;agent&gt;/agent.md

Documented in [`code/agents/README.md`](code/agents/README.md): `description`, `contract`, `model`, `tools`, `budget_usd` and `time_limit_seconds` between `---` fences, then the system prompt. A `digest` agent also has `sources`, and no other agent may.

`contract` picks one of the platform's contracts (TL-18): what `scripts/run-issue.sh` gives the agent, which gate it runs under and what becomes of its answer. The script reads the contract, never the agent's name, so a new agent or a copied factory needs no change outside `factories/`.

| Contract | Given | Gate | Its answer |
| --- | --- | --- | --- |
| `note` | the issue and its trusted comments | none | printed; the queue posts it with the trigger's `comment.md` |
| `spec` | the same | a Stop hook refuses a spec without a valid `## Verification` section: one command in a fenced `sh` block, or `None: <why>` (`platform/gates/verification.ts`) | printed under the `<!-- factory:spec -->` marker, which a `review` agent finds it by |
| `pull-request` | the same; a clone on a new branch, or, when the issue has an open factory PR, on that PR's head with the review feedback added to the prompt (#90) | the checks, the spec's verification command (run once on the untouched base before the agent starts, which must fail; then as a fourth check at the gate) and the description check (`platform/gates/`) | a draft PR, whose description is the agent's final message, and whose footer shows the verification command with its base and head results; on a continuation, a new commit on the open PR's branch and a replaced description, with no second PR |
| `review` | the latest spec comment and the PR's diff only, in a checkout of the PR's head without its git metadata | every finding cites a standing rule (`platform/standards/`) | a comment on the PR; it cannot ask a question |
| `issues` | the issue and its trusted comments; a read-only checkout (its tools may not include `Edit` or `Write`) | every proposal is well formed, and there are at most `MAX_PROPOSALS` (`platform/proposals/`) | each proposal is filed as an issue labelled `factory:proposed`, unless an open issue has exactly that title; the list of their URLs is printed |
| `digest` | the issue and its trusted comments; a read-only checkout (its tools may not include `Edit` or `Write`); and the items of the last `WINDOW_DAYS` (7) days of each feed in its `sources` setting, which the platform fetches before the agent starts, since the agent has no network (`platform/digest/`). A feed that cannot be fetched fails the run before the agent starts | every link in the answer is the link of a fetched item, and there are at most `MAX_LINKS` (10) | printed; the queue posts it with the trigger's `comment.md` |
| `meta` | the same, and a brief the platform wrote from the run log: another factory's worst metric, the direction to move it, where the agent may write and that factory's distress lines (`platform/meta/`); `Edit` and `Write` reach only its scope | as `pull-request`, without a verification command; and every changed file is in the scope: the target factory's `agents/`, `skills/` and `README.md`, without its review agents when the metric is the review pass rate; and the description has a one-paragraph `## Hypothesis` | a draft PR on a `factory/issue-<n>-meta-...` branch, titled with the metric and its direction, whose footer states the metric's value, the expected direction and the scope; or, when no metric qualifies, a line saying why, and no agent runs |

Every contract but `review` may end with `QUESTION:`. A `digest` or `meta` agent has no replay: its input is live feeds or the production run log, which a benchmark case cannot pin. A `pull-request` or `meta` agent's prompt also gets the factory's `skills/pr-description/SKILL.md` and the repository's pull request template, because its gate checks the description they describe; a factory with a `pull-request` or `meta` agent must have that skill, and `pnpm validate-factory` fails without it. A `review` agent's prompt also gets `standards/rules.md`, the rules its gate checks.

## skills/ and agents/&lt;agent&gt;/skills/

Each skill is a folder holding a `SKILL.md`. Claude Code loads none by itself (every run uses `--setting-sources ""`), so `run-issue.sh` appends them to the system prompt. Each skill under `agents/<agent>/skills/` is appended to that agent's prompt, in name order, without its front matter if it has any. Skills at the factory root are appended only where a contract names one: `skills/pr-description/` for a `pull-request` agent, as above.

## scorers/

Each scorer grades benchmark results, one folder each holding a `scorer.md` (TL-16). Its settings, between `---` fences, are one field:

| Field | Meaning |
| --- | --- |
| `measure` | The code that computes the number: `tests`, `scope`, `findings`, `cost`, `decision` or `outcome`, in `platform/scorers/scorers.ts`. The file names one; it does not hold code. |

The text after the settings says what the number means, and must not be empty. The scorer's name in the run log is its folder name. `pnpm bench` reads the scorers from the checkout it runs in, not from the ref it benchmarks, so an old and a new version of a factory are graded by the same scorers. The code factory's are listed in [`code/scorers/README.md`](code/scorers/README.md).
