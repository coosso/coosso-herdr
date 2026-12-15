import { test } from "node:test";
import assert from "node:assert/strict";
import { activityLevel, legendOrder, recentChange } from "../stats/trend-forms-math.js";
import { modelLegendRows, orderModelsByTokens } from "../shared/chart.js";

test("recent change compares the last quarter with the span before it", () => {
  assert.equal(recentChange([1, 1, 1, 1, 2, 2, 3, 3]), 0.5);
  assert.equal(recentChange([1, 1, 1, 1, 4, 4, 1, 1]), -0.75);
  assert.equal(recentChange([5, 0, 0, 0, 0, 0, 0, 2]), Infinity);
  assert.equal(recentChange([5, 5, 0, 0]), null);
  assert.equal(recentChange([3]), null);
});

test("activity levels: none for zero, top step for the busiest cell", () => {
  assert.equal(activityLevel(0, 100), -1);
  assert.equal(activityLevel(5, 0), -1);
  assert.equal(activityLevel(100, 100), 4);
  assert.equal(activityLevel(1, 100), 0);
  assert.ok(activityLevel(30, 100) > activityLevel(5, 100));
});

test("legend rows rank agents by last-30-day tokens, Other always last", () => {
  const items = [
    { key: "Other", total: 4 },
    { key: "codex", total: 400 },
    { key: "claude", total: 300 },
    { key: "pi", total: 10 },
  ];
  const month = { codex: 50, claude: 900, pi: 50 };
  assert.deepEqual(legendOrder(items, (i) => month[i.key]).map((i) => i.key), ["claude", "codex", "pi", "Other"],
    "month tokens first, the window total breaks the codex/pi tie");
  assert.deepEqual(legendOrder(items).map((i) => i.key), ["codex", "claude", "pi", "Other"], "no rank: window total");
});

test("orderModelsByTokens orders popup model legend by token volume with Other last", () => {
  const models = ["gpt-6.2-sol", "Other", "claude-opus-5-5", "gemini-4-neon"];
  const tokenSeries = {
    sparks: {
      "claude-opus-5-5": [100, 400],
      "gemini-4-neon": [250, 150],
      "gpt-6.2-sol": [50, 50],
    },
  };
  assert.deepEqual(
    orderModelsByTokens(models, tokenSeries),
    ["claude-opus-5-5", "gemini-4-neon", "gpt-6.2-sol", "Other"],
  );
  // Falls back to existing order with Other last when tokenSeries is unavailable
  assert.deepEqual(
    orderModelsByTokens(["b", "Other", "a"], null),
    ["b", "a", "Other"],
  );
});

test("modelLegendRows attaches tokens, requests, and cost in token order with exact Other remainder", () => {
  const models = ["gpt-6.2-sol", "Other", "claude-opus-5-5"];
  const seriesByMetric = {
    tokens: {
      windowTotal: 1000,
      sparks: { "claude-opus-5-5": [400, 200], "gpt-6.2-sol": [150, 100], "small-m": [150] },
    },
    requests: {
      windowTotal: 50,
      sparks: { "claude-opus-5-5": [10, 5], "gpt-6.2-sol": [20, 10], "small-m": [5] },
    },
    cost: {
      windowTotal: 12.5,
      sparks: { "claude-opus-5-5": [5.5, 2.5], "gpt-6.2-sol": [2, 1], "small-m": [1.5] },
    },
  };
  assert.deepEqual(modelLegendRows(models, seriesByMetric), [
    { name: "claude-opus-5-5", tokens: 600, requests: 15, cost: 8 },
    { name: "gpt-6.2-sol", tokens: 250, requests: 30, cost: 3 },
    { name: "Other", tokens: 150, requests: 5, cost: 1.5 },
  ]);
});
