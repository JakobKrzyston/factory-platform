/** The meta contract's gates on the agent's answer (TL-22): the change stays in its scope, and the description has a
 *  one-paragraph Hypothesis. Apart from meta.ts so the stop hook loads no run log code. Exports Scope, scopeProblems
 *  and hypothesisProblems. */
import { sections } from "../gates/pr-description";

/** Where the meta-agent may write: paths (folders end in /) of one factory, minus what grades the work. */
export type Scope = { allowed: string[]; denied: { path: string; why: string }[] };

/** Lists the changed paths outside a scope.
 *  Args: paths: repository-relative paths that changed; scope: from scopeFor.
 *  Returns: one sentence per path outside the allowed folder or inside a denied one; empty when the change is in scope. */
export function scopeProblems(paths: string[], scope: Scope): string[] {
  return paths.flatMap((path) => {
    if (!scope.allowed.some((allowed) => path.startsWith(allowed))) return [`${path} is outside ${scope.allowed.join(", ")}.`];
    const denied = scope.denied.find((d) => path.startsWith(d.path));
    return denied ? [`${path} is under ${denied.path}, which you may not change: ${denied.why}.`] : [];
  });
}

/** Lists what a meta-agent's description lacks: a `## Hypothesis` section of exactly one paragraph.
 *  Args: body: the agent's final message.
 *  Returns: one sentence per problem; empty when it passes. */
export function hypothesisProblems(body: string): string[] {
  const hypothesis = [...sections(body)].find(([heading]) => heading.startsWith("hypothesis"))?.[1].trim();
  if (hypothesis === undefined) return ["There is no Hypothesis section."];
  if (!hypothesis) return ["The Hypothesis section is empty."];
  if (/\n\s*\n/.test(hypothesis)) return ["The Hypothesis section must be one paragraph."];
  return [];
}
