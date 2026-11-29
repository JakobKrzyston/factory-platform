/** Tests the distress grouping with a stubbed fetch; nothing here reaches the network. Run: pnpm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import { AREA_IDS } from "./areas";
import { GROUP_MODEL, groupLine, groupRequest } from "./group";

const answer = (a: object | undefined, usage: object = { cost: 0.00002, input_tokens: 40 }) =>
  (async () => new Response(JSON.stringify({ answers: a ? { area: a } : {}, usage }))) as unknown as typeof fetch;
const ask = (f: typeof fetch) => groupLine("Bash refused a heredoc.", { apiKey: "k", fetch: f });

test("a confident choice answer returns its area, with the logged fields", async () => {
  const g = await ask(answer({ type: "choice", choice: "dontask", confidence: 0.95, probabilities: { dontask: 0.97 } }));
  assert.equal(g.area, "dontask");
  assert.deepEqual([g.called, g.model, g.question, g.answer, g.probability, g.confidence, g.input_tokens, g.cost], [
    true,
    GROUP_MODEL,
    "area",
    "dontask",
    0.97,
    0.95,
    40,
    0.00002,
  ]);
  assert.ok(g.latency_ms >= 0);
});

test("confidence of exactly 0.8 is accepted and 0.79 is unsorted", async () => {
  assert.equal((await ask(answer({ type: "choice", choice: "git", confidence: 0.8 }))).area, "git");
  const low = await ask(answer({ type: "choice", choice: "git", confidence: 0.79 }));
  assert.equal(low.area, "unsorted");
  assert.equal(low.answer, "unsorted");
});

test("a missing confidence, a refusal, a missing answer and an unknown id are unsorted", async () => {
  for (const a of [
    { type: "choice", choice: "git" },
    { type: "refusal" },
    undefined,
    { type: "choice", choice: "nonsense", confidence: 0.99 },
    { type: "noul", choice: "git", confidence: 0.99 },
  ]) {
    assert.equal((await ask(answer(a))).area, "unsorted", JSON.stringify(a));
  }
});

test("an HTTP error, a thrown fetch and a timeout are unsorted with nothing else known", async () => {
  const status = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
  const thrown = (async () => {
    throw new Error("down");
  }) as unknown as typeof fetch;
  // AbortSignal.timeout's timer is unref'd, and a real fetch keeps the loop alive; this stub holds it open itself.
  const hang = ((_url: string, init: RequestInit) =>
    new Promise((_, reject) => {
      const keepAlive = setInterval(() => {}, 50);
      init.signal?.addEventListener("abort", () => {
        clearInterval(keepAlive);
        reject(new Error("aborted"));
      });
    })) as unknown as typeof fetch;
  for (const f of [status, thrown, hang]) {
    const g = await groupLine("x", { apiKey: "k", fetch: f, timeoutMs: 20 });
    assert.deepEqual([g.called, g.area, g.probability, g.confidence, g.cost], [true, "unsorted", null, null, null]);
  }
});

test("an unset key makes no request", async () => {
  const before = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  try {
    const f = (() => {
      throw new Error("no request expected");
    }) as unknown as typeof fetch;
    const g = await groupLine("x", { fetch: f });
    assert.deepEqual([g.called, g.area], [false, "unsorted"]);
  } finally {
    if (before !== undefined) process.env.OPENROUTER_API_KEY = before;
  }
});

test("the request pins the model, lists all nine areas, and calls the line data", () => {
  const r = groupRequest("a line");
  assert.equal(r.model, "typesafe/jev-1.14-20261014");
  assert.equal(r.state, "a line");
  assert.equal(r.questions.area.type, "choice");
  assert.deepEqual(Object.keys(r.questions.area.criteria), AREA_IDS);
  assert.equal(AREA_IDS.length, 9);
  assert.match(r.questions.area.instructions, /agent-written data/);
});
