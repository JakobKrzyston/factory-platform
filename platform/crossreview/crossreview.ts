/** A second review of a factory pull request by a model outside the Claude family, through OpenRouter (#113).
 *  It sees what the review agent sees, the newest trusted spec comment and the PR's diff, answers in the same
 *  `## Findings` format, and is posted as a comment, never a review. Exports parseReviewer, systemPrompt,
 *  userPrompt, review and crossReview; run as a CLI by .github/workflows/cross-review.yml.
 *
 *  tsx platform/crossreview/crossreview.ts <owner/repo> <pr>     needs OPENROUTER_API_KEY and `gh` signed in */
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { gh } from "../queue/queue";
import { finishRun, openRunLog, startRun } from "../runlog/runlog";
import { RULES_PATH, type Rule, checkReview, parseRules } from "../standards/standards";

export const MARKER = "<!-- factory:review:cross-family -->";
export const ROLE = "review-xf";
export const REVIEWER_PATH = "factories/code/reviewers/cross-family/reviewer.md";
const SKILL_PATH = "factories/code/agents/review/skills/cite-standards/SKILL.md";
const SPEC_MARKER = "<!-- factory:spec -->";
const COMPLETIONS_URL = "https://openrouter.ai/api/v1/chat/completions";
// The review agent's Stop hook refuses a malformed review up to 5 times; each retry here is a whole new call.
const MAX_ATTEMPTS = 3;

/** The reviewer's definition: the pinned model and its system prompt. */
export type Reviewer = { model: string; prompt: string };

/** One finished review and what it cost. */
export type Review = {
  text: string;
  findings: number;
  blocking: number;
  attempts: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  wall_seconds: number;
};

