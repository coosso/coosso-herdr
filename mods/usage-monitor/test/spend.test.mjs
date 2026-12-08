import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cacheByTool,
  costComposition,
  costParts,
  deriveSpend,
  hourGrid,
  monthPace,
  topProjects,
  topSessions,
} from "../stats/spend.js";

const RATE = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
const RATES = { sonnet: RATE };

function row(overrides = {}) {
  return {
    day: "2026-12-07",
    session: "claude:a",
    harness: "claude",
    provider: "anthropic",
    model: "sonnet",
    machine: null,
    project: "/work/app",
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
    messages: 1,
    cost: 0,
    ...overrides,
  };
}

const tokens = (input, output, cacheRead, cacheWrite) => ({
  input, output, cacheRead, cacheWrite, reasoning: 0, total: input + output + cacheRead + cacheWrite,
});

describe("spend", () => {
  it("splits a row's recorded cost by list-price shares", () => {
    // 1M input = $3, 1M output = $15 at list price: $18; recorded $9 halves both.
    const { parts, saved } = costParts(row({ tokens: tokens(1e6, 1e6, 0, 0), cost: 9 }), RATE);
    assert.equal(parts.input, 1.5);
    assert.equal(parts.output, 7.5);
    assert.equal(saved, 0);
    const cached = costParts(row({ tokens: tokens(0, 0, 1e6, 0), cost: 0.3 }), RATE);
    assert.equal(cached.parts.cacheRead, 0.3);
    assert.ok(Math.abs(cached.saved - 2.7) < 1e-9);
  });

  it("keeps unpriced cost apart", () => {
    const { parts } = costParts(row({ model: "mystery", cost: 2 }), undefined);
    assert.equal(parts.other, 2);
    const composition = costComposition([row({ model: "mystery", cost: 2 })], RATES);
    assert.equal(composition.cost, 2);
    assert.equal(composition.models[0].priced, false);
  });

  it("compares the month to the same days of last month and forecasts its end", () => {
    const rows = [
      row({ day: "2026-11-01", cost: 5 }),
      row({ day: "2026-11-20", cost: 100 }),
      ...Array.from({ length: 7 }, (_, index) => row({ day: `2026-12-0${index + 1}`, cost: 10 })),
    ];
    const pace = monthPace(rows, RATES, "2026-12-07");
    assert.equal(pace.toDate, 70);
    assert.equal(pace.lastToDate, 5);
    assert.equal(pace.lastTotal, 105);
    assert.equal(pace.days.length, 31);
    assert.equal(pace.days[6].today, true);
    assert.equal(pace.days[7].future, true);
    // Seven full days before today: Nov 30 (none) and Dec 1–6 at $10.
    assert.equal(pace.averageDays, 7);
    assert.ok(Math.abs(pace.dailyAverage - 60 / 7) < 1e-9);
    assert.ok(Math.abs(pace.forecast - (70 + (60 / 7) * 24)) < 1e-9);
  });

  it("ranks sessions by cost and leaves daily rollups out", () => {
    const rows = [
      row({ session: "claude:a", cost: 3, firstMs: 1000, lastMs: 61_000, tokens: tokens(10, 0, 90, 0) }),
      row({ session: "claude:a", model: "opus", cost: 1, firstMs: 500, lastMs: 2000 }),
      row({ session: "codex:b", harness: "codex", cost: 6, project: "unknown" }),
      row({ session: "claude:rollup-2026-12-07", cost: 10 }),
    ];
    const sessions = topSessions(rows, RATES);
    assert.equal(sessions.count, 2);
    assert.equal(sessions.total, 20);
    assert.deepEqual(sessions.entries.map((entry) => entry.id), ["codex:b", "claude:a"]);
    const a = sessions.entries[1];
    assert.equal(a.cost, 4);
    assert.equal(a.model, "sonnet");
    assert.equal(a.otherModels, 1);
    assert.equal(a.durationMs, 60_500);
    assert.equal(a.hitRate, 0.9);
    assert.equal(a.projectName, "app");
    assert.equal(sessions.entries[0].projectName, null);
  });

  it("counts one repository on two machines as one project", () => {
    const projects = topProjects([
      row({ project: "/Users/me/work/app", cost: 4 }),
      row({ project: "D:\\work\\app", cost: 2, session: "codex:c" }),
      row({ project: "unknown", cost: 1 }),
    ], RATES);
    assert.equal(projects.entries.length, 1);
    assert.equal(projects.entries[0].cost, 6);
    assert.equal(projects.entries[0].sessions, 2);
    assert.deepEqual(projects.entries[0].paths, ["/Users/me/work/app", "D:\\work\\app"]);
    assert.equal(projects.unknown, 1);
  });

  it("puts cost on the weekday and hour it was spent", () => {
    // 2026-12-07 is a Monday.
    const grid = hourGrid([row({
      cost: 4,
      hourly: { "01": { cost: 3, tokens: { total: 1 } }, 23: { cost: 1, tokens: { total: 1 } } },
    })], RATES, 1);
    assert.equal(grid.cells[0][1], 3);
    assert.equal(grid.cells[0][23], 1);
    assert.deepEqual(grid.peak, { weekday: 0, hour: 1, cost: 3 });
    assert.equal(grid.nightShare, 1);
    const sunday = hourGrid([row({ cost: 1, hourly: { 12: { cost: 1 } } })], RATES, 0);
    assert.equal(sunday.cells[1][12], 1);
  });

  it("measures cache hits against all prompt tokens", () => {
    const [tool] = cacheByTool([row({ tokens: tokens(10, 5, 80, 10), cost: 1 })], RATES);
    assert.equal(tool.hitRate, 0.8);
  });

  it("scopes everything but the month pace to the chosen period", () => {
    const rows = [row({ day: "2026-12-07", cost: 2 }), row({ day: "2026-11-01", cost: 5, session: "claude:old" })];
    const spend = deriveSpend(rows, { today: "2026-12-07", period: "day", rates: RATES });
    assert.equal(spend.composition.cost, 2);
    assert.equal(spend.sessions.count, 1);
    assert.equal(spend.pace.lastTotal, 5);
    assert.equal(deriveSpend(rows, { today: null }), null);
  });
});

describe("spend export", () => {
  it("writes the month, the split, sessions and projects as Markdown", async () => {
    const { spendMarkdown } = await import("../stats/spend.js");
    const rows = [row({ cost: 2, tokens: tokens(1e5, 1e5, 1e6, 0), hourly: { 21: { cost: 2 } } })];
    const text = spendMarkdown(deriveSpend(rows, { today: "2026-12-07", period: "month", rates: RATES }));
    assert.match(text, /^## Spend — Last 30 days/);
    assert.match(text, /\| Month to date \(2026-12\) \| \$2\.00 \|/);
    assert.match(text, /\| 1 \| app \| claude \| sonnet \| 2026-12-07 \| 1 \| \$2\.00 \| 100% \|/);
    assert.match(text, /Busiest hour: Mon 21:00/);
    assert.equal(spendMarkdown(null), "");
  });
});
