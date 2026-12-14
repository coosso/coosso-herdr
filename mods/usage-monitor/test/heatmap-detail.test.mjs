import { test } from "node:test";
import assert from "node:assert/strict";
import { dayDetailOf, deriveDashboard, compactDashboard } from "../stats/analytics.js";

const row = (day, harness, model, input, output, cacheRead = 0) => ({
  day, session: `${harness}:${day}`, harness, provider: model.startsWith("claude") ? "anthropic" : "openai", model,
  tokens: { input, output, cacheRead, cacheWrite: 0 }, messages: 1, cost: 0,
});

test("every heatmap day carries its own breakdown, so hover needs no round trip", () => {
  const rows = [
    row("2026-12-04", "claude", "claude-opus", 100, 50, 400),
    row("2026-12-04", "codex", "gpt-6-luna", 10, 5),
    row("2026-12-02", "codex", "gpt-6-luna", 300, 30),
  ];
  const derived = deriveDashboard({ rows, config: {} }, { today: "2026-12-04" });
  const compact = compactDashboard(derived);
  assert.deepEqual(Object.keys(compact.dayDetails).sort(), ["2026-12-02", "2026-12-04"], "only days with use");

  const today = dayDetailOf(compact.dayDetails, "2026-12-04");
  assert.deepEqual(today.totals, { input: 110, output: 55, cacheWrite: 0, cacheRead: 400, total: 565 });
  assert.equal(today.top.name, "claude-opus");
  assert.equal(today.agent, "claude");
  assert.deepEqual([today.totals, today.top, today.agent],
    [derived.selectedTotals && { input: derived.selectedTotals.input, output: derived.selectedTotals.output, cacheWrite: derived.selectedTotals.cacheWrite, cacheRead: derived.selectedTotals.cacheRead, total: derived.selectedTotals.total }, today.top, derived.selectedTopAgent],
    "today's entry matches the helper's own figures for the default day");

  const other = dayDetailOf(compact.dayDetails, "2026-12-02");
  assert.equal(other.top.name, "gpt-6-luna");
  assert.equal(other.agent, "codex");

  const empty = dayDetailOf(compact.dayDetails, "2026-12-03");
  assert.deepEqual([empty.totals.total, empty.top, empty.agent], [0, null, null], "a quiet day reads as zero");
});
