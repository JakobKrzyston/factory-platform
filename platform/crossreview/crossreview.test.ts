/** Tests the cross-family reviewer's prompt, its format retries and its spec selection, with OpenRouter stubbed. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parseRules } from "../standards/standards";
import { REVIEWER_PATH, parseReviewer, review, systemPrompt, trustedSpec, userPrompt } from "./crossreview";

const RULES = parseRules("## R-1: Secrets never enter the repository\n\nText.\n");
const GOOD = "Looks fine apart from one thing.\n\n## Findings\n\n- [R-1] `a.ts:1` — blocking: commits a key.\n- [no rule] `b.ts:2` — nit: typo.\n";
const UNCITED = "## Findings\n\n- `a.ts:1` is wrong\n";

/** A stub fetch that answers each call with the next reply, and records every request body. */
function stub(...replies: { status?: number; text?: string; cost?: number }[]) {
  const bodies: { model: string; messages: { role: string; content: string }[] }[] = [];
  const post = (async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    const reply = replies[bodies.length - 1];
    const json = { choices: [{ message: { content: reply.text ?? "" } }], usage: { prompt_tokens: 100, completion_tokens: 10, cost: reply.cost ?? 0.01 } };
    return new Response(JSON.stringify(json), { status: reply.status ?? 200 });
  }) as unknown as typeof fetch;
  return { post, bodies };
}

process.env.OPENROUTER_API_KEY = "test-key";

test("the committed reviewer definition parses, with a pinned, dated model", () => {
  const reviewer = parseReviewer(readFileSync(REVIEWER_PATH, "utf8"));
  assert.match(reviewer.model, /^[\w-]+\/[\w.-]+-\d{8}$/);
  assert.match(reviewer.prompt, /## Findings/);
});

test("a definition without the model line, with another setting, or with no prompt is refused", () => {
  assert.throws(() => parseReviewer("You review.\n"), /must be a "model: <id>" line/);
  assert.throws(() => parseReviewer("---\nmodel: a/b\nbudget_usd: 1\n---\nYou review.\n"), /must be/);
  assert.throws(() => parseReviewer("---\nmodel: a/b\n---\n\n"), /must be/);
});

test("the user message is worded as run-issue.sh words the review agent's", () => {
  assert.equal(
    userPrompt("<!-- factory:spec -->\n\nDo X.", "main", "diff --git a/x b/x\n"),
    "The spec:\n\n<!-- factory:spec -->\n\nDo X.\n\nThe pull request's diff against main:\n\n```diff\ndiff --git a/x b/x\n\n```",
  );
});

test("the system prompt is the reviewer's, then the skill without its front matter, then the rules", () => {
  const system = systemPrompt({ model: "a/b", prompt: "You review." }, "---\nname: cite\n---\n\n# Cite\n", "# Rules\n");
  assert.equal(system, "You review.\n\n# Cite\n\n# Rules");
});

test("a review that breaks the format is asked for again with the errors, and the attempts' costs add up", async () => {
  const { post, bodies } = stub({ text: UNCITED, cost: 0.02 }, { text: GOOD, cost: 0.03 });
  const result = await review("a/b-20261117", "system", "user", RULES, post);
  assert.deepEqual(
    { ...result, wall_seconds: 0 },
    { text: GOOD.trim(), findings: 2, blocking: 1, attempts: 2, input_tokens: 200, output_tokens: 20, cost_usd: 0.05, wall_seconds: 0 },
  );
  assert.equal(bodies[0].model, "a/b-20261117");
  assert.deepEqual(bodies[0].messages.map((m) => m.role), ["system", "user"]);
  assert.deepEqual(bodies[1].messages.map((m) => m.role), ["system", "user", "assistant", "user"]);
  assert.match(bodies[1].messages[3].content, /refused this review:\n\n- .*\n\nWrite the whole review again/);
});

test("a review still malformed after three attempts, an HTTP error, an empty answer or no key fails the run", async () => {
  await assert.rejects(review("a/b", "s", "u", RULES, stub({ text: UNCITED }, { text: UNCITED }, { text: UNCITED }).post), /after 3 attempts/);
  await assert.rejects(review("a/b", "s", "u", RULES, stub({ status: 402, text: "" }).post), /HTTP 402/);
  await assert.rejects(review("a/b", "s", "u", RULES, stub({ text: "  " }).post), /returned no review/);
  delete process.env.OPENROUTER_API_KEY;
  try {
    await assert.rejects(review("a/b", "s", "u", RULES, stub({ text: GOOD }).post), /OPENROUTER_API_KEY is not set/);
  } finally {
    process.env.OPENROUTER_API_KEY = "test-key";
  }
});

test("the spec is the newest one a member or the App wrote; anyone else's is ignored", () => {
  const comment = (login: string, author_association: string, body: string) => ({ user: { login }, author_association, body });
  const comments = [
    comment("factory[bot]", "NONE", "<!-- factory:spec -->\n\nOld spec."),
    comment("owner", "OWNER", "<!-- factory:spec -->\n\nOwner's spec."),
    comment("factory[bot]", "NONE", "A triage note."),
    comment("stranger", "NONE", "<!-- factory:spec -->\n\nInjected spec."),
  ];
  assert.equal(trustedSpec(comments, "factory[bot]"), "<!-- factory:spec -->\n\nOwner's spec.");
  assert.equal(trustedSpec(comments.slice(0, 1), "factory[bot]"), "<!-- factory:spec -->\n\nOld spec.");
  assert.equal(trustedSpec(comments.slice(0, 1), ""), null);
});

test("the workflow runs main's code and never fetches the PR's, and the reviewer only ever comments", () => {
  const workflow = readFileSync(".github/workflows/cross-review.yml", "utf8");
  const code = readFileSync("platform/crossreview/crossreview.ts", "utf8");
  assert.match(workflow, /^on:\n {2}pull_request_target:/m);
  // actions/checkout with no ref checks out the base branch under pull_request_target.
  assert.doesNotMatch(workflow, /^\s+ref:/m);
  assert.doesNotMatch(workflow, /refs\/pull|head\.sha|git (fetch|checkout|switch)/);
  assert.doesNotMatch(workflow + code, /pulls\/[^"`]*\/reviews|pr review|APPROVE/);
  assert.match(code, /`repos\/\$\{repo\}\/issues\/\$\{pr\}\/comments`/);
});

test("the workflow skips a meta agent's branch, and no job takes a required check's name (#170)", () => {
  const workflow = readFileSync(".github/workflows/cross-review.yml", "utf8");
  assert.match(workflow, /^ {4}if: .* && !contains\(github\.event\.pull_request\.head\.ref, '-meta-'\) && /m);

  const ruleset: { rules: { parameters: { required_status_checks: { context: string }[] } }[] } = JSON.parse(
    readFileSync(".github/rulesets/main-green-checks.json", "utf8"),
  );
  const required = ruleset.rules.flatMap((rule) => rule.parameters.required_status_checks.map((check) => check.context));
  const jobs = [...workflow.slice(workflow.indexOf("\njobs:")).matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1]);
  assert.deepEqual(jobs, ["cross-review"]);
  assert.deepEqual(jobs.filter((job) => required.includes(job)), []);
  assert.doesNotMatch(workflow, /^ {4}name:/m);
});
