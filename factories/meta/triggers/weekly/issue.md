This is the factory's weekly improvement proposal. The meta factory opened this issue itself, on its schedule; no person asked for it.

The platform reads the run log and picks the worst metric of the last four weeks: the factory whose checks pass rate, review pass rate or rework rate has the largest share of outcomes that went wrong. The improve agent then changes that factory's definitions under `factories/`, and nothing else, to move the metric, and opens a pull request whose title and footer name the metric and the direction it should move, with a one-paragraph hypothesis.

The benchmark gate compares the factory before and after the change and posts the comparison on the pull request. Nothing merges automatically: a person reads the hypothesis and the comparison, then merges the pull request or closes it. If no metric qualifies, the agent's comment on this issue says why.
