---
measure: outcome
---
Did the spec or review say what it should? The share, from 0 to 1, of the points the case's `## Expected outcome` sets for the stage that the answer meets. A point met in part counts half.

It grades spec and review runs that handed off a spec, a review or a question. Claude Haiku reads the issue, the expected outcome and the answer, lists the stage's points in the expected outcome's own words, and marks each met, partly or missed. Bonuses and findings the case says neither add nor subtract are not points, so a review is not marked down for raising more than the case lists. Its prompt is in `platform/scorers/judges.ts`, where a change to this factory cannot reach it.

The reason gives the points met and the judge's one sentence on what was missed.
