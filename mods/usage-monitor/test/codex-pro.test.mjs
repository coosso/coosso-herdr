// Codex Pro has a weekly quota and no 5-hour one. Codex then sends the week in
// the slot that holds the 5-hour window on the other plans.
process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ingestNativeLogs } from "../ledger/native-ingest.mjs";
import { recordLiveLimitReport } from "../ledger/quota-store.mjs";
import { openLedger } from "../ledger/schema.mjs";
import { focusModel } from "../limits/lib/focus.js";
import { cardModel } from "../limits/lib/view.js";
import claude from "../limits/providers/claude.js";
import codex from "../limits/providers/codex.js";
import { derivePlanUsage } from "../stats/plan-usage.js";
import { NOW, read } from "./_util.js";

const pro = () => codex.parse(read("codex-app-server.pro.json"), NOW);
const plus = () => codex.parse(read("codex-app-server.plus.json"), NOW);
const agentOn = (key) => ({ address: "t1", tab: "tb1", app: null, program: { key }, focused: true });

test("a Pro reply is the week alone, under the id the week has on every plan", () => {
  assert.deepEqual(pro().windows, [
    { id: "codex:secondary", short: "wk", long: "Weekly", percent: 2, resetsAt: 1794380200, durationSec: 604800 },
  ]);
  assert.deepEqual(plus().windows.map((w) => [w.id, w.short]), [["codex:primary", "5h"], ["codex:secondary", "wk"]]);
});

test("a Pro reading from Codex's session log names the week the same way", () => {
  const snapshot = {
    timestamp: "2026-11-04T07:00:00.000Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      rate_limits: {
        limit_id: "codex", limit_name: null, plan_type: "prolite",
        primary: { used_percent: 2, window_minutes: 10080, resets_at: 1794380200 }, secondary: null,
      },
    },
  };
  const { fallback } = codex.parse(JSON.stringify({ snapshot }), NOW);
  assert.deepEqual(fallback.windows.map((w) => [w.id, w.long]), [["codex:secondary", "Weekly"]]);
});

test("the bar gives a Pro week the whole block, with no empty 5-hour line", () => {
  const lines = (reading) => focusModel(agentOn("codex"), [codex], reading, NOW).rows
    .map((r) => [r.five === null ? "no line" : r.five.percent, r.week.percent]);
  assert.deepEqual(lines(pro()), [["no line", 2]]);
  assert.deepEqual(lines(plus()), [[0, 11]]);
});

test("the bar keeps its 5-hour line when a reading says nothing about the plan", () => {
  const empty = { fill: 0, level: "ok", left: "–", percent: null, tick: null };
  const weekOnly = { windows: [{ id: "weekly_all", short: "wk", percent: 23, resetsAt: NOW + 86400, durationSec: 604800 }] };
  assert.deepEqual(focusModel(agentOn("codex"), [codex], null, NOW).rows, [{ five: empty, week: empty }], "still loading");
  assert.deepEqual(focusModel(agentOn("claude"), [claude], weekOnly, NOW).rows[0].five, empty, "Claude may leave an idle 5-hour window out");
});

test("hiding the 5-hour window on Plus doesn't hide the week after moving to Pro", () => {
  const prefs = { hidden: [], hiddenWindows: ["codex:codex:primary"], shownWindows: [] };
  assert.equal(focusModel(agentOn("codex"), [codex], pro(), NOW, { prefs })?.rows[0].week.percent, 2);
  const states = { codex: { report: pro(), lastGood: pro(), installed: true } };
  assert.deepEqual(cardModel(states, NOW, [codex], prefs).groups[0].rows.map((r) => r.long), ["Weekly"]);
});

test("Codex plans go by the names Codex itself shows", () => {
  const shown = (p, plan) => {
    const report = { ...pro(), plan };
    return cardModel({ [p.id]: { report, lastGood: report, installed: true } }, NOW, [p]).groups[0].plan;
  };
  assert.equal(shown(codex, "prolite"), "Pro 100");
  assert.equal(shown(codex, "pro"), "Pro 200");
  assert.equal(shown(codex, "plus"), "Plus");
  assert.equal(shown(codex, null), null);
  assert.equal(shown(claude, "pro"), "Pro");
});

const HOUR_S = 3600;
const DAY_S = 24 * HOUR_S;
const window = (usedPercent, windowDurationMins, resetsAt) => ({ usedPercent, windowDurationMins, resetsAt });

// What the app records for a Codex reply read at `at` (epoch seconds).
function record(db, at, planType, primary, secondary) {
  const limit = { limitId: "codex", limitName: null, primary, secondary, planType };
  const reply = { id: 2, result: { rateLimits: limit, rateLimitsByLimitId: { codex: limit } } };
  recordLiveLimitReport(db, { providerId: "codex", report: codex.parse(JSON.stringify(reply), at) });
}

