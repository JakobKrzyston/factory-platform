/** Tests the dashboard's reading, weekly metrics and page against throwaway SQLite files. Run: pnpm test */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { type RunLog, openRunLog } from "../runlog/runlog";
import { recordDwell } from "../queue/dwell";
import { type ScoreRow, readDistress, readRuns, readWaits, renderDashboard, weekOf, weeklyMetrics } from "./dashboard";

type Row = {
  id: string;
  role?: string;
  pr?: number | null;
  status?: string;
  benchmark?: boolean;
  started_at: string;
  wall_seconds?: number | null;
  cost_usd?: number | null;
  checks_passed?: boolean | null;
  review_findings?: number | null;
  rework?: boolean | null;
};

async function logWith(rows: Row[]): Promise<RunLog> {
  const db = await openRunLog("", join(mkdtempSync(join(tmpdir(), "dashboard-")), "runlog.db"));
  for (const r of rows) {
    const status = r.status ?? "done";
    await db.query(
      `INSERT INTO runs (id, factory, role, factory_sha, model, repo, issue, pr, benchmark, status, started_at, ended_at,
         wall_seconds, cost_usd, checks_passed, review_findings, rework)
       VALUES (?, 'code', ?, 'sha', 'claude-sonnet-5-5', 'o/r', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        r.id,
        r.role ?? "implementer",
        r.pr ?? null,
        r.benchmark ?? false,
        status,
        r.started_at,
        status === "running" ? null : r.started_at,
        r.wall_seconds ?? null,
        r.cost_usd ?? null,
        r.checks_passed ?? null,
        r.review_findings ?? null,
        r.rework ?? null,
      ],
    );
  }
  return db;
}

test("weekOf is the UTC Monday, so Sunday night belongs to the week before", () => {
  assert.equal(weekOf(new Date("2026-11-09T00:00:00Z")), "2026-11-09"); // Monday
  assert.equal(weekOf(new Date("2026-11-15T23:59:59Z")), "2026-11-09"); // Sunday
  assert.equal(weekOf(new Date("2026-11-16T00:00:00Z")), "2026-11-16");
  assert.equal(weekOf(new Date("2027-01-01T12:00:00Z")), "2026-12-28"); // across a year end
});

test("readRuns skips running and benchmark rows, converts SQLite's 1/0 to booleans and reads implementer as implement", async () => {
  const db = await logWith([
    { id: "a", started_at: "2026-11-10T10:00:00.000Z", pr: 5, cost_usd: 1.5, checks_passed: true, rework: false },
    { id: "b", started_at: "2026-11-10T11:00:00.000Z", status: "running" },
    { id: "c", started_at: "2026-11-10T12:00:00.000Z", benchmark: true },
  ]);
  const runs = await readRuns(db);
  await db.close();
  assert.deepEqual(runs, [
    {
      factory: "code",
      role: "implement",
      repo: "o/r",
      pr: 5,
      started_at: new Date("2026-11-10T10:00:00.000Z"),
      wall_seconds: null,
      cost_usd: 1.5,
      checks_passed: true,
      review_findings: null,
      rework: false,
    },
  ]);
});

test("weekly metrics: cost per PR, median time per role, gate pass rates and rework per PR", async () => {
  const db = await logWith([
    // Week of Nov 9: PR 1 took two implementer runs and was reworked; PR 2 merged as handed off; one run failed
    // with no PR, and its cost still counts against the PRs that shipped.
    { id: "1", role: "implement", started_at: "2026-11-09T09:00:00Z", pr: 1, cost_usd: 2, wall_seconds: 600, checks_passed: false, rework: true },
    { id: "2", started_at: "2026-11-09T10:00:00Z", pr: 1, cost_usd: 1, wall_seconds: 300, checks_passed: true, rework: true },
    { id: "3", started_at: "2026-11-10T09:00:00Z", pr: 2, cost_usd: 1, wall_seconds: 900, checks_passed: true, rework: false },
    { id: "4", started_at: "2026-11-11T09:00:00Z", status: "failed", cost_usd: 2, wall_seconds: 120 },
    { id: "5", role: "review", started_at: "2026-11-11T10:00:00Z", pr: 2, cost_usd: 0.5, wall_seconds: 60, review_findings: 0 },
    { id: "6", role: "review", started_at: "2026-11-12T10:00:00Z", pr: 1, cost_usd: 0.5, wall_seconds: 180, review_findings: 3 },
    // The cross-family review (#113) is a run of its own, but not one of the factory's reviews.
    { id: "9", role: "review-xf", started_at: "2026-11-12T11:00:00Z", pr: 1, review_findings: 4 },
    // Nothing in the week of Nov 16. Week of Nov 23: one run whose cost is unknown. Week of Nov 30: money spent
    // and no PR, which has no cost per PR but must not hide the spend.
    { id: "7", started_at: "2026-11-23T09:00:00Z", pr: 3, wall_seconds: 60, checks_passed: true },
    { id: "8", started_at: "2026-11-30T09:00:00Z", status: "failed", cost_usd: 4, wall_seconds: 60 },
  ]);
  const dashboard = weeklyMetrics(await readRuns(db));
  await db.close();

  assert.deepEqual(dashboard.weeks, ["2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
  // Run 1 says implement and the rest implementer, from before TL-7: one role either way.
  assert.deepEqual(dashboard.roles, ["implement", "review", "review-xf"]);
  const [first, empty, third, noPr] = dashboard.factories.get("code") ?? [];
  assert.deepEqual(first, {
    week: "2026-11-09",
    runs: 7,
    prs: 2,
    totalCost: 7,
    costPerPr: 3.5,
    // Medians of 120, 300, 600 and 900 s, and of 60 and 180 s.
    medianMinutesByRole: new Map([
      ["implement", 7.5],
      ["review", 2],
    ]),
    checksPassRate: 2 / 3,
    reviewPassRate: 0.5,
    reworkRate: 0.5, // PR 1 of PRs 1 and 2, though PR 1 has two runs
  });
  assert.deepEqual(empty, {
    week: "2026-11-16",
    runs: 0,
    prs: 0,
    totalCost: null,
    costPerPr: null,
    medianMinutesByRole: new Map(),
    checksPassRate: null,
    reviewPassRate: null,
    reworkRate: null,
  });
  assert.equal(third.costPerPr, null);
  assert.equal(third.reworkRate, null);
  assert.deepEqual([noPr.prs, noPr.totalCost, noPr.costPerPr], [0, 4, null]);
});

test("the page has a section per factory, keeps each role's colour, and escapes names", () => {
  const runs = [
    { role: "implementer", factory: "code" },
    { role: "reviewer", factory: "code" },
    { role: "reviewer", factory: "<docs>" },
  ].map((r, i) => ({
    ...r,
    repo: "o/r",
    pr: i,
    started_at: new Date("2026-11-10T00:00:00Z"),
    wall_seconds: 60,
    cost_usd: 1,
    checks_passed: true,
    review_findings: null,
    rework: null,
  }));
  const html = renderDashboard(weeklyMetrics(runs), new Date("2026-11-11T12:00:00Z"), [], []);
  assert.match(html, /<h2>code factory<\/h2>/);
  assert.match(html, /<h2>&lt;docs&gt; factory<\/h2>/);
  assert.doesNotMatch(html, /<docs>/);
  // reviewer is the second role everywhere, including in a factory with no implementer.
  const reviewerDots = html.match(/reviewer, week of Nov 9: 1\.0 min<\/title><circle class="hit" [^>]+><circle class="dot" [^>]+var\(--s2\)/g);
  assert.equal(reviewerDots?.length, 2);
  assert.match(html, /Generated 2026-11-11 12:00 UTC/);
});

test("a read-only open neither migrates nor creates a missing SQLite file", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "dashboard-")), "runlog.db");
  await assert.rejects(openRunLog("", path, true));
  assert.equal(existsSync(path), false);
});

test("an empty run log renders a page that says so", () => {
  assert.match(renderDashboard(weeklyMetrics([]), new Date(), [], []), /No finished production runs in the run log yet/);
});

test("benchmark scores show per factory version, newest first, with each scorer's mean and every reason", () => {
  const score = (run_id: string, factory_sha: string, day: string, scorer: string, value: number, reason: string): ScoreRow => ({
    run_id,
    factory: "code",
    factory_sha,
    issue: 60,
    role: "implement",
    started_at: new Date(`2026-11-${day}T10:00:00Z`),
    scorer,
    score: value,
    reason,
  });
  const html = renderDashboard(weeklyMetrics([]), new Date(), [
    score("a", "5477cf4c0ffee", "10", "tests", 1, "the case's checks passed on the patch in 9s"),
    score("b", "5477cf4c0ffee", "10", "tests", 0, "the case's checks failed (exit 1): <no output>"),
    score("c", "e2fdf32c0ffee-dirty-0123456789ab", "12", "cost", 0.05, "$0.05 for implement in 25s"),
  ], []);
  assert.match(html, /<h2>Benchmark scores<\/h2>/);
  assert.match(html, /<th>Version<\/th><th>First run<\/th><th>Runs<\/th><th>cost mean \(n\)<\/th><th>tests mean \(n\)<\/th>/);
  assert.ok(html.indexOf("<code>e2fdf32-dirty</code></td>") < html.indexOf("<code>5477cf4</code></td>"), "newest version first");
  assert.match(html, /<code>5477cf4<\/code><\/td><td>2026-11-10<\/td><td>2<\/td><td>–<\/td><td>0.5 \(2\)<\/td>/);
  assert.match(html, /<td>#60<\/td><td>implement<\/td><td>tests<\/td><td>0<\/td><td>the case's checks failed \(exit 1\): &lt;no output&gt;<\/td>/);
  assert.doesNotMatch(renderDashboard(weeklyMetrics([]), new Date(), [], []), /Benchmark scores/);
});

test("where issues wait: per week and label, the median hours of the ended stretches and how many", async () => {
  const db = await logWith([]);
  const stretch = (label: string, entered_at: string, hours: number | null) => ({
    label,
    entered_at,
    left_at: hours === null ? null : new Date(Date.parse(entered_at) + hours * 3600_000).toISOString(),
    seconds: hours === null ? null : hours * 3600,
  });
  await recordDwell(db, "o/r", 1, [
    stretch("factory:needs-human", "2026-11-10T09:00:00.000Z", 2),
    stretch("factory:needs-human", "2026-11-11T09:00:00.000Z", 5),
    stretch("factory:needs-human", "2026-11-12T09:00:00.000Z", 30),
    stretch("factory:in-review", "2026-11-12T10:00:00.000Z", 4),
    // Next week, and one stretch that has not ended, which has no length to count.
    stretch("factory:in-review", "2026-11-16T10:00:00.000Z", 1.5),
    stretch("factory:<x>", "2026-11-16T11:00:00.000Z", null),
  ]);
  const waits = await readWaits(db);
  await db.close();
  assert.equal(waits.length, 5);

  const html = renderDashboard(weeklyMetrics([]), new Date(), [], waits);
  assert.match(html, /<h2>Where issues wait<\/h2>/);
  assert.match(html, /<th>Week<\/th><th>needs-human<\/th><th>in-review<\/th><\/tr>/);
  assert.match(html, /<tr><td>2026-11-09<\/td><td>5\.00 h \(3\)<\/td><td>4\.00 h \(1\)<\/td><\/tr>/);
  assert.match(html, /<tr><td>2026-11-16<\/td><td>–<\/td><td>1\.50 h \(1\)<\/td><\/tr>/);
  assert.doesNotMatch(html, /&lt;x&gt;|<x>/);
});

test("distress: the 50 newest production lines in one table, benchmark lines in a collapsed one, all escaped", async () => {
  const rows: Row[] = [
    { id: "p", started_at: "2026-11-10T00:00:00Z" },
    { id: "q", started_at: "2026-11-11T00:00:00Z", role: "review" },
    { id: "b", started_at: "2026-11-12T00:00:00Z", benchmark: true },
  ];
  const db = await logWith(rows);
  const line = (run: string, seq: number, text: string) => db.query("INSERT INTO distress (run_id, seq, text) VALUES (?, ?, ?)", [run, seq, text]);
  await line("p", 1, "oldest <script>");
  await line("q", 1, "newer, first");
  await line("q", 2, "newer, second");
  await line("b", 1, "from the benchmark");
  for (let i = 2; i <= 50; i++) await line("p", i, `filler ${i}`);
  const distress = await readDistress(db);
  await db.close();
  assert.equal(distress.length, 53);

  const html = renderDashboard(weeklyMetrics([]), new Date(), [], [], distress);
  assert.match(html, /<h2>Distress<\/h2>/);
  const [production, benchmark] = html.split("<details>");
  const section = production.slice(production.indexOf("<h2>Distress</h2>"));
  // 52 production lines, 50 shown: the newest run's two lines first, then the older run's by seq, whose last two (49 and 50) are cut.
  assert.equal(section.match(/<tr><td>2026/g)?.length, 50);
  assert.match(section, /<td>2026-11-11<\/td><td>code<\/td><td>review<\/td><td>#1<\/td><td>newer, first<\/td><\/tr><tr><td>2026-11-11<\/td>[\s\S]*newer, second/);
  assert.doesNotMatch(section, /from the benchmark|filler 49|filler 50|<script>/);
  assert.match(benchmark, /<summary>Benchmark runs \(1\)<\/summary>[\s\S]*from the benchmark/);
  assert.doesNotMatch(benchmark, /newer, first/);
  assert.match(section, /oldest &lt;script&gt;/);
});

test("distress renders an empty state with no lines, and sits after the waits and before the scores", () => {
  const html = renderDashboard(weeklyMetrics([]), new Date(), [], []);
  assert.match(html, /<h2>Distress<\/h2>\n<p class="sub">[^\n]*<\/p>\n<p class="empty">No distress lines from production runs\.<\/p>/);
  assert.doesNotMatch(html, /<details>/);
  const order = ["<h2>Where issues wait</h2>", "<h2>Distress</h2>"].map((h) => html.indexOf(h));
  assert.ok(order[0] >= 0 && order[0] < order[1]);
});

test("where issues wait renders with no stretches, after the production charts and before the scores", () => {
  const empty = renderDashboard(weeklyMetrics([]), new Date(), [], []);
  assert.match(empty, /<h2>Where issues wait<\/h2>\n<p class="sub">[^\n]*<\/p>\n<p class="empty">No waiting time in the run log yet/);

  const started_at = new Date("2026-11-10T00:00:00Z");
  const run = {
    factory: "code",
    role: "implement",
    repo: "o/r",
    pr: 1,
    started_at,
    wall_seconds: 60,
    cost_usd: 1,
    checks_passed: true,
    review_findings: null,
    rework: null,
  };
  const score: ScoreRow = {
    run_id: "a",
    factory: "code",
    factory_sha: "5477cf4",
    issue: 60,
    role: "implement",
    started_at,
    scorer: "tests",
    score: 1,
    reason: "passed",
  };
  const html = renderDashboard(weeklyMetrics([run]), new Date(), [score], []);
  const order = ["<h2>code factory</h2>", "<h2>Where issues wait</h2>", "<h2>Benchmark scores</h2>"].map((h) => html.indexOf(h));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], `sections out of order: ${order}`);
});
