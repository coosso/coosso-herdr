process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import { rowsFromCcSwitch, freshInput, providerOf, syncMachineOf } from "../stats/core/ccswitch.mjs";
import { mergeSnapshots } from "../stats/merge.mjs";
import {
  THIS_COMPUTER,
  buildModelSeries,
  deriveDashboard,
  derivePopoverSummary,
  formatCost,
  formatCostCompact,
  leaderboard,
} from "../stats/analytics.js";

const call = (over) => ({
  app_type: "claude", model: "claude-opus-5-5", pricing_model: null, session_id: "s1",
  created_at: Date.UTC(2026, 11, 4, 10) / 1000, input_token_semantics: 0,
  input_tokens: 2, output_tokens: 100, cache_read_tokens: 1000, cache_creation_tokens: 50,
  total_cost_usd: "0.025", ...over,
});

test("Codex's input has its cached tokens taken out once", () => {
  assert.equal(freshInput(1500, 1000, 1), 500);
  assert.equal(freshInput(2, 1000, 0), 2);
  assert.equal(freshInput(16, 289, 2), 16);
});

test("providers come from the model's name", () => {
  assert.equal(providerOf("claude-opus-5-5", "claude"), "anthropic");
  assert.equal(providerOf("gpt-6.2-sol", "codex"), "openai");
  assert.equal(providerOf("gemini-4-neon-high", "agy"), "google");
  assert.equal(providerOf("deepseek-v4-pro", "claude"), "deepseek");
  assert.equal(providerOf("mai-code-2-flash", "copilot"), "copilot");
});

test("calls group by local day, session and model; projects and active time come from Insights' rows", () => {
  const known = [{ session: "claude:s1", day: "2026-12-04", project: "/w/app", activeMs: 9000, longestTaskMs: 4000 }];
  const rows = rowsFromCcSwitch([
    call({}),
    call({ output_tokens: 200 }),
    call({ model: "claude-sonnet-5-5" }),
    call({ app_type: "codex", model: "gpt-6.2-sol", session_id: "c1", input_token_semantics: 1, input_tokens: 1500 }),
  ], [], known);
  const opus = rows.find((r) => r.model === "claude-opus-5-5");
  assert.deepEqual({ ...opus, tokens: undefined, hourly: undefined }, {
    day: "2026-12-04", session: "claude:s1", harness: "claude", provider: "anthropic", model: "claude-opus-5-5",
    machine: null,
    project: "/w/app", tokens: undefined, hourly: undefined, messages: 2, cost: 0.05, activeMs: 9000, longestTaskMs: 4000,
  });
  assert.deepEqual(opus.tokens, { input: 4, output: 300, cacheRead: 2000, cacheWrite: 100, reasoning: 0, total: 2404 });
  assert.equal(Object.values(opus.hourly).reduce((sum, s) => sum + s.messages, 0), 2);
  // Active time once per session and day, not again on its other model's row.
  assert.equal(rows.find((r) => r.model === "claude-sonnet-5-5").activeMs, 0);
  const codex = rows.find((r) => r.harness === "codex");
  assert.equal(codex.tokens.input, 500);
  assert.equal(codex.project, "unknown");
});

test("daily rollups become one row per day and model, and Antigravity keeps Insights' name", () => {
  const rows = rowsFromCcSwitch([], [
    { date: "2026-08-10", app_type: "claude", model: "deepseek-v4-pro", pricing_model: "", input_token_semantics: 0, request_count: 7, input_tokens: 10, output_tokens: 20, cache_read_tokens: 30, cache_creation_tokens: 0, total_cost_usd: "1.25" },
    { date: "2026-11-20", app_type: "agy", model: "gemini-4-neon-high", pricing_model: "", input_token_semantics: 2, request_count: 3, input_tokens: 1, output_tokens: 1, cache_read_tokens: 1, cache_creation_tokens: 0, total_cost_usd: "0.75" },
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.day, r.harness, r.provider, r.messages, r.tokens.total, r.cost]), [
    ["2026-08-10", "claude", "deepseek", 7, 60, 1.25],
    ["2026-11-20", "antigravity", "google", 3, 3, 0.75],
  ]);
});

