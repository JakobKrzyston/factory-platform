# Factory Platform

A software factory built in the open, one measured stage at a time.

A software factory takes a labelled GitHub issue and returns a reviewed pull request without a person watching. This repository is the factory, the shared platform under it (queue, gates, run log, benchmark), and the record of what each stage cost and changed. It is also its own first customer: every requirement in the plan is a ticket the factory will eventually work.

## How it works

Add `factory:ready` to an issue. Four agents run in turn, each a separate, confined headless Claude Code call on a fresh GitHub Actions runner, and each success adds the label that starts the next.

```mermaid
flowchart LR
    I([Issue]) -->|factory:ready| T[Triage<br/>Haiku]
    T -->|factory:spec| S[Spec<br/>Sonnet]
    S -->|factory:implement| M[Implement<br/>Sonnet]
    M -->|factory:review| R[Review<br/>Sonnet]
    R -->|factory:in-review| H{{Human merges}}
    R -.->|blocking finding,<br/>at most twice| M

    G1[/"Gate: typecheck, lint, tests,<br/>PR states risk and evidence"/] -.-> M
    G2[/"Gate: every finding<br/>cites a rule"/] -.-> R
    T & S & M & R -.->|question or failure| N([factory:needs-human])
```

- **Triage** sizes the work, **spec** plans it, **implement** opens a draft PR, **review** comments on it having seen only the spec and the diff.
- A role that hits a question stops at `factory:needs-human` with a comment. Answer it and re-add the label.
- A review with a `blocking` finding sends the PR back to implement, at most twice; a third goes to `factory:needs-human` (#91). A second reviewer from another model family adds an advisory comment (#113).
- The factory can open a PR but can never approve or merge one. A PR whose reviewed head has no `blocking` finding, green checks and no open review thread carries `merge-ready`, and `pnpm queue approve` merges those you confirm, as yourself (TL-34, #143).
- For a change to documentation only, add `factory:docs` instead. The docs factory runs the same four roles with prompts for documentation, and its labels are `factory:docs-spec`, `factory:docs-implement` and `factory:docs-review` (TL-19).
- Every Monday the maintenance factory opens an issue and proposes up to three more: places where the documentation says one thing and the code does another. Nothing is queued until a person adds `factory:ready` to a proposal (#94, [`factories/maintenance/`](factories/maintenance/README.md)).
- Every Monday the meta factory opens an issue and proposes one change to another factory's definitions, aimed at that factory's worst metric in the run log. The draft PR names the metric and the direction it should move, touches nothing outside `factories/`, and is benchmarked before and after like any other change to a factory (TL-22, [`factories/meta/`](factories/meta/README.md)).
- Every Monday the personal factory opens an issue and posts a research digest on it: the week's papers and Claude Code changes that bear on this project, from feeds the platform fetches, since agents have no network. Its work ends in a comment, not a PR (TL-24, [`factories/personal/`](factories/personal/README.md)).

## The layers

```mermaid
flowchart TB
    subgraph F["factories/ — definitions only (Markdown and YAML)"]
        A[agents] ~~~ TR[triggers] ~~~ SC[scorers] ~~~ SK[skills]
    end
    subgraph P["platform/ — code shared by every factory"]
        Q[queue] ~~~ GA[gates] ~~~ RL[run log] ~~~ D[dashboard] ~~~ B[bench]
    end
    subgraph E["evidence"]
        BM[benchmark/] ~~~ ST[standards/] ~~~ NT[docs/notes/]
    end
    F -->|run by| P
    P -->|a row per run| E
    E -.->|meta-factory proposes changes,<br/>the benchmark must agree| F
```

There are five factories: `code`, `docs`, `maintenance`, `meta` and `personal`. Creating one is copying a directory under `factories/`, and `pnpm split-factory` divides one by moving agent and trigger folders (TL-21). The docs factory is a copy of the code factory with its agents and triggers edited, and no file outside `factories/` had to change for it to run ([note](docs/notes/19-second-factory.md)). Nothing in `platform/` names a factory. The replay harness and the `tests` and `scope` scorers still name the code factory's roles, so a copy keeps those names.

## Key design decisions

Each is argued in full, with what was rejected, in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

| Decision | Why |
| --- | --- |
| **Humans merge.** Two rulesets on `main` and a factory GitHub App with no approve or merge rights. | Automated review cannot approve, but its `blocking` finding holds a factory PR until the owner overrides it (TL-34). `pnpm check-merge-gate` proves the App is refused. |
| **The queue is GitHub issue labels.** | State is visible in the issue timeline and needs no service to run. |
| **A run is one confined agent.** Temporary clone, OS sandbox, no network, no git or GitHub access; the script commits and opens the PR. | Nobody is there to answer a permission prompt, and the output lands in a public PR. |
| **Guidance plus gates.** Prompts and skills make good output likely; Stop hooks make bad output impossible to hand in. | Hooks run outside the model, so they cannot be talked out of. |
| **The reviewer gets a fresh context.** Only the spec and the diff: no issue thread, no PR description, no transcript. | The author's account of a change should not steer its review. |
| **Review comments become rules.** Human comments are collected weekly; a person promotes each to `standards/rules.md`, and the reviewer must cite them. | The factory learns the repository's habits, but only ones a person chose. |
| **Every run is a row.** Factory, role, model, tokens, cost, wall time, checks, findings, rework. | A change is judged by numbers, and the dashboard is a static page over that table. |
| **Benchmark before belief.** Past issues from this repository, replayed against any factory version and scored. | One good result proves nothing about a prompt, model or gate. |
| **Factories are data.** An agent names one of seven contracts (`note`, `spec`, `pull-request`, `review`, `issues`, `meta`, `digest`) that fixes its inputs, gate and output together. | A definition, which the meta-factory may edit, cannot open a PR with no gate. |
| **One idea per stage.** | If two ideas land together, the log cannot tell them apart. |

## Status

| Stage | Idea | |
| --- | --- | --- |
| 1 | One run: one agent, one issue, one PR (TL-4) | built |
| 2 | Gates the agent cannot skip (TL-5) | built |
| 3 | Label queue and human merge gate (TL-6, TL-10) | built |
| 4 | Separate roles, self-explaining PRs, standing rules (TL-7 to TL-9) | built |
| 5 | Run log and dashboard (TL-11 to TL-13) | built |
| 6 | Benchmark, replay harness, scorers (TL-14 to TL-16) | built |
| 7 | Extract: factories as directories on a shared platform (TL-17 to TL-21) | built |
| 8 | Meta-factory: proposes factory changes, must beat the benchmark (TL-22 to TL-24) | built |
| Since | Review gate on factory PRs, distress lines grouped by platform area, webhook health check (TL-33 to TL-35) | built |
| Next | Chat front door: needs-human moments reach one channel, and runs start from it (TL-36, TL-37) | planned |

The plan with acceptance criteria is [`docs/PLAN.md`](docs/PLAN.md), rendered from [`docs/roadmap.ts`](docs/roadmap.ts) and reconciled against merged PRs by [Throughline](https://github.com/JakobKrzyston/throughline-roadmap); the [live roadmap](https://throughline-factory-view.vercel.app/p/factory) shows the result. Each stage ends with a note in [`docs/notes/`](docs/notes/): what was expected, what happened, what the numbers said.

## Try it

Needs macOS, Node 22, pnpm, `claude`, `gh` (logged in), `git`, `jq` and `perl`.

```sh
pnpm install
cp .env.example .env.local   # set ANTHROPIC_API_KEY

# run one agent on one issue: triage, spec, implement or review
scripts/run-issue.sh <agent> https://github.com/<owner>/<repo>/issues/<n>
# FACTORY picks the factory under factories/; default is code
FACTORY=docs scripts/run-issue.sh <agent> https://github.com/<owner>/<repo>/issues/<n>

pnpm queue status <owner/repo>    # what is waiting on you; the hourly "Waiting on you" issue posts it (platform/queue/README.md)
pnpm queue approve <owner/repo>   # approve and merge the merge-ready factory PRs you confirm, as yourself
pnpm dashboard                    # cost, time, gate pass rate and rework, from the run log
pnpm bench <factory> <git-ref>    # replay the benchmark against a factory version
pnpm bench-gate main <branch> --out comment.md   # the meta-PR gate: benchmark before and after, compare
pnpm standards collect            # gather last week's human review comments as draft rules
pnpm validate-factory factories/<name>   # check a factory before it merges
pnpm split-factory <from> <to> --agents a,b   # move agents and their triggers into a new factory
```

To queue work on GitHub Actions instead, run `pnpm queue setup <owner/repo>` once and add `factory:ready` to an issue. [factory-sample](https://github.com/JakobKrzyston/factory-sample) is the practice repository.

## Where things are

| Path | What | Read |
| --- | --- | --- |
| `factories/` | One directory per factory: agents, triggers, scorers, skills, reviewers | [`factories/README.md`](factories/README.md) |
| `platform/` | Queue, gates, run log, dashboard, bench, scorers, proposals, meta brief, feed digest, cross-family review, distress, health checks, MCP gateway | [`platform/README.md`](platform/README.md) |
| `benchmark/` | Past issues with expected outcomes | [`benchmark/README.md`](benchmark/README.md) |
| `standards/` | Rules the review agent applies | [`standards/README.md`](standards/README.md) |
| `scripts/` | `run-issue.sh` and the other one-command entry points | |
| `docs/` | Roadmap, plan, architecture, stage notes | |

## Credits

The engineering discipline (domain language, specs, gates before accelerators, review as the brakes) follows Matt Pocock's *Software Factories for Real Engineers* and his [skills](https://github.com/mattpocock/skills). The factory-as-files layout and the measurement loop follow Warp's [Factories](https://docs.warp.dev/factories/) and their [examples](https://github.com/warpdotdev/warp-factory-examples). The platform-versus-product split borrows from Legora's primitives approach.

## License

MIT.
