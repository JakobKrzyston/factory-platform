/** Reads a factory's agent definition, `factories/<name>/agents/<agent>/agent.md`: settings as `key: value`
 *  lines between `---` fences, then the agent's system prompt. Exports parseAgent, TOOLS and CONTRACTS; run as a
 *  CLI by run-issue.sh, it prints the definition as JSON.
 *
 *  tsx platform/agents/agent.ts <agent.md> */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The tools an agent may be given. run-issue.sh confines exactly these (Read, Edit and Write to the clone,
 *  Bash to the OS sandbox); any other tool, such as WebFetch, would run unconfined, so a definition naming one
 *  is refused rather than run. */
export const TOOLS = ["Bash", "Edit", "Read", "Write"] as const;

/** The platform's contracts with an agent (TL-18): what run-issue.sh gives it, how its answer is gated and
 *  where the answer goes. An agent names one, so the script never needs to know the agent's name.
 *    note          the issue and its comments; prints the answer, which the queue posts on the issue
 *    spec          as note, with the answer headed by the spec marker a review contract finds it by
 *    pull-request  as note, with the checks and description gate; opens a draft PR
 *    review        the latest spec and the PR's diff only; citation gate; comments on the PR
 *    issues        as note, with a read-only checkout (no Edit or Write); proposals gate; each proposal is filed as an
 *                  issue labelled factory:proposed, which a person may queue
 *    meta          as note, with a brief naming the run log's worst metric; the checks, description, hypothesis and
 *                  scope gates; opens a draft PR that changes only the target factory's definitions (TL-22)
 *    digest        as note, with a read-only checkout and the items of the definition's `sources`, which the platform
 *                  fetches; links gate; prints the digest, which the queue posts on the issue (TL-24) */
export const CONTRACTS = ["note", "spec", "pull-request", "review", "issues", "meta", "digest"] as const;

/** One agent's settings and prompt. */
export type Agent = {
  description: string;
  contract: (typeof CONTRACTS)[number];
  model: string;
  tools: (typeof TOOLS)[number][];
  budget_usd: number;
  time_limit_seconds: number;
  /** A digest agent's feeds: the URLs run-issue.sh fetches for it, since the agent itself has no network. */
  sources?: string[];
  prompt: string;
};

/** Parses an agent.md file.
 *
 *  Args:
 *    text: the file's contents.
 *  Returns: the agent's settings and its prompt, the text after the closing fence.
 *  Raises: if the fences are missing, a setting is missing, unknown or invalid, the contract is not in
 *  CONTRACTS, a tool is not in TOOLS, Read is not among the tools, an issues or digest agent has Edit or Write, a digest
 *  agent has no `sources` or another agent has some, a source is not an http(s) URL, or the prompt is empty. */
export function parseAgent(text: string): Agent {
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error("agent.md must start with settings between --- lines");
  const settings = new Map<string, string>();
  for (const line of match[1].split("\n")) {
    const [, key, value] = line.match(/^(\w+):\s*(.*?)\s*$/) ?? [];
    if (!key) throw new Error(`not a "key: value" line: ${line}`);
    settings.set(key, value);
  }

  const known = ["description", "contract", "model", "tools", "budget_usd", "time_limit_seconds", "sources"];
  const unknown = [...settings.keys()].filter((key) => !known.includes(key));
  if (unknown.length > 0) throw new Error(`unknown settings: ${unknown.join(", ")}`);
  const required = (key: string) => {
    const value = settings.get(key);
    if (!value) throw new Error(`missing setting: ${key}`);
    return value;
  };
  const positive = (key: string) => {
    const value = Number(required(key));
    // Finite too: JSON has no Infinity, so it would reach claude as --max-budget-usd null.
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${key} must be a positive number`);
    return value;
  };
  // The time limit is a perl alarm(), which takes whole seconds.
  const seconds = positive("time_limit_seconds");
  if (!Number.isInteger(seconds)) throw new Error("time_limit_seconds must be a whole number");

  const contract = required("contract");
  if (!(CONTRACTS as readonly string[]).includes(contract)) throw new Error(`contract must be one of ${CONTRACTS.join(", ")}; got ${contract}`);

  const tools = required("tools").split(",").map((tool) => tool.trim());
  const unconfined = tools.filter((tool) => !(TOOLS as readonly string[]).includes(tool));
  if (unconfined.length > 0) throw new Error(`tools must be among ${TOOLS.join(", ")}; got ${unconfined.join(", ")}`);
  // Every agent is handed a clone to read, and run-issue.sh's allowed-tools list starts from Read.
  if (!tools.includes("Read")) throw new Error("tools must include Read");
  // An issues or digest agent only reads: what it hands in is filed or posted by run-issue.sh, not written by the agent.
  if ((contract === "issues" || contract === "digest") && tools.some((tool) => tool === "Edit" || tool === "Write")) {
    throw new Error(`${contract === "issues" ? "an" : "a"} ${contract} agent may not have Edit or Write`);
  }
  // Fetched by run-issue.sh outside the sandbox, so only a digest agent may name them, and it must.
  const sources = settings.has("sources") ? required("sources").split(",").map((source) => source.trim()) : undefined;
  if (contract === "digest" && !sources) throw new Error("a digest agent needs sources: the feeds the platform fetches for it");
  if (contract !== "digest" && sources) throw new Error("only a digest agent may have sources");
  const notUrl = (sources ?? []).filter((source) => !/^https?:$/.test(URL.parse(source)?.protocol ?? ""));
  if (notUrl.length > 0) throw new Error(`sources must be http or https URLs; got ${notUrl.join(", ")}`);
  const prompt = match[2].trim();
  if (!prompt) throw new Error("the prompt after the settings is empty");

  return {
    description: required("description"),
    contract: contract as Agent["contract"],
    model: required("model"),
    tools: tools as Agent["tools"],
    budget_usd: positive("budget_usd"),
    time_limit_seconds: seconds,
    ...(sources && { sources }),
    prompt,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path] = process.argv.slice(2);
  if (!path) {
    console.error("usage: agent.ts <agent.md>");
    process.exit(2);
  }
  console.log(JSON.stringify(parseAgent(readFileSync(path, "utf8"))));
}