test("model usage chart and leaderboard switch between tokens, requests, and cost", () => {
  const rows = [
    { day: "2026-12-04", session: "s1", provider: "anthropic", model: "claude-opus", tokens: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0 }, messages: 2, cost: 10.5 },
    { day: "2026-12-04", session: "s2", provider: "google", model: "gemini-flash", tokens: { input: 5000, output: 5000, cacheRead: 0, cacheWrite: 0 }, messages: 50, cost: 0.5 },
    { day: "2026-12-04", session: "s3", provider: "openai", model: "gpt-mini", tokens: { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 }, messages: 100, cost: 1.0 },
  ];
  const byTokens = leaderboard(rows, null, { metric: "tokens" });
  assert.equal(byTokens.entries[0].name, "gemini-flash");
  assert.equal(byTokens.totalTokens, 12200);

  const byRequests = leaderboard(rows, null, { metric: "requests" });
  assert.equal(byRequests.entries[0].name, "gpt-mini");
  assert.equal(byRequests.entries[0].requests, 100);
  assert.equal(byRequests.totalRequests, 152);

  const byCost = leaderboard(rows, null, { metric: "cost" });
  assert.equal(byCost.entries[0].name, "claude-opus");
  assert.equal(byCost.entries[0].cost, 10.5);
  assert.equal(byCost.totalCost, 12);

  const seriesCost = buildModelSeries(rows, { endDay: "2026-12-04", weeks: 2, metric: "cost" });
  assert.equal(seriesCost.metric, "cost");
  assert.deepEqual(seriesCost.models, ["claude-opus", "gpt-mini", "gemini-flash"]);
  assert.equal(seriesCost.windowTotal, 12);

  const seriesRequests = buildModelSeries(rows, { endDay: "2026-12-04", weeks: 2, metric: "requests" });
  assert.equal(seriesRequests.metric, "requests");
  assert.deepEqual(seriesRequests.models, ["gpt-mini", "gemini-flash", "claude-opus"]);
  assert.equal(seriesRequests.windowTotal, 152);

  const derived = deriveDashboard({ rows, config: {} }, { today: "2026-12-04", modelMetric: "cost" });
  assert.equal(derived.modelMetric, "cost");
  assert.equal(derived.modelSeries.metric, "cost");
  assert.equal(derived.leaders.metric, "cost");
  assert.equal(derived.leaders.entries[0].name, "claude-opus");
});

test("cost formatting handles zero, sub-cent, standard, and large values", () => {
  assert.equal(formatCost(0), "$0.00");
  assert.equal(formatCost(0.0025), "$0.0025");
  assert.equal(formatCost(12.5), "$12.50");
  assert.equal(formatCost(1265.706), "$1,265.71");
  assert.equal(formatCostCompact(0), "$0");
  assert.equal(formatCostCompact(0.5), "$0.5");
  assert.equal(formatCostCompact(12.5), "$12.5");
  assert.equal(formatCostCompact(250.4), "$250");
  assert.equal(formatCostCompact(1250), "$1.25K");
});

test("model usage chart follows rolling week (7d), rolling month (30d), and all periods", () => {
  const rows = [
    { day: "2026-08-15", session: "s1", provider: "anthropic", model: "claude-opus", tokens: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0 }, messages: 2, cost: 4 },
    { day: "2026-11-15", session: "s2", provider: "anthropic", model: "claude-opus", tokens: { input: 150, output: 150, cacheRead: 0, cacheWrite: 0 }, messages: 3, cost: 6 },
    { day: "2026-11-30", session: "s3", provider: "anthropic", model: "claude-opus", tokens: { input: 200, output: 200, cacheRead: 0, cacheWrite: 0 }, messages: 4, cost: 8 },
    { day: "2026-12-04", session: "s4", provider: "google", model: "gemini-flash", tokens: { input: 300, output: 300, cacheRead: 0, cacheWrite: 0 }, messages: 6, cost: 12 },
  ];
  const week = deriveDashboard({ rows, config: {} }, { today: "2026-12-04", period: "week", modelMetric: "cost" });
  assert.equal(week.range.start, "2026-11-28");
  assert.equal(week.range.end, "2026-12-04");
  assert.equal(week.modelSeries.granularity, "day");
  assert.equal(week.modelSeries.weeks.length, 7);
  assert.equal(week.modelSeries.windowTotal, 20);
  assert.equal(week.modelSeries.windowTotal, week.leaders.totalCost);
  assert.equal(week.totals.cost, 20);
  assert.equal(week.totals.messages, 10);

  const month = deriveDashboard({ rows, config: {} }, { today: "2026-12-04", period: "month", modelMetric: "cost" });
  assert.equal(month.range.start, "2026-11-05");
  assert.equal(month.range.end, "2026-12-04");
  assert.equal(month.modelSeries.granularity, "day");
  assert.equal(month.modelSeries.weeks.length, 30);
  assert.equal(month.modelSeries.windowTotal, 26);
  assert.equal(month.modelSeries.windowTotal, month.leaders.totalCost);
  assert.equal(month.totals.cost, 26);
  assert.equal(month.totals.messages, 13);

  const all = deriveDashboard({ rows, config: {} }, { today: "2026-12-04", period: "all", modelMetric: "cost" });
  assert.equal(all.modelSeries.granularity, "week");
  assert.equal(all.modelSeries.weeks.length, 26);
  assert.equal(all.modelSeries.windowTotal, 30);
});

