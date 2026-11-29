/** The platform areas a distress line is grouped into (TL-33, #136). They live here, in platform/, so that a meta-PR,
 *  which may change only factories/, cannot redefine the areas it is judged by. The criteria follow
 *  docs/notes/102-decision-models.md, candidate 5. Exports AREAS, AREA_IDS and UNSORTED. */

/** The area id and the criterion the decision model reads, in order. */
export const AREAS: { id: string; criterion: string }[] = [
  { id: "dontask", criterion: "Claude Code's don't-ask mode refused a Bash command, such as a heredoc, a sed edit or an inline Python edit." },
  { id: "tsx_ipc", criterion: "The sandbox denies the socket tsx needs for its IPC pipe (listen EPERM), so a tsx command could not run." },
  { id: "dotfiles", criterion: "A read or a command, such as grep or biome lint, hit permission denied on dotfiles or on .claude/." },
  { id: "git", criterion: "A git operation failed, such as a read-only repository, a missing ref or a refused commit." },
  { id: "github", criterion: "The gh CLI or GitHub was unreachable or unauthenticated." },
  { id: "verification", criterion: "The spec's verification command cannot pass, or its result cannot be checked." },
  { id: "budget", criterion: "The run's cost, turn or time budget got in the way." },
  { id: "instructions", criterion: "The instructions are silent, unclear or contradict each other on what to do." },
  { id: "none", criterion: "Not an environment problem at all." },
];

export const AREA_IDS: string[] = AREAS.map((a) => a.id);

/** Where a line goes when the model is unsure, refuses, does not answer or cannot be asked. It is not an area. */
export const UNSORTED = "unsorted";
