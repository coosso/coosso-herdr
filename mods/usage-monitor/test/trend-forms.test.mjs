import { test } from "node:test";
import assert from "node:assert/strict";
import { activityLevel, legendOrder, recentChange } from "../stats/trend-forms-math.js";
import { capTopModelSeries, chartLegendOccluded, modelLegendRows, orderModelsByTokens } from "../shared/chart.js";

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

test("chartLegendOccluded detects when bars enter the fixed top-left legend box", () => {
  const mk = (vals) => vals.map((total) => ({ total }));

  // Ramp-up on the right (typical All view): top-left is clear
  assert.equal(chartLegendOccluded({
    buckets: mk([0, 0, 2, 5, 10, 12, 40, 80, 100, 15]),
    maxTotal: 100,
    plotW: 280,
    plotH: 200,
    legendW: 130,
    legendH: 96,
  }), false);

  // Tall bars on the left (typical 7d view): top-left is overlapped
  assert.equal(chartLegendOccluded({
    buckets: mk([100, 75, 14, 2, 35, 12, 0]),
    maxTotal: 100,
    plotW: 280,
    plotH: 200,
    legendW: 130,
    legendH: 96,
  }), true);
});

test("capTopModelSeries keeps top 4 models and rolls all remaining models into Other", () => {
  // 4 or fewer models with no remainder: no Other row added
  const four = capTopModelSeries({
    metric: "tokens",
    models: ["m1", "m2", "m3", "m4"],
    windowTotal: 100,
    sparks: { m1: [40], m2: [30], m3: [20], m4: [10] },
    weeks: [{ total: 100, segments: [{ name: "m1", value: 40 }, { name: "m2", value: 30 }, { name: "m3", value: 20 }, { name: "m4", value: 10 }] }],
  }, 4);
  assert.deepEqual(four.series.models, ["m1", "m2", "m3", "m4"]);
  assert.deepEqual(four.rows, [
    { name: "m1", value: 40 },
    { name: "m2", value: 30 },
    { name: "m3", value: 20 },
    { name: "m4", value: 10 },
  ]);

  // 5 named models (no prior Other): 5th rolls into Other (5 rows total)
  const five = capTopModelSeries({
    metric: "tokens",
    models: ["m1", "m2", "m3", "m4", "m5"],
    windowTotal: 105,
    sparks: { m1: [40], m2: [30], m3: [20], m4: [10], m5: [5] },
    weeks: [{ total: 105, segments: [{ name: "m1", value: 40 }, { name: "m2", value: 30 }, { name: "m3", value: 20 }, { name: "m4", value: 10 }, { name: "m5", value: 5 }] }],
  }, 4);
  assert.deepEqual(five.series.models, ["m1", "m2", "m3", "m4", "Other"]);
  assert.deepEqual(five.rows, [
    { name: "m1", value: 40 },
    { name: "m2", value: 30 },
    { name: "m3", value: 20 },
    { name: "m4", value: 10 },
    { name: "Other", value: 5 },
  ]);
  assert.deepEqual(five.series.weeks[0].segments, [
    { name: "m1", value: 40 },
    { name: "m2", value: 30 },
    { name: "m3", value: 20 },
    { name: "m4", value: 10 },
    { name: "Other", value: 5, tokens: 0 },
  ]);

  // 6 named models + prior Other: #5, #6 and prior Other merge cleanly
  const many = capTopModelSeries({
    metric: "tokens",
    models: ["m1", "m2", "m3", "m4", "m5", "m6", "Other"],
    windowTotal: 200,
    sparks: { m1: [60], m2: [40], m3: [30], m4: [20], m5: [15], m6: [10] },
    weeks: [{
      total: 200,
      segments: [
        { name: "m1", value: 60, tokens: 60 },
        { name: "m2", value: 40, tokens: 40 },
        { name: "m3", value: 30, tokens: 30 },
        { name: "m4", value: 20, tokens: 20 },
        { name: "m5", value: 15, tokens: 15 },
        { name: "m6", value: 10, tokens: 10 },
        { name: "Other", value: 25, tokens: 25 },
      ],
    }],
  }, 4);
  assert.deepEqual(many.series.models, ["m1", "m2", "m3", "m4", "Other"]);
  assert.deepEqual(many.rows, [
    { name: "m1", value: 60 },
    { name: "m2", value: 40 },
    { name: "m3", value: 30 },
    { name: "m4", value: 20 },
    { name: "Other", value: 50 },
  ]);
  assert.deepEqual(many.series.weeks[0].segments.at(-1), { name: "Other", value: 50, tokens: 50 });
});