test("WebDAV-synced rows keep per-machine identity for both combined and per-machine views", () => {
  assert.equal(syncMachineOf("req-1"), null);
  assert.equal(syncMachineOf("sync:mac-mini:req-1"), "mac-mini");
  assert.equal(syncMachineOf("sync:work-pc:prov-1"), "work-pc");

  const rows = rowsFromCcSwitch([
    call({ request_id: "local-1", session_id: "s1", input_tokens: 1000, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_cost_usd: "1.0" }),
    call({ request_id: "sync:mac-mini:r1", session_id: "mac-mini:s1", input_tokens: 3000, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_cost_usd: "3.0" }),
  ], [
    { date: "2026-11-01", app_type: "claude", provider_id: "p1", model: "claude-opus-5-5", pricing_model: "", input_token_semantics: 0, request_count: 2, input_tokens: 500, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_cost_usd: "0.5" },
    { date: "2026-11-01", app_type: "claude", provider_id: "sync:mac-mini:p1", model: "claude-opus-5-5", pricing_model: "", input_token_semantics: 0, request_count: 4, input_tokens: 1500, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_cost_usd: "1.5" },
  ]);

  assert.equal(rows.length, 4);
  const merged = mergeSnapshots({ rows, config: {}, generatedAt: "2026-12-04T12:00:00Z" }, [
    // A Herdr remote record with the same name must not double-count WebDAV rows.
    { version: 1, machine: "mac-mini", fetchedAt: "2026-12-04T12:00:00Z", snapshot: { rows: [{ day: "2026-12-04", session: "dup", harness: "claude", provider: "anthropic", model: "claude-opus-5-5", tokens: { input: 999999 } }] } },
  ]);
  assert.deepEqual(merged.machines.map((m) => [m.name, m.source ?? "local"]), [
    [null, "local"],
    ["mac-mini", "webdav"],
  ]);

  const allDash = deriveDashboard(merged, { today: "2026-12-04", period: "all" });
  const localDash = deriveDashboard(merged, { today: "2026-12-04", period: "all", filters: { machine: THIS_COMPUTER } });
  const remoteDash = deriveDashboard(merged, { today: "2026-12-04", period: "all", filters: { machine: "mac-mini" } });
  assert.equal(allDash.lifetime.total, 6000);
  assert.equal(localDash.lifetime.total, 1500);
  assert.equal(remoteDash.lifetime.total, 4500);
  assert.equal(allDash.lifetime.cost, 6);
  assert.equal(localDash.lifetime.cost, 1.5);
  assert.equal(remoteDash.lifetime.cost, 4.5);
  // Model usage keeps its own machine filter: stats on this computer, models from every machine.
  const splitDash = deriveDashboard(merged, { today: "2026-12-04", period: "all", filters: { machine: THIS_COMPUTER }, modelMachine: "all" });
  assert.equal(splitDash.lifetime.total, 1500);
  assert.equal(splitDash.totals.total, 6000);
  const remoteModels = deriveDashboard(merged, { today: "2026-12-04", period: "all", modelMachine: "mac-mini" });
  assert.equal(remoteModels.lifetime.total, 6000);
  assert.equal(remoteModels.totals.total, 4500);

  const pop = derivePopoverSummary(merged, { today: "2026-12-04" });
  assert.deepEqual(pop.machines, [THIS_COMPUTER, "mac-mini"]);
  assert.equal(pop.periods.all.totals.total, 6000);
  assert.equal(pop.byMachine[THIS_COMPUTER].all.totals.total, 1500);
  assert.equal(pop.byMachine["mac-mini"].all.totals.total, 4500);
  assert.equal(pop.byMachine["mac-mini"].day.totals.total, 3000);
});
