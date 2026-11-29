# agents

One folder per role, each holding an `agent.md`. The factory's triggers (`../triggers/`) chain them by label: `factory:ready` starts `triage`, then `factory:spec`, `factory:implement` and `factory:review` start the role of the same name. `scripts/run-issue.sh <agent> <issue-url>` runs one.

| Role | Contract | Given | Produces |
| --- | --- | --- | --- |
| `triage` | `note` | the issue, its comments, a clone it reads but has no Edit tool for | a triage note on the issue, or a question |
| `spec` | `spec` | the issue, its comments (triage note included), a clone without Edit | the spec, as an issue comment headed `<!-- factory:spec -->`, ending in a `## Verification` section: one command that fails now and passes once the change is right, or `None: <why>` |
| `implement` | `pull-request` | the issue and its comments, spec included, a clone it can edit and add files to, the gate | a draft PR |
| `review` | `review` | the spec and the PR's diff only, a clean checkout of the PR's head | a comment on the PR with its findings |

## agent.md

```
---
description: one line, for people
contract: note
model: sonnet
tools: Bash, Read
budget_usd: 2
time_limit_seconds: 900
---
The role's system prompt.
```

- `contract` is `note`, `spec`, `pull-request` or `review`: what the platform gives the agent and does with its answer (`../../README.md`). The script reads it, not the role's name.
- `model` is any name `claude --model` accepts. Changing it is a one-line change, so the benchmark (TL-15) can compare models per role.
- `tools` is a subset of `Bash`, `Edit`, `Read` and `Write`, the four tools `run-issue.sh` confines: the file tools to the clone, Bash to the OS sandbox. Only implement has `Edit` and `Write`; `Write` is how it creates files (#67). Any other tool is refused, since it would run outside the confinement.
- `sources` is for the `digest` contract only, which requires it: comma-separated `http` or `https` feed URLs that `run-issue.sh` fetches for the agent (TL-24). No other contract may have it.
- Every other setting is required, and an unknown one is refused (`platform/agents/agent.ts`).

What each contract receives and what happens to its answer is the platform's, in `run-issue.sh`, and stays the same when a prompt changes. The prompt says what to do with it. The review prompt fixes the format of the findings, and `run-issue.sh` appends `review/skills/cite-standards/SKILL.md`, as one of review's own skills, and then `standards/rules.md`, as the `review` contract's rules. Every list item under the one `## Findings` section cites a rule, `[R-n]`, or says `[no rule]`. A Stop hook and then the script enforce that (`platform/standards/`), and the script's count of those findings is `review_findings`.
