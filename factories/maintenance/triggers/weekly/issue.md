This is the factory's weekly documentation drift check. The maintenance factory opened this issue itself, on its schedule; no person asked for it.

A drift agent reads `docs/ARCHITECTURE.md` and the READMEs and checks what they say about the code (file paths, commands, field names, defaults, limits, exit codes, steps) against the code. For each claim that is wrong now, it proposes a fix.

Its proposals appear as separate issues labelled `factory:proposed`, at most three, the most misleading first. Nothing is queued automatically: a person reads each one, then either adds `factory:ready` to queue it for the code factory or closes it. If nothing is wrong, the agent's comment on this issue says `None.`
