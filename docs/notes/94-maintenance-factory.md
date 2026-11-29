# 94: the maintenance factory

## Expected

A third factory made by copying `factories/docs` (and `factories/code`), as definitions only. Nothing outside `factories/` should need to change.

## What happened

`factories/maintenance/` differs from `factories/code`:

- One agent, `drift`, with the `issues` contract, read-only tools (`Bash, Read`) and a budget of $1 and 600 seconds, instead of four agents. It needs no skills folder, because the `issues` contract has no skill requirement.
- Two triggers: `weekly`, a schedule trigger (`title` is required, and the issue text left it out), and `drift`, a label trigger whose `next` is `factory:in-review`, so the chain is one agent long and ends with a person.
- One scorer, `cost`, copied from the code factory. The others grade pull requests, which this factory does not make.
- Its label, `factory:drift`, is not a trigger label of the code or docs factory.

Nothing outside `factories/` needed to change. Finding for the platform: none. The two documentation files that list factories, `factories/README.md` and `docs/ARCHITECTURE.md`, were updated.

## The first local run

To be filled in by the owner. Not run by the implementing agent, which has no network or credentials.

Run `FACTORY=maintenance scripts/run-issue.sh drift <tracking issue URL>` and record:

- Cost:
- Wall time:
- Each proposal, and whether a person checking it against the code agrees the document is wrong:

After merge, `pnpm queue setup JakobKrzyston/factory-platform` creates `factory:drift` and `factory:proposed`. Judge the first two weeks of proposals here: if fewer than half are right, the prompt needs work before a second loop is added.
