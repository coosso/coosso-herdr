import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildInsightsSummary,
  formatCompact,
  formatCost,
  formatCostCompact,
  formatHitRate,
  freshInput,
} from "../lib/insights-data.js";
import { effectivePrefs, setDayStartHour, setInsightsMetric, setInsightsPeriod } from "../lib/prefs.js";

describe("insights-data", () => {
  it("computes freshInput respecting input_token_semantics", () => {
    assert.equal(freshInput(1000, 400, 0), 1000);
    assert.equal(freshInput(1000, 400, 1), 600);
    assert.equal(freshInput(200, 500, 1), 0);
  });

  it("formats compact numbers, costs, and cache hit rates", () => {
    assert.equal(formatCompact(950), "950");
    assert.equal(formatCompact(12500), "12.5K");
    assert.equal(formatCompact(3450000), "3.45M");
    assert.equal(formatCost(0), "$0.00");
    assert.equal(formatCost(0.0042), "$0.0042");
    assert.equal(formatCost(1234.56), "$1,234.56");
    assert.equal(formatCostCompact(0), "$0");
    assert.equal(formatCostCompact(42.5), "$42.5");
    assert.equal(formatCostCompact(1250), "$1.3K");
    assert.equal(formatHitRate(100, 900), "90.0%");
    assert.equal(formatHitRate(0, 0), "0%");
  });

  it("builds day (hourly), week (7d), and month (30d) summaries from CC Switch calls and rollups", () => {
    const todayDate = new Date(2026, 11, 4, 14, 30, 0);
    const yesterdayDate = new Date(2026, 11, 3, 10, 0, 0);
    const calls = [
      {
        app_type: "claude",
        model: "claude-sonnet-4",
        pricing_model: "claude-sonnet-4",
        session_id: "s1",
        created_at: Math.floor(todayDate.getTime() / 1000),
        input_token_semantics: 0,
        input_tokens: 1000,
        output_tokens: 500,
        cache_read_tokens: 4000,
        cache_creation_tokens: 200,
        total_cost_usd: 1.25,
      },
      {
        app_type: "codex",
        model: "gpt-5",
        pricing_model: "gpt-5",
        session_id: "s2",
        created_at: Math.floor(yesterdayDate.getTime() / 1000),
        input_token_semantics: 1,
        input_tokens: 3000,
        output_tokens: 400,
        cache_read_tokens: 2000,
        cache_creation_tokens: 0,
        total_cost_usd: 0.75,
      },
    ];
    const rollups = [
      {
        date: "2026-11-20",
        app_type: "claude",
        model: "claude-opus-4",
        pricing_model: "claude-opus-4",
        input_token_semantics: 0,
        request_count: 5,
        input_tokens: 2000,
        output_tokens: 1000,
        cache_read_tokens: 1000,
        cache_creation_tokens: 500,
        total_cost_usd: 3.5,
      },
    ];

    const summary = buildInsightsSummary({
      calls,
      rollups,
      source: "ccswitch",
      today: "2026-12-04",
      nowMs: todayDate.getTime(),
    });

    assert.equal(summary.periods.day.totals.total, 5700);
    assert.equal(summary.periods.day.totals.messages, 1);
    assert.equal(summary.periods.day.totals.sessions, 1);
    assert.equal(summary.periods.day.totals.cost, 1.25);
    assert.equal(summary.periods.day.series.tokens.granularity, "hour");
    assert.equal(summary.periods.day.series.tokens.buckets.length, 24);
    assert.equal(summary.periods.day.series.tokens.buckets[14].total, 5700);

    assert.equal(summary.periods.week.totals.total, 5700 + 3400);
    assert.equal(summary.periods.week.totals.messages, 2);
    assert.equal(summary.periods.week.totals.cost, 2.0);
    assert.equal(summary.periods.week.series.cost.buckets.length, 7);

    assert.equal(summary.periods.month.totals.total, 5700 + 3400 + 4500);
    assert.equal(summary.periods.month.totals.messages, 7);
    assert.equal(summary.periods.month.totals.cost, 5.5);
    assert.equal(summary.periods.month.series.requests.buckets.length, 30);

    assert.equal(summary.periods.all.totals.total, 5700 + 3400 + 4500);
    assert.equal(summary.periods.all.series.tokens.granularity, "week");
    assert.equal(summary.periods.all.series.tokens.buckets.length, 26);
  });

  it("persists insightsPeriod, insightsMetric, and dayStartHour in prefs", () => {
    const p0 = effectivePrefs();
    assert.equal(p0.insightsPeriod, "day");
    assert.equal(p0.insightsMetric, "tokens");
    assert.equal(p0.dayStartHour, 0);
    const p1 = setInsightsPeriod(p0, "all");
    assert.equal(p1.insightsPeriod, "all");
    const p2 = setInsightsMetric(p1, "cost");
    assert.equal(p2.insightsMetric, "cost");
    const p3 = setDayStartHour(p2, 4);
    assert.equal(p3.dayStartHour, 4);
    assert.equal(setDayStartHour(p3, 99).dayStartHour, 23);
    assert.equal(setInsightsPeriod(p3, "bogus").insightsPeriod, "all");
    assert.equal(setInsightsMetric(p3, "bogus").insightsMetric, "cost");
  });

  it("shifts Today boundary when dayStartHour is set", () => {
    // 2026-12-05 01:30 local time with dayStartHour=4 belongs to logical day 2026-12-04.
    const lateNight = new Date(2026, 11, 5, 1, 30, 0);
    const evening = new Date(2026, 11, 4, 21, 0, 0);
    const calls = [
      {
        app_type: "claude",
        model: "claude-sonnet-4",
        pricing_model: "claude-sonnet-4",
        session_id: "s1",
        created_at: Math.floor(evening.getTime() / 1000),
        input_token_semantics: 0,
        input_tokens: 1000,
        output_tokens: 500,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        total_cost_usd: 1.0,
      },
      {
        app_type: "claude",
        model: "claude-sonnet-4",
        pricing_model: "claude-sonnet-4",
        session_id: "s1",
        created_at: Math.floor(lateNight.getTime() / 1000),
        input_token_semantics: 0,
        input_tokens: 2000,
        output_tokens: 500,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        total_cost_usd: 2.0,
      },
    ];
    const summary = buildInsightsSummary({
      calls,
      source: "ccswitch",
      dayStartHour: 4,
      nowMs: lateNight.getTime(),
    });
    assert.equal(summary.today, "2026-12-04");
    assert.equal(summary.periods.day.totals.total, 4000);
    assert.equal(summary.periods.day.totals.cost, 3.0);
    assert.equal(summary.periods.day.series.tokens.buckets[0].label, "4h");
    assert.equal(summary.periods.day.series.tokens.buckets[23].label, "3h");
  });
});
