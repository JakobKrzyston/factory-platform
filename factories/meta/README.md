# Factory: meta

The fourth factory, cut down from [`../maintenance/`](../maintenance/) to one weekly loop (TL-22; what changed and why is in [`docs/notes/22-meta-agent.md`](../../docs/notes/22-meta-agent.md)). Once a week it opens a tracking issue on this repository. The platform then reads the run log and picks the worst metric of another factory, and the `improve` agent changes that factory's definitions to move it. The result is one draft pull request whose title and footer name the metric and the direction it should move, with a one-paragraph hypothesis. The benchmark gate (TL-23) compares the factory before and after, and a person merges or closes the pull request. The format of every file here is in [`../README.md`](../README.md).

```
factory.yaml                 serves JakobKrzyston/factory-platform; the foreman is improve
agents/improve/agent.md      the one agent: contract meta, the prompt
skills/pr-description/       how the pull request explains itself, appended by the meta contract
triggers/weekly/             the schedule: opens the tracking issue (trigger.yaml, issue.md)
triggers/improve/            the label trigger: starts the improve agent (trigger.yaml, comment.md)
scorers/cost/                grades a run by what it cost
```

The chain, from `triggers/`:

| Trigger | Starts on | Agent | Success moves to |
| --- | --- | --- | --- |
| `weekly` | Mondays, UTC (`pnpm queue tick`) | none: opens an issue and adds `factory:improve` | |
| `improve` | `factory:improve` | `improve` (the foreman) | `factory:in-review`, where a person reads the pull request |

What this factory decides and what the platform decides:

- **The platform picks the metric**, not the agent (`platform/meta/meta.ts`). Of the checks pass rate, review pass rate and rework rate of each other factory over the last 28 days, with at least 5 outcomes, it takes the one with the largest share that went wrong. This factory is never its own target. When nothing qualifies, no agent runs and the comment says why.
- **The platform holds the scope.** The agent may change only the target factory's `agents/`, `skills/` and `README.md`: what its agents do, not which agents run (`triggers/`, `factory.yaml`) or how the work is graded (`scorers/`). When the target is the review pass rate, its review agents are out of scope too. Its file tools reach only those paths. The stop hook refuses a change outside it, the run opens no pull request if one is left, and the benchmark gate fails a `factory/issue-<n>-meta-...` branch that changes anything outside `factories/`.
- **This factory writes the prompt.** How the agent looks for a cause, how small a change it makes and what its hypothesis says are in `agents/improve/agent.md`, which a person may change like any definition.

## Running it by hand

- `pnpm queue tick` opens this week's tracking issue if the schedule is due and none is open. So the loop waits while last week's issue is open: merging the PR closes it, and otherwise a person closes it after reading the PR or the "No metric to improve" comment.
- Or open an issue yourself and add the label `factory:improve`.
- `pnpm queue setup JakobKrzyston/factory-platform` creates the label first.
- Locally, `FACTORY=meta scripts/run-issue.sh improve <issue URL>` reads the run log `DATABASE_URL` names, or `.runlog/runlog.db`.
