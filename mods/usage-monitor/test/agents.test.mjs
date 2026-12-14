import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { agentDetail, agentList, deriveAgents } from "../stats/agents.js";

function row(overrides = {}) {
  return {
    day: "2026-12-07",
    session: "claude:s1",
    harness: "claude",
    provider: "anthropic",
    model: "claude-opus-5-5",
    machine: null,
    project: "/Users/coosso/Workspace/github/coosso-herdr",
    tokens: { input: 100, output: 50, cacheRead: 800, cacheWrite: 50, reasoning: 10, total: 1000 },
    messages: 4,
    cost: 0.4,
    busyMs: 120_000,
    firstMs: 1_000,
    lastMs: 121_000,
    ...overrides,
  };
}

describe("agents", () => {
  it("ranks agents across events and historical rollups while tracking rollup totals separately", () => {
    const rows = [
      row({ harness: "claude", session: "claude:s1", tokens: { input: 100, output: 50, cacheRead: 850, cacheWrite: 0, reasoning: 0, total: 1000 }, cost: 2.0, messages: 5 }),
      row({ harness: "codex", session: "codex:s2", model: "gpt-6.2-sol", tokens: { input: 200, output: 50, cacheRead: 150, cacheWrite: 0, reasoning: 0, total: 400 }, cost: 0.5, messages: 2 }),
      row({
        day: "2026-09-10",
        harness: "codex",
        session: "codex:rollup-2026-09-10",
        model: "gpt-6.2-sol",
        project: "unknown",
        tokens: { input: 500, output: 100, cacheRead: 1400, cacheWrite: 0, reasoning: 0, total: 2000 },
        cost: 1.0,
        messages: 20,
        busyMs: 0,
      }),
    ];

    const byTokens = agentList(rows, true, "tokens");
    assert.deepEqual(byTokens.list.map((a) => a.id), ["codex", "claude"]);
    assert.equal(byTokens.list[0].tokens, 2400);
    assert.equal(byTokens.list[0].rollupTokens, 2000);
    assert.equal(byTokens.list[0].sessions, 1); // rollup is excluded from session count
    assert.equal(byTokens.list[0].requests, 22);

    const byCost = agentList(rows, true, "cost");
    assert.deepEqual(byCost.list.map((a) => a.id), ["claude", "codex"]);
    assert.equal(byCost.list[0].cost, 2.0);
  });

  it("derives agent detail with token composition, canonical projects, models, model-stacked trend, and sessions", () => {
    const rows = [
      row({
        session: "claude:s1",
        project: "/Users/coosso/Workspace/github/coosso-herdr/mods/usage-monitor",
        model: "claude-opus-5-5",
        messages: 3,
        cost: 1.2,
      }),
      row({
        session: "claude:s2",
        project: "/Users/coosso/Workspace/github/coosso-herdr/.claude/worktrees/feat",
        model: "claude-sonnet-5-5",
        messages: 2,
        cost: 0.3,
        firstMs: 200_000,
        lastMs: 260_000,
      }),
      row({
        session: "claude:s3",
        project: "/Users/coosso/Workspace/github/KuroCat/src-tauri/src",
        model: "claude-opus-5-5",
        messages: 1,
        cost: 0.2,
        firstMs: 300_000,
        lastMs: 330_000,
      }),
    ];

    const detail = agentDetail(rows, "claude", true, { today: "2026-12-07", period: "week", metric: "tokens" });
    assert.equal(detail.id, "claude");
    assert.equal(detail.sessions, 3);
    assert.equal(detail.projectCount, 2);
    assert.deepEqual(detail.projects.map((p) => p.key), ["coosso-herdr", "kurocat"]);
    assert.deepEqual(detail.models.map((m) => m.name), ["claude-opus-5-5", "claude-sonnet-5-5"]);
    assert.equal(detail.composition.input, 300);
    assert.equal(detail.composition.cacheRead, 2400);
    assert.equal(detail.composition.reasoning, 30);
    assert.equal(detail.trend.weeks.length, 7);
    assert.equal(detail.sessionList[0].id, "claude:s3");
    assert.equal(detail.sessionList[0].projectKey, "kurocat");
  });

  it("filters agents by canonical project key and adapts all-time trend granularity", () => {
    const rows = [
      row({ day: "2026-12-07", harness: "claude", project: "/Users/coosso/Workspace/github/coosso-herdr" }),
      row({ day: "2026-12-05", harness: "codex", session: "codex:s2", project: "/Users/coosso/Workspace/github/KuroCat" }),
      row({ day: "2026-08-01", harness: "codex", session: "codex:rollup-2026-08-01", project: "unknown" }),
    ];

    const all = deriveAgents(rows, { today: "2026-12-07", period: "all", metric: "tokens" });
    assert.equal(all.list.length, 2);
    assert.equal(all.series.granularity, "week");
    assert.equal(all.projectOptions.length, 2);

    const onlyHerdr = deriveAgents(rows, { today: "2026-12-07", period: "all", project: "coosso-herdr" });
    assert.equal(onlyHerdr.list.length, 1);
    assert.equal(onlyHerdr.list[0].id, "claude");
    assert.equal(onlyHerdr.selected, "claude");
    assert.equal(onlyHerdr.series.granularity, "day");

    assert.equal(deriveAgents(rows, { today: null }), null);
  });

  it("carries each agent's last-30-day tokens whatever the period, for the legend's order", () => {
    const rows = [
      row({ day: "2026-12-07", harness: "claude" }),
      row({ day: "2026-11-20", harness: "claude" }),
      row({ day: "2026-12-01", harness: "codex", session: "codex:s2" }),
      row({ day: "2026-09-01", harness: "codex", session: "codex:s3" }),
    ];
    const week = deriveAgents(rows, { today: "2026-12-07", period: "week" });
    assert.deepEqual(week.monthTokens, { claude: 2000, codex: 1000 }, "the September codex row is outside 30 days");
    const noCache = deriveAgents(rows, { today: "2026-12-07", period: "all", includeCache: false });
    assert.ok(noCache.monthTokens.claude < 2000, "follows the cache setting");
  });
});
