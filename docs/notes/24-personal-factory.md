# 24: a personal factory on the same primitives

## Expected

A factory whose work is not code, made the way the maintenance factory was: a folder under `factories/`, a schedule trigger, one agent, and nothing outside `factories/` changed. I picked a weekly research digest because it is useful and public. Personal admin was the other option in the requirement, and it would have had to post private material on a public issue.

## Happened

Definitions alone were not enough. The first platform assumption that failed was the most basic one: an agent's only input is the issue and a clone. A digest needs outside material, and no agent can reach the network. That is deliberate: `WebFetch` would run outside the confinement, so `parseAgent` refuses it, and Bash's sandbox has no network. Allowing `WebFetch` for one contract would have let a page's text steer an agent that can read the clone and send it anywhere. Instead the platform does the fetching, the same split the meta brief already uses:

- A seventh contract, `digest`, and an agent setting, `sources`, that only a `digest` agent may have and that it must have (`platform/agents/agent.ts`).
- `platform/digest/digest.ts` fetches each feed before the clone and outside the sandbox, reads RSS or Atom with no new dependency, keeps the last 7 days and at most 100 items a feed, and writes the items into the prompt as outside data. A feed that fails ends the run before an agent starts.
- A links gate: the Stop hook and the check after the run refuse a digest that links to anything the platform did not fetch, or to more than 10 things. An unattended digest's likeliest harm is a confident link to a paper that does not exist, so that is the guard (rule 3). As first merged (#153) it matched only lower-case `http://` and `https://`, so `www.evil.test`, `HTTPS://...`, `[x](//evil.test/p)` and a bare `arxiv.org/abs/...` passed. A probe after the merge found that, and the gate now reads a link however it is written.
- `factories/personal/` itself: one agent, `Read` only, Sonnet, $1 and 600 s, and two triggers, a weekly schedule and `factory:digest`, whose `next` is `factory:in-review`.

The queue, the workflows, the run log and its schema, the validator and the schedule needed no change.

## Which platform assumptions were pull-request-specific

Loosened in this stage:

| Assumption | Where | What changed |
| --- | --- | --- |
| An agent's input is the issue, its comments and a clone of the repository | `run-issue.sh` | A `digest` agent also gets the items of feeds the platform fetched. The agent is still offline. |
| A gate checks code or the shape of a code answer (checks, verification, description, citations, proposal format) | `platform/gates/`, `standards/`, `proposals/` | A gate can check an answer against the run's own inputs: every link must be a fetched item's. |
| A run can be replayed from a commit, so every factory can be benchmarked | `platform/bench/` | Live feeds cannot be pinned, so a `digest` agent with `REPLAY` fails at once, as `meta` does. The factory's only scorer is `cost`. |

Held, and still shaped by pull requests. Recorded, not changed:

| Assumption | Where | Effect on the personal factory |
| --- | --- | --- |
| Work is a GitHub issue in a repository the factory serves, and output is posted there | `factory.yaml`, `queue report` | Every digest is public. Personal admin cannot run until there is a private place to post (TL-36). |
| `done` means the factory's PR merged | `queue done`, `factory.yml`'s `done` job | A digest issue a person closes keeps `factory:in-review`, as the maintenance factory's issues already do. The step logs `not done` and fails nothing. |
| Every chain ends at `factory:in-review` | `platform/factory/factory.ts` | It works: the review is a person reading the digest. The issue must be closed, or the next Monday's tick opens nothing, since a schedule trigger skips a title that is still open. |
| The run log's measures are about pull requests (`pr`, `checks_passed`, `review_findings`, `rework`) | `platform/runlog/`, dashboard, `platform/meta/` | A digest row has cost, tokens, time, outcome and distress, and nothing else. The meta-agent's candidate metrics are all pull-request rates, so it never targets this factory. |
| Every run clones the repository and installs its dependencies | `run-issue.sh` | The prompt names five files to read, and the run pays for a full clone and `pnpm install`. Not measured yet. |

## What the numbers said

Measured without an API key, by fetching the factory's real sources through `digest.ts` on 2026-11-29:

- arXiv `cs.SE` with "agent" in the abstract: 100 entries returned, 45 inside the 7-day window.
- Claude Code releases: 10 entries returned, 2 inside the window.
- The rendered items come to 64,605 bytes, about 16k tokens of prompt before the agent reads anything, small against the $1 budget.

## The first scheduled run

To be filled in by the owner. The implementing agent had no `ANTHROPIC_API_KEY` and no factory App token.

After merge, `pnpm queue setup JakobKrzyston/factory-platform` creates `factory:digest`. The next Monday's tick at 06:41 UTC opens `Weekly research digest (<date>)`, or run the `Factory schedule` workflow by hand on a Monday. Record:

- The run log row: `factory = 'personal'`, `role = 'digest'`, outcome, cost, wall time. Two scheduled runs, from `runlog.runs` in Neon:

  | Issue | Date | Status | Cost | Wall time | Factory run |
  | --- | --- | --- | --- | --- | --- |
  | #162 | 2026-11-30 | done | $0.230046 | 19 s | 46498357998 |
  | #186 | 2026-12-07 | done | $0.284105 | 42 s | 47908584785 |

  Both comments have the `## Papers` and `## Claude Code` sections. Every content link is an `arxiv.org/abs` page or a Claude Code release; the only other link is the footer's link to the run. The 06:41 UTC cron fires hours late: the runs started at 19:43 and 20:12 UTC.
- Whether a person reading the five papers agrees each bears on this project.
