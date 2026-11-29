/** Splits a factory in two (TL-21): moves chosen agents, the triggers that call them and, if named, scorers from
 *  `factories/<from>/` into a new `factories/<to>/`, rewires the labels and validates both results before writing.
 *  Exports splitFactory; as a CLI it takes the names and exits 1 with the reason when it refuses.
 *  It touches nothing under `.runlog/`: run rows keep the factory name they were written with.
 *
 *  pnpm split-factory <from> <to> --agents a,b [--scorers x,y] */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { END, FACTORIES_DIR, type LabelTrigger, isLabelTrigger, readFactories, readFactory } from "./factory";
import { validateFactory } from "./validate";

export type SplitOptions = { agents: string[]; scorers?: string[] };

/** Replaces the value of a top-level `key:` line in a definition file, keeping comments and other lines. */
function setKey(file: string, key: string, value: string): void {
  const text = readFileSync(file, "utf8");
  const line = new RegExp(`^${key}:.*$`, "m");
  if (!line.test(text)) throw new Error(`${file}: has no ${key} line to rewrite`);
  writeFileSync(file, text.replace(line, `${key}: ${value}`));
}

/** Splits `from` into `from` and a new factory `to`.
 *
 *  Args:
 *    root: the directory holding the factories.
 *    from: the factory to split.
 *    to: the new factory's name.
 *    options: the agents to move, which must be a contiguous run at the start or the end of from's chain, and the
 *      scorers to move; the others stay.
 *  Raises: and leaves `root` unchanged, if the selection cannot give two valid single chains, a rework edge crosses
 *  the cut, `to` exists, the new entry label is taken, or either result fails validateFactory. */
export function splitFactory(root: string, from: string, to: string, options: SplitOptions): void {
  for (const name of [from, to]) {
    if (!/^[\w-]+$/.test(name)) throw new Error(`${name}: a factory name is letters, digits, - and _`);
  }
  if (from === to) throw new Error("from and to are the same factory");
  if (existsSync(join(root, to))) throw new Error(`${to} already exists; a split creates a new factory`);
  const source = readFactory(join(root, from));
  const labels = source.triggers.filter(isLabelTrigger);
  const byLabel = new Map(labels.map((t) => [t.label, t]));

  // The chain, from the entry trigger following next.
  const entry = labels.find((t) => !labels.some((o) => o.next === t.label));
  const chain: LabelTrigger[] = [];
  for (let at = entry; at; at = byLabel.get(at.next)) chain.push(at);
  if (labels.length !== chain.length) throw new Error(`${from}: its triggers are not a single chain`);

  const agents = options.agents;
  if (agents.length === 0) throw new Error("--agents names no agent");
  const unknown = agents.filter((a) => !source.agents.includes(a));
  if (unknown.length > 0) throw new Error(`${from} has no agent ${unknown.join(", ")}`);
  const moves = chain.map((t) => agents.includes(t.agent));
  if (!moves.some(Boolean)) throw new Error(`no trigger of ${from} calls ${agents.join(", ")}; nothing to move`);
  if (moves.every(Boolean)) throw new Error(`cannot move the whole chain of ${from}; it would leave nothing behind`);
  // Allowed: moves is true...true false...false, or false...false true...true.
  const startSplit = moves[0];
  const cut = moves.indexOf(!startSplit); // the first trigger of the second run
  for (let i = cut; i < moves.length; i++) {
    if (moves[i] !== !startSplit) {
      throw new Error(
        `cannot cut between ${chain[i - 1].name} and ${chain[i].name}: the moved agents must be a contiguous run at the start or the end of the chain`,
      );
    }
  }
  const moved = new Set(chain.filter((_, i) => moves[i]).map((t) => t.label));
  const tailFactory = startSplit ? from : to;
  const tail = chain.slice(cut);
  const head = chain.slice(0, cut);

  for (const t of labels) {
    if (t.rework !== null && moved.has(t.label) !== moved.has(t.rework)) {
      throw new Error(`cannot split: the rework edge ${t.label} -> ${t.rework} crosses the cut`);
    }
  }

  const oldEntry = tail[0];
  const newLabel = `factory:${tailFactory}`;
  for (const other of readFactories(root)) {
    if (other.repositories.some((r) => source.repositories.includes(r)) && other.triggers.some((t) => isLabelTrigger(t) && t.label === newLabel)) {
      throw new Error(`the new entry label ${newLabel} is already a label of ${other.name}, which serves the same repository`);
    }
  }

  const scorers = options.scorers ?? [];
  for (const scorer of scorers) {
    if (!existsSync(join(root, from, "scorers", scorer, "scorer.md"))) throw new Error(`${from} has no scorer ${scorer}`);
  }

  // Build both results in a staging directory; nothing in root changes until both validate.
  const stage = mkdtempSync(join(tmpdir(), "split-factory-"));
  try {
    const f = join(stage, from);
    const t = join(stage, to);
    cpSync(join(root, from), f, { recursive: true });
    mkdirSync(t);
    cpSync(join(f, "factory.yaml"), join(t, "factory.yaml"));
    if (existsSync(join(f, "skills"))) cpSync(join(f, "skills"), join(t, "skills"), { recursive: true });
    const move = (sub: string, name: string) => {
      mkdirSync(join(t, sub), { recursive: true });
      renameSync(join(f, sub, name), join(t, sub, name));
    };
    for (const agent of agents) move("agents", agent);
    for (const scorer of scorers) move("scorers", scorer);
    // A schedule trigger goes with the label trigger it names.
    for (const trigger of source.triggers) if (moved.has(trigger.label)) move("triggers", trigger.name);

    const file = (trigger: { name: string; label: string }) => join(moved.has(trigger.label) ? t : f, "triggers", trigger.name, "trigger.yaml");
    // The head half ends at a human.
    setKey(file(head[head.length - 1]), "next", END);
    // The tail half starts on its own label, wherever the old one was used.
    for (const trigger of source.triggers) {
      if (trigger.label === oldEntry.label) setKey(file(trigger), "label", newLabel);
      else if (isLabelTrigger(trigger) && trigger.rework === oldEntry.label) setKey(file(trigger), "rework", newLabel);
    }
    setKey(join(startSplit ? f : t, "factory.yaml"), "foreman", oldEntry.agent);

    const problems = [from, to].flatMap((name) => validateFactory(join(stage, name)).map((p) => `${name}: ${p}`));
    if (problems.length > 0) throw new Error(`the split would leave an invalid factory:\n${problems.map((p) => `  - ${p}`).join("\n")}`);

    cpSync(t, join(root, to), { recursive: true });
    rmSync(join(root, from), { recursive: true });
    cpSync(f, join(root, from), { recursive: true });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const take = (name: string): string[] | undefined => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const value = args[i + 1] ?? "";
    args.splice(i, 2);
    return value.split(",").filter(Boolean);
  };
  const agents = take("--agents");
  const scorers = take("--scorers");
  if (args.length !== 2 || !agents) {
    console.error("usage: pnpm split-factory <from> <to> --agents a,b [--scorers x,y]");
    process.exit(2);
  }
  try {
    splitFactory(FACTORIES_DIR, args[0], args[1], { agents, scorers });
    console.log(`split ${args[0]} into ${args[0]} and ${args[1]}; both are valid`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
