/** The owner's batch pass over `merge-ready` pull requests (#143): shows each one with its size, risk line and
 *  review findings, and approves and merges the ones the owner confirms, with the owner's own `gh` login.
 *  Exports approvePass, summary and the Github seam it runs against; `pnpm queue approve <owner/repo>` runs it.
 *
 *  Every PR is judged again at its current head before it is shown, and the approval and the merge are both
 *  pinned to that head, so a push after the label was set cannot be merged unseen. */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";

import { agentPart, type Head, LABEL, notReady, readHead, setLabel } from "../gates/merge-ready";
import { sections } from "../gates/pr-description";
import { checkReview, parseRules, RULES_PATH, type Rule } from "../standards/standards";
import { gh } from "./queue";

/** Everything the pass reads from and writes to GitHub, so a test can stand in for it. */
export interface Github {
  /** The signed-in account. Throws when the token cannot read `/user`, as an App installation token cannot. */
  viewer(): { login: string; type: string };
  /** The open pull requests carrying the label. */
  labelled(): number[];
  read(number: number): Head;
  unlabel(number: number): void;
  /** Marks a draft ready for review: run-issue.sh opens every factory PR as a draft. */
  ready(number: number): void;
  approve(number: number, sha: string): void;
  merge(number: number, sha: string): void;
}

/** Words one pull request for the owner: what it is, how big, its risk and what the review found.
 *
 *  Args:
 *    head: the pull request and what was read at its head.
 *    rules: the standing rules, which checkReview needs to read the findings.
 *  Returns: the lines to print. */
export function summary(head: Head, rules: Rule[]): string[] {
  const { pr } = head;
  const risk = [...sections(agentPart(pr.body ?? ""))].find(([heading]) => heading.startsWith("risk"))?.[1] ?? "";
  const riskLine = risk.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "(no risk line)";
  const findings = head.reviewComment ? checkReview(head.reviewComment, rules).findings : [];
  const count = (severity: string) => findings.filter((f) => f.severity === severity).length;
  return [
    `#${pr.number} ${pr.title}`,
    `  ${pr.html_url}`,
    `  +${pr.additions} -${pr.deletions} in ${pr.changed_files} file${pr.changed_files === 1 ? "" : "s"}, head ${pr.head.sha.slice(0, 7)}`,
    `  Risk: ${riskLine}`,
    `  Review: ${findings.length} finding${findings.length === 1 ? "" : "s"} (${count("blocking")} blocking, ${count("should fix")} should fix, ${count("nit")} nit)`,
    ...findings.map((f) => `    - [${f.rule}] ${f.text}`),
  ];
}

/** Runs the batch pass.
 *
 *  Args:
 *    github: GitHub, or a stand-in.
 *    confirm: asks the owner whether to approve and merge the pull request just shown.
 *    print: where the pass writes what it shows and what it did.
 *    rules: the standing rules, for reading the review findings.
 *  Raises: before reading or writing anything else, when the signed-in account is not a person's: the factory
 *    App's token and Actions' GITHUB_TOKEN cannot read `/user`, and a Bot account is no human approval. */
export async function approvePass(
  github: Github,
  confirm: (head: Head) => Promise<boolean>,
  print: (line: string) => void,
  rules: Rule[],
): Promise<void> {
  let viewer: { login: string; type: string };
  try {
    viewer = github.viewer();
  } catch {
    throw new Error("GitHub would not say whose token this is, as for the factory App's or Actions' token. Sign `gh` in as yourself.");
  }
  if (viewer.type !== "User") throw new Error(`${viewer.login} is a ${viewer.type}, not a person. Sign \`gh\` in as yourself.`);

  const numbers = github.labelled();
  if (numbers.length === 0) print("No pull request is merge-ready.");
  for (const number of numbers) {
    const head = github.read(number);
    const reasons = notReady(head);
    if (reasons.length > 0) {
      github.unlabel(number);
      print(`#${number} is no longer merge-ready (${reasons.join("; ")}): label removed, not merged.`);
      continue;
    }
    print("");
    for (const line of summary(head, rules)) print(line);
    if (!(await confirm(head))) {
      print(`#${number} skipped.`);
      continue;
    }
    const sha = head.pr.head.sha;
    try {
      if (head.pr.draft) github.ready(number);
      github.approve(number, sha);
      github.merge(number, sha);
      print(`#${number} approved and merged as ${viewer.login} at ${sha.slice(0, 7)}.`);
    } catch (error) {
      print(`#${number} not merged: ${error instanceof Error ? error.message.trim() : String(error)}`);
    }
  }
}

/** GitHub through the signed-in `gh`. */
function realGithub(repo: string): Github {
  return {
    viewer: () => JSON.parse(gh(["api", "user", "--jq", "{login, type}"])),
    labelled: () => JSON.parse(gh(["pr", "list", "--repo", repo, "--state", "open", "--label", LABEL, "--json", "number", "--jq", "[.[].number] | sort"])),
    read: (number) => readHead(repo, number),
    unlabel: (number) => setLabel(repo, number, "remove"),
    ready: (number) => gh(["pr", "ready", String(number), "--repo", repo]),
    approve: (number, sha) =>
      gh([
        "api", "--method", "POST", `repos/${repo}/pulls/${number}/reviews`, "--silent",
        "-f", `commit_id=${sha}`, "-f", "event=APPROVE", "-f", "body=Approved in a batch pass over merge-ready PRs (`pnpm queue approve`).",
      ]),
    // --match-head-commit: GitHub refuses the merge if the head moved after it was shown.
    merge: (number, sha) => gh(["pr", "merge", String(number), "--repo", repo, "--merge", "--match-head-commit", sha]),
  };
}

/** Runs the pass on `repo`, asking on the terminal.
 *
 *  Args:
 *    repo: the repository as `owner/repo`.
 *  Raises: what approvePass raises, and whatever `gh` throws when GitHub cannot be read. */
export async function approveCommand(repo: string): Promise<void> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const confirm = async (head: Head) =>
      /^y(es)?$/i.test((await terminal.question(`Approve and merge #${head.pr.number} at ${head.pr.head.sha.slice(0, 7)}? [y/N] `)).trim());
    await approvePass(realGithub(repo), confirm, console.log, parseRules(readFileSync(RULES_PATH, "utf8")));
  } finally {
    terminal.close();
  }
}
