# Factory: maintenance

The third factory, a copy of [`../docs/`](../docs/) cut down to one agent (#94; what changed and why is in [`docs/notes/94-maintenance-factory.md`](../../docs/notes/94-maintenance-factory.md)). Once a week it opens a tracking issue on this repository, and its `drift` agent checks the documentation's concrete claims against the code. Each claim that is wrong now becomes a proposed issue, at most three, labelled `factory:proposed`. A person queues a proposal with `factory:ready` or closes it; the loop never queues its own proposals. The format of every file here is in [`../README.md`](../README.md).

```
factory.yaml                 serves JakobKrzyston/factory-platform; the foreman is drift
agents/drift/agent.md        the one agent: contract issues, read-only tools, the prompt
triggers/weekly/             the schedule: opens the tracking issue (trigger.yaml, issue.md)
triggers/drift/              the label trigger: starts the drift agent (trigger.yaml, comment.md)
scorers/cost/                grades a run by what it cost
```

The chain, from `triggers/`:

| Trigger | Starts on | Agent | Success moves to |
| --- | --- | --- | --- |
| `weekly` | Mondays, UTC (`pnpm queue tick`) | none: opens an issue and adds `factory:drift` | |
| `drift` | `factory:drift` | `drift` (the foreman) | `factory:in-review`, where a person reads the proposals |

The drift agent has the `issues` contract, so its checkout is read-only and its final message is filed as issues: the platform refuses a malformed answer. `factory:drift` is this factory's label alone; `queue route` refuses a label two factories claim in one repository.

## Running it by hand

- `pnpm queue tick` opens this week's tracking issue if the schedule is due and none is open.
- Or open an issue yourself and add the label `factory:drift`.
- `pnpm queue setup JakobKrzyston/factory-platform` creates the labels first.

## Adding a second loop

A loop is one agent and two triggers. Add `agents/<loop>/agent.md` with the `issues` contract, `triggers/<loop>-schedule/` holding a schedule `trigger.yaml` and `issue.md`, and `triggers/<loop>/` holding a label `trigger.yaml` and `comment.md`. Give the new label a name no other factory uses. Run `pnpm validate-factory factories/maintenance`. Add one loop at a time, once the earlier one's proposals are trusted.
