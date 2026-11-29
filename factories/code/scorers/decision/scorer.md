---
measure: decision
---
Did triage make the right call? The probability, from 0 to 1, that the triage answer reaches what the case's `## Expected outcome` asks of triage: pass the issue on with a note, or stop and ask the question the case names.

It grades triage runs that handed off a note or a question. A decision model, TypeSafe's Jev on OpenRouter, reads the issue, the expected outcome and the answer, and answers one yes-or-no question with a calibrated probability. The same answer moves by a few hundredths between calls, so most of the spread between two benchmark runs is the answers', not the judge's (docs/notes/130-outcome-scorer.md). Its question is in `platform/scorers/judges.ts`, where a change to this factory cannot reach it.

The reason gives the model version and the probability. The model writes no explanation of its own.
