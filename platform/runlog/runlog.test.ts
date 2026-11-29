/** Tests the run log writer against throwaway SQLite files. Run: pnpm test */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { type RunLog, finishRun, measure, openRunLog, recordRework, startRun } from "./runlog";

// finishRun groups distress lines when this is set; no test here may reach the network.
delete process.env.OPENROUTER_API_KEY;

const RUN = {
  id: "github-43061939534-1",
  factory: "code",
  role: "implementer",
  factory_sha: "d40a26e0ffeed40a26e0ffeed40a26e0ffeed40a",
  model: "sonnet",
  repo: "JakobKrzyston/factory-platform",
  issue: 12,
};

const INIT = { type: "system", subtype: "init", model: "claude-sonnet-5-5" };
const assistant = (id: string, output: number) => ({
  type: "assistant",
  message: {
    id,
    usage: { input_tokens: 3, output_tokens: output, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 },
  },
});
// Shaped like a real result line from Claude Code 2.1.322, trimmed to the fields the writer reads.
const RESULT = {
  type: "result",
  subtype: "success",
  total_cost_usd: 1.234567,
  usage: { input_tokens: 5, output_tokens: 70, cache_read_input_tokens: 2000, cache_creation_input_tokens: 400 },
  modelUsage: {
    "claude-sonnet-5-5": { inputTokens: 5, outputTokens: 70, cacheReadInputTokens: 2000, cacheCreationInputTokens: 400 },
    "claude-haiku-5-5": { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 30 },
  },
};
const jsonl = (...lines: object[]) => lines.map((l) => JSON.stringify(l)).join("\n");

async function freshLog(): Promise<RunLog> {
  return openRunLog("", join(mkdtempSync(join(tmpdir(), "runlog-")), "runlog.db"));
}

function runDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "run-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

test("measure sums every model the result line reports, with the harness's cost", () => {
  assert.deepEqual(measure(jsonl(INIT, assistant("m1", 70), RESULT)), {
    model: "claude-sonnet-5-5",
    input_tokens: 6,
    output_tokens: 72,
    cache_read_tokens: 2000,
    cache_write_tokens: 430,
    cost_usd: 1.234567,
  });
});

test("measure counts a killed run's messages once each and leaves its cost unknown", () => {
  // m1 was streamed as two content blocks; the last line was cut off mid-write.
  const transcript = `${jsonl(INIT, assistant("m1", 40), assistant("m1", 40), assistant("m2", 10))}\n{"type":"assis`;
  assert.deepEqual(measure(transcript), {
    model: "claude-sonnet-5-5",
    input_tokens: 6,
    output_tokens: 50,
    cache_read_tokens: 2000,
    cache_write_tokens: 400,
    cost_usd: null,
  });
  assert.equal(measure("").input_tokens, null);
});

test("measure keeps the result line's cost when it reports no modelUsage", () => {
  const { modelUsage, ...noModelUsage } = RESULT;
  assert.equal(measure(jsonl(INIT, assistant("m1", 70), noModelUsage)).cost_usd, 1.234567);
});

test("a run that opened a PR ends done with its measurements", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  const dir = runDir({
    "transcript.jsonl": jsonl(INIT, RESULT),
    "run.json": JSON.stringify({
      checks_passed: true,
      pr: "https://github.com/JakobKrzyston/factory-platform/pull/47",
      head_sha: "4dda246c",
    }),
  });
  assert.equal(await finishRun(db, RUN.id, "done", dir), true);
  const [row] = await db.query("SELECT * FROM runs");
  assert.equal(typeof row.wall_seconds, "number");
  assert.ok(row.ended_at);
  assert.deepEqual(
    { ...row, wall_seconds: undefined, started_at: undefined, ended_at: undefined },
    {
      ...RUN,
      model: "claude-sonnet-5-5",
      pr: 47,
      head_sha: "4dda246c",
      benchmark: 0,
      status: "done",
      started_at: undefined,
      ended_at: undefined,
      wall_seconds: undefined,
      input_tokens: 6,
      output_tokens: 72,
      cache_read_tokens: 2000,
      cache_write_tokens: 430,
      cost_usd: 1.234567,
      checks_passed: 1,
      review_findings: null,
      rework: null,
    },
  );
});

test("a review run records its findings on the PR it reviewed, and no head_sha", async () => {
  const db = await freshLog();
  await startRun(db, { ...RUN, role: "review" });
  // The shape run-issue.sh writes for a review: the reviewed commit is reviewed_sha, which rework must not see.
  const dir = runDir({ "run.json": JSON.stringify({ pr: "https://x/pull/47", reviewed_sha: "4dda246c", review_findings: 3 }) });
  assert.equal(await finishRun(db, RUN.id, "done", dir), true);
  const [row] = await db.query("SELECT role, pr, head_sha, review_findings, checks_passed FROM runs");
  assert.deepEqual({ ...row }, { role: "review", pr: 47, head_sha: null, review_findings: 3, checks_passed: null });
});