type Message = { role: "system" | "user" | "assistant"; content: string };
type Completion = {
  choices?: { message?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  error?: { message?: string };
};

/** Parses the reviewer definition: a `model: <id>` line between `---` fences, then the prompt.
 *  Args: text: the file's contents.
 *  Returns: the model and prompt.
 *  Raises: if the fences, the model or the prompt are missing, or there is any other setting. */
export function parseReviewer(text: string): Reviewer {
  const match = text.match(/^---\nmodel: *(\S+) *\n---\n([\s\S]*\S[\s\S]*)$/);
  if (!match) throw new Error(`${REVIEWER_PATH} must be a "model: <id>" line between --- lines, then the prompt`);
  return { model: match[1], prompt: match[2].trim() };
}

/** The system prompt: the reviewer's prompt, the review agent's cite-standards skill and the standing rules, in
 *  the order run-issue.sh gives the review agent the same two files.
 *  Args: reviewer: the definition; skill: SKILL.md's text, front matter included; rules: standards/rules.md.
 *  Returns: the prompt. */
export function systemPrompt(reviewer: Reviewer, skill: string, rules: string): string {
  const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
  return `${reviewer.prompt}\n\n${body}\n\n${rules.trim()}`;
}

/** The user message, worded exactly as run-issue.sh words the review agent's prompt.
 *  Args: spec: the spec comment, marker included; base: the PR's base branch; diff: the PR's diff.
 *  Returns: the message. */
export function userPrompt(spec: string, base: string, diff: string): string {
  return `The spec:\n\n${spec}\n\nThe pull request's diff against ${base}:\n\n\`\`\`diff\n${diff}\n\`\`\``;
}

/** Asks the model for a review, and again with check-review's errors while the findings break the format.
 *
 *  Args:
 *    model: the OpenRouter model ID.
 *    system: the system prompt.
 *    user: the spec and the diff.
 *    rules: the standing rules check-review accepts.
 *    post: sends one request; fetch, or a stub in tests.
 *  Returns: the review, its counts and its total tokens, cost and time over every attempt.
 *  Raises: if OPENROUTER_API_KEY is unset, a request fails or returns no text, or the review still breaks the
 *    format after MAX_ATTEMPTS. */
export async function review(model: string, system: string, user: string, rules: Rule[], post: typeof fetch = fetch): Promise<Review> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set");
  const started = Date.now();
  const messages: Message[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  const total = { input_tokens: 0, output_tokens: 0, cost_usd: 0 };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const response = await post(COMPLETIONS_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages }),
    });
    if (!response.ok) throw new Error(`${model}: HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const body = (await response.json()) as Completion;
    total.input_tokens += body.usage?.prompt_tokens ?? 0;
    total.output_tokens += body.usage?.completion_tokens ?? 0;
    total.cost_usd += body.usage?.cost ?? 0;
    const text = body.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error(`${model} returned no review${body.error?.message ? `: ${body.error.message}` : ""}`);
    const { findings, errors } = checkReview(text, rules);
    if (errors.length === 0) {
      const blocking = findings.filter((f) => f.severity === "blocking").length;
      return { text, findings: findings.length, blocking, attempts: attempt, ...total, wall_seconds: Math.round((Date.now() - started) / 1000) };
    }
    messages.push(
      { role: "assistant", content: text },
      { role: "user", content: `The format check refused this review:\n\n${errors.map((e) => `- ${e}`).join("\n")}\n\nWrite the whole review again.` },
    );
  }
  throw new Error(`${model}: the review still broke the findings format after ${MAX_ATTEMPTS} attempts`);
}

/** The newest spec comment from someone who could have queued the issue, or from the factory's App.
 *  Args: comments: the issue's comments, as GitHub's REST API lists them; bot: the App's login, or "".
 *  Returns: the spec, or null if there is none. */
export function trustedSpec(comments: { body: string | null; author_association: string; user: { login: string } | null }[], bot: string): string | null {
  const trusted = comments.filter(
    (c) => ["OWNER", "MEMBER", "COLLABORATOR"].includes(c.author_association) || (bot !== "" && c.user?.login === bot),
  );
  return trusted.filter((c) => (c.body ?? "").startsWith(SPEC_MARKER)).at(-1)?.body ?? null;
}

/** Reviews one open factory pull request, posts the review as a comment and logs the run.
 *  Args: repo: `owner/name`; pr: the PR number.
 *  Returns: the posted comment's URL, or null when the PR is not a factory PR from this repository.
 *  Raises: if the issue has no trusted spec, the review fails, or posting fails; the run's row ends `failed`. */
export async function crossReview(repo: string, pr: number): Promise<string | null> {
  const pull = JSON.parse(gh(["api", `repos/${repo}/pulls/${pr}`]));
  const issue = Number(pull.head.ref.match(/^factory\/issue-(\d+)-/)?.[1]);
  if (!issue || pull.head.repo?.full_name !== repo) return null;

  const reviewer = parseReviewer(readFileSync(REVIEWER_PATH, "utf8"));
  const db = await openRunLog();
  const id = randomUUID();
  const factorySha = process.env.GITHUB_SHA ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  await startRun(db, { id, factory: "code", role: ROLE, factory_sha: factorySha, model: reviewer.model, repo, issue });
  try {
    const comments = JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${repo}/issues/${issue}/comments`])).flat();
    const spec = trustedSpec(comments, process.env.FACTORY_BOT ?? "");
    if (!spec) throw new Error(`no spec comment on #${issue} to review against`);
    // `git diff base...head` at the head read above, so a push since then cannot change what the comment names. Read
    // through the API as text: the PR's code is never checked out.
    const diff = gh(["api", `repos/${repo}/compare/${pull.base.ref}...${pull.head.sha}`, "-H", "Accept: application/vnd.github.diff"]);
    const rulesText = readFileSync(RULES_PATH, "utf8");
    const system = systemPrompt(reviewer, readFileSync(SKILL_PATH, "utf8"), rulesText);
    const result = await review(reviewer.model, system, userPrompt(spec, pull.base.ref, diff), parseRules(rulesText));
    const body = `${MARKER}\n\n**Second review, by \`${reviewer.model}\`**, from the spec and the diff at ${pull.head.sha.slice(0, 7)} only. It is advisory: it cannot approve, and a blocking finding here does not send the PR back.\n\n${result.text}\n`;
    const url = JSON.parse(gh(["api", `repos/${repo}/issues/${pr}/comments`, "--input", "-"], JSON.stringify({ body }))).html_url;
    const { input_tokens, output_tokens, cost_usd, findings } = result;
    await finishRun(db, id, "done", undefined, { input_tokens, output_tokens, cost_usd, pr, review_findings: findings });
    console.error(`${ROLE}: ${result.findings} findings, ${result.blocking} blocking, $${result.cost_usd.toFixed(4)}, ${result.wall_seconds} s`);
    return url;
  } catch (error) {
    await finishRun(db, id, "failed");
    throw error;
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [repo, pr, ...rest] = process.argv.slice(2);
  if (!repo?.includes("/") || !/^\d+$/.test(pr ?? "") || rest.length > 0) {
    console.error("usage: crossreview.ts <owner/repo> <pr>");
    process.exit(2);
  }
  const url = await crossReview(repo, Number(pr));
  console.log(url ?? `#${pr} is not a factory pull request from ${repo}; nothing to review`);
}