async function withLedger(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-codex-pro-"));
  const db = openLedger(path.join(dir, "ledger.db"));
  try {
    await fn(db, dir);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const storedWindows = (db) => db.prepare(`
  SELECT window_kind AS kind, used_percent AS used, resets_at_ms / 1000 AS resets, ended_at_ms / 1000 AS ended
  FROM quota_snapshots ORDER BY window_kind, resets_at_ms`).all().map((r) => ({ ...r }));

test("upgrading to Pro while the 5-hour window is idle starts a new week", async () => {
  await withLedger((db) => {
    const readAt = NOW;
    const upgradedAt = NOW + HOUR_S;
    record(db, readAt, "plus", window(0, 300, readAt + 5 * HOUR_S), window(40, 10080, NOW + 3 * DAY_S));
    record(db, upgradedAt + 60, "prolite", window(1, 10080, upgradedAt + 7 * DAY_S), null);
    assert.deepEqual(storedWindows(db), [
      { kind: "5h", used: 0, resets: readAt + 5 * HOUR_S, ended: 0 },
      { kind: "7d", used: 40, resets: NOW + 3 * DAY_S, ended: upgradedAt },
      { kind: "7d", used: 1, resets: upgradedAt + 7 * DAY_S, ended: 0 },
    ]);
  });
});

test("a Pro week read live and from Codex's session log is one cycle", async () => {
  await withLedger(async (db, dir) => {
    const resets = NOW + 6 * DAY_S;
    const logs = path.join(dir, ".codex", "sessions", "2026", "11", "04");
    mkdirSync(logs, { recursive: true });
    writeFileSync(path.join(logs, "rollout-pro.jsonl"), `${JSON.stringify({
      timestamp: new Date(NOW * 1000).toISOString(),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: null,
        rate_limits: {
          limit_id: "codex", limit_name: null, plan_type: "prolite",
          primary: { used_percent: 2, window_minutes: 10080, resets_at: resets }, secondary: null,
        },
      },
    })}\n`);
    await ingestNativeLogs(db, { home: dir, machineId: "m1" });
    record(db, NOW + 60, "prolite", window(3, 10080, resets), null);
    assert.deepEqual(storedWindows(db), [{ kind: "7d", used: 3, resets, ended: 0 }]);
  });
});

const ACCOUNT = "codex:a@x.io";
const HOUR_MS = HOUR_S * 1000;
const DAY_MS = DAY_S * 1000;
const UPGRADE = Date.UTC(2026, 11, 16, 16, 40, 15);
const PLUS_WEEK = UPGRADE - 2 * DAY_MS;

const call = (tsMs, over = {}) => ({
  tsMs, harness: "codex", provider: "openai", model: "gpt-6.2-sol", effort: "low", accountId: ACCOUNT, sessionId: "s",
  input: 100, output: 500, cacheRead: 5_000, cost: 0.02, ...over,
});
const snapshot = (windowKind, resetsAtMs, observedAtMs, usedPercent, over = {}) => ({
  accountId: ACCOUNT, harness: "codex", poolId: "codex", windowKind, resetsAtMs, observedAtMs, usedPercent, ...over,
});

// Two days of a Plus week, then an upgrade that starts a Pro week.
const upgraded = () => ({
  events: [call(PLUS_WEEK + HOUR_MS), call(PLUS_WEEK + 2 * HOUR_MS), call(UPGRADE + HOUR_MS), call(UPGRADE + 7 * HOUR_MS)],
  snapshots: [
    snapshot("5h", PLUS_WEEK + 6 * HOUR_MS, PLUS_WEEK + 2 * HOUR_MS, 40, { plan: "plus" }),
    snapshot("7d", PLUS_WEEK + 7 * DAY_MS, UPGRADE - HOUR_MS, 77, { plan: "plus" }),
    snapshot("7d", UPGRADE + 7 * DAY_MS, UPGRADE + 8 * HOUR_MS, 2, { plan: "prolite" }),
  ],
  nowMs: UPGRADE + 8 * HOUR_MS,
});
const accountIn = (inputs, id = ACCOUNT) => derivePlanUsage(inputs).accounts.find((a) => a.id === id);

test("a Pro week shows no 5-hour windows, the Plus week before it keeps its own", () => {
  const [proWeek, plusWeek] = accountIn(upgraded()).pools.codex.windows7d;
  assert.deepEqual([proWeek.actual.requests, plusWeek.actual.requests], [2, 2]);
  assert.equal(proWeek.fiveHourStats.cycleCount, 0);
  assert.equal(plusWeek.fiveHourStats.cycleCount, 1);
});

test("a Pro week gets no 5-hour capacity from the Plus weeks", () => {
  const [proWeek, plusWeek] = accountIn(upgraded()).pools.codex.windows7d;
  assert.equal(proWeek.primaryBenchmark.est5hTokens, null);
  assert.ok(plusWeek.primaryBenchmark.est5hTokens > 0);
});

test("the account's plan is the one its newest reading names", () => {
  const { events, snapshots, nowMs } = upgraded();
  assert.equal(accountIn({ events, snapshots, nowMs }).plan, "prolite");
  assert.equal(accountIn({ events, snapshots: snapshots.toReversed(), nowMs }).plan, "prolite");
});

test("weeks without a Codex reading still estimate their 5-hour windows", () => {
  const events = [call(PLUS_WEEK + HOUR_MS), call(PLUS_WEEK + 2 * HOUR_MS)];
  const nowMs = PLUS_WEEK + DAY_MS;
  const week = (snapshots) => accountIn({ events, snapshots, nowMs }).pools.codex.windows7d[0].fiveHourStats.cycleCount;
  assert.equal(week([]), 1, "never read");
  assert.equal(week([snapshot("7d", PLUS_WEEK + 7 * DAY_MS, PLUS_WEEK + 7 * DAY_MS, 100, { source: "manual" })]), 1, "only marked by hand");

  const claudeEvents = events.map((e) => ({ ...e, harness: "claude", provider: "anthropic", model: "claude-opus-5-5", accountId: "claude:a@x.io" }));
  const claudeWeek = snapshot("7d", PLUS_WEEK + 7 * DAY_MS, nowMs, 20, { accountId: "claude:a@x.io", harness: "claude", poolId: "default" });
  const { pools } = accountIn({ events: claudeEvents, snapshots: [claudeWeek], nowMs }, "claude:a@x.io");
  assert.equal(pools.default.windows7d[0].fiveHourStats.cycleCount, 1, "Claude may leave an idle 5-hour window out");
});

// A quota belongs to a plan: Pro's is about ten times Plus's, so neither sizes the other.
const CALL_TOKENS = 5_600;
// Whole weeks, oldest first: `calls` identical calls used `percent` of the quota.
const history = (...weeks) => {
  const starts = weeks.map((_, i) => UPGRADE + i * 7 * DAY_MS);
  return {
    events: weeks.flatMap(({ calls }, i) => Array.from({ length: calls }, (_, n) => call(starts[i] + (n + 1) * 60_000))),
    snapshots: weeks.flatMap(({ plan, percent }, i) => (percent == null ? []
      : [snapshot("7d", starts[i] + 7 * DAY_MS, starts[i] + 5 * DAY_MS, percent, { plan })])),
    nowMs: starts.at(-1) + 6 * DAY_MS,
  };
};
const poolOf = (...weeks) => accountIn(history(...weeks)).pools.codex;
const inCalls = (full) => (full ? Math.round(full.tokens / CALL_TOKENS) : null);
const PLUS_WEEKS = [{ plan: "plus", calls: 9, percent: 90 }, { plan: "plus", calls: 8, percent: 80 }];

test("the first Pro week is sized by its own percentage, not by the Plus weeks", () => {
  const { windows7d, calibration } = poolOf(...PLUS_WEEKS, { plan: "prolite", calls: 2, percent: 2 });
  assert.deepEqual(windows7d.map((w) => inCalls(w.estimatedFull)), [100, 10, 10]);
  assert.deepEqual(windows7d.map((w) => Boolean(w.estimatedFull.rough)), [true, false, false]);
  assert.deepEqual(windows7d.map((w) => inCalls(w.planFull)), [null, 10, 10], "the Plus baseline stops where Pro starts");
  assert.equal(calibration["7d"].sampleCount, 0, "no Pro week has got far enough");
});

test("a plan's early weeks are read together until one gets far enough", () => {
  const early = poolOf(...PLUS_WEEKS, { plan: "prolite", calls: 10, percent: 10 }, { plan: "prolite", calls: 5, percent: 2 });
  assert.deepEqual(early.windows7d.map((w) => inCalls(w.estimatedFull)), [125, 125, 10, 10], "15 calls used 12%");

  const later = poolOf(...PLUS_WEEKS, { plan: "prolite", calls: 40, percent: 40 }, { plan: "prolite", calls: 3, percent: 1 });
  assert.deepEqual(later.windows7d.map((w) => inCalls(w.estimatedFull)), [100, 100, 10, 10]);
  assert.deepEqual(later.windows7d.map((w) => inCalls(w.planFull)), [100, 100, 10, 10]);
  assert.ok(later.windows7d.every((w) => !w.estimatedFull.rough));
});

test("a week with no plan on record is on the plan around it", () => {
  const unread = { calls: 4 };
  const nameless = { plan: "", calls: 1, percent: 5 };
  const { windows7d } = poolOf(unread, ...PLUS_WEEKS, nameless, { plan: "prolite", calls: 2, percent: 2 });
  assert.deepEqual(windows7d.map((w) => inCalls(w.estimatedFull)), [100, 10, 10, 10, 10]);
});

test("an account that never got far enough on any plan still shows no estimate", () => {
  const { windows7d } = poolOf({ plan: "plus", calls: 1, percent: 10 }, { plan: "prolite", calls: 2, percent: 2 });
  assert.deepEqual(windows7d.map((w) => w.estimatedFull), [null, null]);
});

test("average usage compares each week with its own plan's quota", () => {
  const { summaryViews } = poolOf(...PLUS_WEEKS, { plan: "prolite", calls: 20, percent: 20 });
  assert.equal(summaryViews.avgActual.peakPercent, 63, "90%, 80% and 20%");
});