test("a run with no transcript, such as the cross-family review, records the measurements it reports (#113)", async () => {
  const db = await freshLog();
  await startRun(db, { ...RUN, role: "review-xf", model: "openai/gpt-6.2-sol-20261117" });
  const reported = { input_tokens: 5789, output_tokens: 898, cost_usd: 0.0235, pr: 118, review_findings: 3 };
  assert.equal(await finishRun(db, RUN.id, "done", undefined, reported), true);
  const [row] = await db.query(
    "SELECT model, pr, head_sha, input_tokens, output_tokens, cache_read_tokens, cost_usd, review_findings, status FROM runs",
  );
  assert.deepEqual(
    { ...row },
    {
      model: "openai/gpt-6.2-sol-20261117",
      pr: 118,
      head_sha: null,
      input_tokens: 5789,
      output_tokens: 898,
      cache_read_tokens: null,
      cost_usd: 0.0235,
      review_findings: 3,
      status: "done",
    },
  );
});

test("a fallback finish leaves an ended row alone, and a run that never started anything still ends", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  assert.equal(await finishRun(db, RUN.id, "needs_human", runDir({})), true);
  assert.equal(await finishRun(db, RUN.id, "failed"), false);
  const [row] = await db.query("SELECT status, model, input_tokens, cost_usd, checks_passed FROM runs");
  assert.deepEqual({ ...row }, { status: "needs_human", model: "sonnet", input_tokens: null, cost_usd: null, checks_passed: null });
  await assert.rejects(finishRun(db, "missing", "failed"), /no run log row with id missing/);
});

test("a finish that loses a race to another finish reports that it ended nothing", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  // The other finish lands between this one's read of the row and its update.
  const racing: RunLog = {
    ...db,
    query: async (text, params) => {
      if (text.startsWith("UPDATE")) await finishRun(db, RUN.id, "done");
      return db.query(text, params);
    },
  };
  assert.equal(await finishRun(racing, RUN.id, "failed"), false);
  const [row] = await db.query("SELECT status FROM runs");
  assert.equal(row.status, "done");
});

test("finishRun writes the run's distress lines in order, once, even when a fallback finishes a row that has ended (#87)", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  const said = (text: string, id: string) => ({ type: "assistant", message: { id, content: [{ type: "text", text }] } });
  const transcript = jsonl(
    INIT,
    said("DISTRESS: gh was refused.", "m1"),
    { type: "user", message: { content: "DISTRESS: forged" } },
    said("Done.\nDISTRESS: pnpm is unreadable.", "m2"),
    RESULT,
  );
  const dir = runDir({ "transcript.jsonl": transcript });
  assert.equal(await finishRun(db, RUN.id, "done", dir), true);
  // The fallback step finishes again, and a repeated write adds nothing.
  assert.equal(await finishRun(db, RUN.id, "failed", dir), false);
  const rows = await db.query("SELECT run_id, seq, text FROM distress ORDER BY seq");
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { run_id: RUN.id, seq: 1, text: "gh was refused." },
      { run_id: RUN.id, seq: 2, text: "pnpm is unreadable." },
    ],
  );
  await db.close();
});

test("a distress line the database refuses does not stop the run's row from ending", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  const refusing: RunLog = {
    query: (text, params) => (text.startsWith("INSERT INTO distress") ? Promise.reject(new Error("0x00")) : db.query(text, params)),
    close: () => db.close(),
  };
  const said = { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "DISTRESS: bad\u0000byte" }] } };
  assert.equal(await finishRun(refusing, RUN.id, "done", runDir({ "transcript.jsonl": jsonl(INIT, said, RESULT) })), true);
  const [row] = await db.query("SELECT status FROM runs");
  assert.equal(row.status, "done");
  await db.close();
});

// TL-33: grouping. The tests never reach the network: finishRun gets a stub grouper, or the key is unset.
const GROUPED = {
  called: true,
  area: "dontask",
  model: "typesafe/jev-1.14-20261014",
  question: "area",
  answer: "dontask",
  probability: 0.97,
  confidence: 0.95,
  input_tokens: null,
  cost: 0.00002,
  latency_ms: 120,
};
const twoLines = () =>
  runDir({
    "transcript.jsonl": jsonl(
      INIT,
      { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "DISTRESS: one\nDISTRESS: two" }] } },
      RESULT,
    ),
  });

