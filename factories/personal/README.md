# Factory: personal

The fifth factory, and the first whose work is not about code (TL-24; what had to change and why is in [`docs/notes/24-personal-factory.md`](../../docs/notes/24-personal-factory.md)). Once a week it opens a tracking issue on this repository, the platform fetches the feeds its `digest` agent names, and the agent posts a short research digest on the issue: the week's arXiv papers on agents in software engineering that bear on this project, and the Claude Code changes that touch the factory's scripts. The format of every file here is in [`../README.md`](../README.md).

```
factory.yaml                 serves JakobKrzyston/factory-platform; the foreman is digest
agents/digest/agent.md       the one agent: contract digest, Read only, its sources, the prompt
triggers/weekly/             the schedule: opens the tracking issue (trigger.yaml, issue.md)
triggers/digest/             the label trigger: starts the digest agent (trigger.yaml, comment.md)
scorers/cost/                grades a run by what it cost
```

The chain, from `triggers/`:

| Trigger | Starts on | Agent | Success moves to |
| --- | --- | --- | --- |
| `weekly` | Mondays, UTC (`pnpm queue tick`) | none: opens an issue and adds `factory:digest` | |
| `digest` | `factory:digest` | `digest` (the foreman) | `factory:in-review`, where a person reads the digest and closes the issue |

The agent has the `digest` contract. It has `Read` and nothing else, and no network. `scripts/run-issue.sh` fetches the URLs in its `sources` setting before the agent starts, keeps the last seven days' items, and puts them in its prompt as outside data. A digest with a link that is not one of those items is not posted (`platform/digest/`). The tracking issue must be closed for next Monday's to open, because a schedule trigger does not open a second issue while one with its title is open.

Everything it writes lands on a public issue, so this factory takes only public feeds. Personal admin needs a private place to post first (TL-36).

## Running it by hand

- `pnpm queue tick` opens this week's tracking issue if it is Monday and none is open.
- Or open an issue yourself and add the label `factory:digest`.
- Locally: `FACTORY=personal scripts/run-issue.sh digest <issue URL>` prints the digest and posts nothing.
- `pnpm queue setup JakobKrzyston/factory-platform` creates the label first.

## Changing the feeds

Edit `sources` in `agents/digest/agent.md`: comma-separated `http` or `https` URLs of RSS or Atom feeds. A feed that cannot be fetched, or is not a feed, fails the run before the agent starts, so the run costs nothing. The prompt says what to pick from the items; change both together.
