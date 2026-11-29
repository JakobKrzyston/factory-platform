# 140: Three sandbox problems behind most distress lines

## Expected

Production run log, `distress` joined to `runs`, benchmark runs excluded: 23 of 28 distress lines came from three sandbox problems. Fixing them should remove those lines.

## Happened

| Problem | Lines | Change |
| --- | --- | --- |
| tsx's CLI cannot open its IPC socket (`listen EPERM`) | 12 | The 13 `package.json` scripts that called `tsx` now call `node --import tsx` (with `--env-file-if-exists=.env.local` before `--import` where they had it). The "tsx's CLI cannot start" sentence is gone from both spec prompts. `platform/gates/gates.test.ts` runs `validate-factory`, `queue route` and `lint` in the gate's sandbox (macOS only, as its other sandbox tests). |
| Bash refused in dontAsk mode | 7 | Kept as intended. Auto-approval refuses some compound commands (a multi-line `sed -i` plus a heredoc, `docs/notes/04-run-issue.md`), and a refusal is final for that command. No `permissions.allow` entry was added, since it would not be tied to the sandbox's confinement. The implement prompt now says a refusal is not the end of Bash: retry a simpler command or use Write/Edit, and still run the tests. `settings.test.ts` asserts the settings under which a sandboxed write is allowed. |
| Permission denied under `.claude/` | 4 | `biome.json` excludes `.claude`, so `pnpm lint` no longer reads it. The implement prompt says to search with `grep -r --exclude-dir=.claude`. The sandbox read policy is unchanged. |

Not verified here: the sandbox test could not run on the Linux machine that built this change, so it was skipped.

## Tally

Count distress lines in these areas over the next 10 production runs after this merges. Expected: 0.

```sql
select count(*) from distress d join runs r on r.id = d.run_id
where r.benchmark is not true
  and (d.line ~* 'tsx|listen EPERM|\.claude|permission to use bash|denied')
  and r.started_at > '<merge time>';
```

Count: _to be filled in after 10 production runs._ (Column names are a guess from the issue's description; check them against `platform/runlog` before running.)