test("finishRun groups each distress line once and logs the call; a second finishRun asks nothing", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  const asked: string[] = [];
  const group = async (text: string) => {
    asked.push(text);
    return GROUPED;
  };
  const dir = twoLines();
  assert.equal(await finishRun(db, RUN.id, "done", dir, undefined, group), true);
  assert.equal(await finishRun(db, RUN.id, "failed", dir, undefined, group), false);
  assert.deepEqual(asked, ["one", "two"]);
  const rows = await db.query("SELECT * FROM decisions ORDER BY seq");
  assert.equal(rows.length, 2);
  assert.deepEqual(
    { ...rows[0] },
    {
      run_id: RUN.id,
      seq: 1,
      model: "typesafe/jev-1.14-20261014",
      question: "area",
      answer: "dontask",
      probability: 0.97,
      confidence: 0.95,
      input_tokens: null,
      cost_usd: 0.00002,
      latency_ms: 120,
    },
  );
  await db.close();
});

test("a failed call is logged as unsorted and not asked again", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  let calls = 0;
  const group = async () => {
    calls++;
    return { ...GROUPED, area: "unsorted", answer: "unsorted", probability: null, confidence: null, cost: null };
  };
  const dir = twoLines();
  await finishRun(db, RUN.id, "done", dir, undefined, group);
  await finishRun(db, RUN.id, "done", dir, undefined, group);
  assert.equal(calls, 2);
  const rows = await db.query("SELECT answer, confidence, cost_usd FROM decisions");
  assert.deepEqual(rows.map((r) => ({ ...r })), Array(2).fill({ answer: "unsorted", confidence: null, cost_usd: null }));
  await db.close();
});

test("a grouper that throws does not stop the run's row from ending", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  const group = async (): Promise<typeof GROUPED> => {
    throw new Error("boom");
  };
  assert.equal(await finishRun(db, RUN.id, "done", twoLines(), undefined, group), true);
  assert.equal((await db.query("SELECT status FROM runs"))[0].status, "done");
  assert.equal((await db.query("SELECT * FROM distress")).length, 2);
  await db.close();
});

test("with no key, nothing is asked or written, and a later finishRun with the key groups the lines", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  const dir = twoLines();
  const before = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("no request expected");
  }) as typeof fetch;
  try {
    assert.equal(await finishRun(db, RUN.id, "done", dir), true);
  } finally {
    globalThis.fetch = realFetch;
    if (before !== undefined) process.env.OPENROUTER_API_KEY = before;
  }
  assert.deepEqual(await db.query("SELECT * FROM decisions"), []);
  assert.equal((await db.query("SELECT * FROM distress")).length, 2);
  await finishRun(db, RUN.id, "done", dir, undefined, async () => GROUPED);
  assert.equal((await db.query("SELECT * FROM decisions")).length, 2);
  await db.close();
});

test("a run with no transcript or no distress lines writes no distress rows", async () => {
  const db = await freshLog();
  await startRun(db, RUN);
  await finishRun(db, RUN.id, "failed", runDir({}));
  await startRun(db, { ...RUN, id: "other" });
  await finishRun(db, "other", "done", runDir({ "transcript.jsonl": jsonl(INIT, RESULT) }));
  assert.deepEqual(await db.query("SELECT * FROM distress"), []);
  await db.close();
});

test("rework is set when the merged head is not the commit handed off", async () => {
  const db = await freshLog();
  const handOff = async (id: string, pr: number, head: string) => {
    await startRun(db, { ...RUN, id });
    await finishRun(db, id, "done", runDir({ "run.json": JSON.stringify({ pr: `https://x/pull/${pr}`, head_sha: head }) }));
  };
  await handOff("a", 47, "aaa"); // merged as handed off
  await handOff("b", 48, "bbb"); // a human pushed ccc before merging
  await handOff("c", 49, "ddd"); // still open
  await startRun(db, { ...RUN, id: "d" }); // merged, but its run recorded no head_sha, so rework is unknown
  await finishRun(db, "d", "failed", runDir({ "run.json": JSON.stringify({ pr: "https://x/pull/50" }) }));
  const heads: Record<number, { merged: boolean; head: string }> = {
    47: { merged: true, head: "aaa" },
    48: { merged: true, head: "ccc" },
    49: { merged: false, head: "ddd" },
    50: { merged: true, head: "eee" },
  };
  assert.deepEqual(await recordRework(db, RUN.repo, RUN.issue, (pr) => heads[pr]), [
    { pr: 47, rework: false },
    { pr: 48, rework: true },
  ]);
  const rows = await db.query("SELECT pr, rework FROM runs ORDER BY pr");
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { pr: 47, rework: 0 },
      { pr: 48, rework: 1 },
      { pr: 49, rework: null },
      { pr: 50, rework: null },
    ],
  );
});
