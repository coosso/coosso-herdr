import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import {
  effortLabel,
  extractEffortFromModel,
  normalizeEffort,
  resolveEventEffort,
  stripEffortFromModel,
} from "../shared/effort.js";
import {
  FIVE_HOUR_MS,
  MIN_7D_ANALYSIS_PCT,
  PLAN_SUMMARY_TABS,
  SEVEN_DAY_MS,
  baselineStatsFrom,
  classifyEventPool,
  derivePlanUsage,
  resolvePlanViewState,
} from "../stats/plan-usage.js";
import {
  createEventWriter,
  createQuotaWriter,
  ensureLocalMachine,
  openLedger,
} from "../ledger/schema.mjs";
import { recordLiveLimitStates } from "../ledger/quota-store.mjs";
import { derivePlanUsageFromLedger } from "../ledger/plan-query.mjs";
import { buildLocalMonthShard, mergeShardNdjson } from "../ledger/sync.mjs";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "herdr-plan-usage-"));
}

test("effort normalization preserves native English model effort levels", () => {
  assert.equal(normalizeEffort("xhigh"), "xhigh");
  assert.equal(normalizeEffort("extra_high"), "xhigh");
  assert.equal(normalizeEffort("MAX"), "max");
  assert.equal(normalizeEffort("none"), "off");
  assert.equal(effortLabel("xhigh"), "XHigh");
  assert.equal(effortLabel("high"), "High");
  assert.equal(effortLabel("medium"), "Medium");
  assert.equal(effortLabel("max"), "Max");
  assert.equal(effortLabel("off"), "Off");

  assert.equal(extractEffortFromModel("gemini-3.1-pro-high"), "high");
  assert.equal(extractEffortFromModel("claude-opus-4-6-thinking"), "thinking");
  assert.equal(extractEffortFromModel("gpt-5.4", "GPT-5.4 (xhigh)"), "xhigh");
  assert.equal(stripEffortFromModel("gemini-3.1-pro-high"), "gemini-3.1-pro");
  assert.equal(stripEffortFromModel("claude-opus-4-6-thinking"), "claude-opus-4-6");
  assert.equal(resolveEventEffort("", "gemini-3.1-pro-low"), "low");
  assert.equal(resolveEventEffort("xhigh", "gpt-5.4"), "xhigh");
});

test("7d qualification (>= MIN_7D_ANALYSIS_PCT) filters low-usage cycles and enforces exact 100% exhausted equality", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const w1End = now - 14 * 86400 * 1000; // 100% exhausted (qualified)
  const w2End = now - 7 * 86400 * 1000;  // 88% (qualified)
  const w3End = now + 2 * 86400 * 1000;  // 22% (below the threshold, excluded once qualified cycles exist)

  const events = [];
  const pushBatch = (startMs, count, { model = "gpt-5.4", effort = "high", input = 5_000, cacheRead = 95_000, output = 2_000, cost = 0.08 } = {}) => {
    for (let i = 0; i < count; i += 1) {
      events.push({
        tsMs: startMs + i * 3600 * 1000,
        harness: "codex",
        provider: "openai",
        model,
        effort,
        accountId: "codex:alice@example.com",
        sessionId: `s-${startMs}`,
        input,
        output,
        cacheRead,
        cacheWrite: 0,
        reasoning: Math.round(output * 0.4),
        cost,
      });
    }
  };

  // Cycle 1 (100% exhausted): 50 requests @ 102k tokens = 5.1M tokens
  pushBatch(w1End - SEVEN_DAY_MS + 3600_000, 50);
  // Cycle 2 (88% used): 44 requests @ 102k tokens = 4.488M tokens
  pushBatch(w2End - SEVEN_DAY_MS + 3600_000, 44);
  // Cycle 3 (22% used, active): 16 requests
  pushBatch(w3End - SEVEN_DAY_MS + 3600_000, 16);

  const snapshots = [
    { accountId: "codex:alice@example.com", harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: w1End, observedAtMs: w1End - 60_000, usedPercent: 100, latestPercent: 100, exhausted: true, plan: "plus" },
    { accountId: "codex:alice@example.com", harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: w2End, observedAtMs: w2End - 60_000, usedPercent: 88, latestPercent: 88, exhausted: false, plan: "plus" },
    { accountId: "codex:alice@example.com", harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: w3End, observedAtMs: now - 60_000, usedPercent: 22, latestPercent: 22, exhausted: false, plan: "plus" },
    // Triggered 5h snapshot inside cycle 2
    { accountId: "codex:alice@example.com", harness: "codex", poolId: "codex", windowKind: "5h", resetsAtMs: w2End - SEVEN_DAY_MS + 3600_000 + FIVE_HOUR_MS, observedAtMs: w2End - SEVEN_DAY_MS + 4 * 3600_000, usedPercent: 100, latestPercent: 100, exhausted: true, plan: "plus" },
  ];

  const result = derivePlanUsage({ events, snapshots, nowMs: now });
  const codex = result.accounts.find((a) => a.id === "codex:alice@example.com");
  assert.ok(codex, "expected codex account");
  const pool = codex.pools.codex;
  assert.equal(MIN_7D_ANALYSIS_PCT, 30);
  assert.equal(pool.hasQualified7d, true);
  assert.equal(pool.qualified7dCount, 2);
  assert.equal(pool.windows7d.length, 3, "every cycle is shown, qualified or not");
  const [cyc22, cyc88, cyc100] = pool.windows7d;
  assert.equal(cyc22.qualified, false);
  assert.equal(cyc22.peakPercent, 22);
  assert.equal(cyc22.isCurrent, true);
  assert.ok(cyc22.estimatedFull.tokens >= cyc22.actual.tokens, "a sub-threshold cycle is estimated from the calibrated budget");

  assert.equal(cyc88.peakPercent, 88);
  assert.ok(cyc88.estimatedFull.tokens > cyc88.actual.tokens, "88% cycle should extrapolate > actual");
  assert.equal(cyc100.exhausted, true);
  assert.equal(cyc100.estimatedFull.exact, true);
  assert.equal(cyc100.estimatedFull.tokens, cyc100.actual.tokens, "100% exhausted estimate must strictly equal actual");
  assert.ok(cyc88.fiveHourStats.windows.length > 0, "should carry 5h windows inside 7d for adaptive column chart");
});

test("accounts with only sub-threshold 7d cycles do NOT extrapolate 7d full capacity", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const wEnd = now + 5 * 86400 * 1000;
  const events = Array.from({ length: 20 }, (_, i) => ({
    tsMs: now - (20 - i) * 600_000,
    harness: "antigravity",
    provider: "google",
    model: "gemini-3.1-pro-high",
    effort: "high",
    accountId: "agy:bob@gmail.com",
    sessionId: "conv-1",
    input: 2_000,
    output: 1_500,
    cacheRead: 80_000,
    cacheWrite: 0,
    cost: 0.05,
  }));
  const snapshots = [
    { accountId: "agy:bob@gmail.com", harness: "antigravity", poolId: "gemini", windowKind: "7d", resetsAtMs: wEnd, observedAtMs: now - 30_000, usedPercent: 17, latestPercent: 17, exhausted: false },
  ];

  const result = derivePlanUsage({ events, snapshots, nowMs: now });
  const agy = result.accounts.find((a) => a.id === "agy:bob@gmail.com");
  assert.ok(agy);
  const pool = agy.pools.gemini;
  assert.equal(pool.hasQualified7d, false);
  assert.equal(pool.qualified7dCount, 0);
  assert.equal(pool.calibration["7d"].calibrated, false);
  assert.equal(pool.windows7d.length, 1, "still displays actual read-only window");
  assert.equal(pool.windows7d[0].estimatedFull, null, "must not extrapolate from 17%");
  assert.equal(pool.windows7d[0].primaryBenchmark.est7dTokens, null, "primary benchmark must not extrapolate from 17%");
});

test("dual estimation computes true avgInputPerReq including cache and excludes AGY 3p & third-party models", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const wEnd = now - 3600_000;
  const start = wEnd - SEVEN_DAY_MS + 3600_000;

  const events = [];
  // Primary model: Claude Opus High (30 requests, tiny uncached input=20, huge cacheRead=90_000, cacheWrite=9_980 -> total input=100_000/req, cacheHitRate=90%)
  for (let i = 0; i < 30; i += 1) {
    events.push({
      tsMs: start + i * 7200_000,
      harness: "claude",
      provider: "anthropic",
      model: "claude-opus-4-6",
      effort: "high",
      accountId: "claude:alice@proton.me",
      sessionId: "s-opus",
      input: 20,
      cacheRead: 90_000,
      cacheWrite: 9_980,
      output: 2_000,
      cost: 0.25,
    });
  }
  // Secondary model: Claude Sonnet Medium (20 requests, cheaper per token -> higher valueRatio)
  for (let i = 0; i < 20; i += 1) {
    events.push({
      tsMs: start + 1000 + i * 7200_000,
      harness: "claude",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      effort: "medium",
      accountId: "claude:alice@proton.me",
      sessionId: "s-sonnet",
      input: 100,
      cacheRead: 99_900,
      cacheWrite: 0,
      output: 1_000,
      cost: 0.04,
    });
  }
  // Third-party API key traffic inside Claude harness -> must be excluded!
  events.push({
    tsMs: start + 5000,
    harness: "claude",
    provider: "deepseek",
    model: "deepseek-reasoner",
    effort: "high",
    accountId: "claude:alice@proton.me",
    sessionId: "s-3p",
    input: 500_000,
    output: 50_000,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 1.0,
  });

  const liveLimits = {
    agy: {
      report: {
        status: "ok",
        observedAt: Math.floor(now / 1000),
        accounts: [
          {
            id: "email:a@gmail.com",
            email: "a@gmail.com",
            status: "ok",
            observedAt: Math.floor(now / 1000),
            windows: [
              { id: "gemini-5h", percent: 20, resetsAt: Math.floor((now + FIVE_HOUR_MS) / 1000), durationSec: 18000 },
              { id: "gemini-weekly", percent: 15, resetsAt: Math.floor((now + SEVEN_DAY_MS) / 1000), durationSec: 604800 },
              { id: "3p-5h", percent: 90, resetsAt: Math.floor((now + FIVE_HOUR_MS) / 1000), durationSec: 18000 },
              { id: "3p-weekly", percent: 95, resetsAt: Math.floor((now + SEVEN_DAY_MS) / 1000), durationSec: 604800 },
            ],
          },
          {
            id: "email:b@gmail.com",
            email: "b@gmail.com",
            status: "ok",
            observedAt: Math.floor(now / 1000),
            windows: [
              { id: "gemini-weekly", percent: 85, resetsAt: Math.floor((now + SEVEN_DAY_MS) / 1000), durationSec: 604800 },
            ],
          },
        ],
      },
    },
  };

  const snapshots = [
    { accountId: "claude:alice@proton.me", harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: wEnd, observedAtMs: wEnd - 10_000, usedPercent: 100, latestPercent: 100, exhausted: true, plan: "pro" },
  ];

  const result = derivePlanUsage({ events, snapshots, liveLimits, nowMs: now });
  const claude = result.accounts.find((a) => a.id === "claude:alice@proton.me");
  assert.ok(claude);
  const w7 = claude.pools.default.windows7d[0];
  assert.ok(!w7.models.some((m) => m.model.includes("deepseek")), "3P DeepSeek traffic must be excluded");

  // Verify Concept #2 primaryBenchmark averages include cache tokens!
  const pb = w7.primaryBenchmark;
  assert.equal(pb.model, "claude-opus-4-6");
  assert.equal(pb.effort, "high");
  assert.equal(pb.avgInputPerReq, 100_000, "avgInputPerReq must include input + cacheRead + cacheWrite");
  assert.equal(pb.avgOutputPerReq, 2_000);
  assert.ok(Math.abs(pb.cacheHitRate - 0.9) < 0.001, "cacheHitRate should be 90%");
  assert.ok(pb.est7dTokens > 0);
  // Opus is costlier than Sonnet mix, so pure-Opus est7d should be smaller than mixed actual 7d
  assert.ok(pb.est7dTokens < w7.actual.tokens, "pure expensive primary benchmark should yield fewer tokens than mixed Opus+Sonnet");

  const sonnetRow = w7.models.find((m) => m.model === "claude-sonnet-4-6");
  const opusRow = w7.models.find((m) => m.model === "claude-opus-4-6");
  assert.ok(sonnetRow.valueRatio > opusRow.valueRatio, "Sonnet medium should have higher valueRatio than Opus high");

  // Verify multi-account AGY separation and complete removal of 3p pool
  const agyA = result.accounts.find((a) => a.id === "agy:a@gmail.com");
  const agyB = result.accounts.find((a) => a.id === "agy:b@gmail.com");
  assert.ok(agyA && agyB, "both AGY accounts should be unpacked separately");
  assert.equal(agyA.pools["3p"], undefined, "AGY 3p pool must not exist");
  assert.deepEqual(Object.keys(agyA.pools), ["gemini"]);
});

test("SQLite schema v2, manual exhausted toggle, and WebDAV v2 shard round-trip preserve effort & accountId", () => {
  const dir = makeTempDir();
  try {
    const dbPath = path.join(dir, "ledger.db");
    const db = openLedger(dbPath);
    ensureLocalMachine(db, { machineId: "mac-1", displayName: "MacBook" });

    const now = Date.UTC(2026, 3, 20, 10, 0, 0);
    const evWriter = createEventWriter(db);
    evWriter.upsert({
      machineId: "mac-1",
      eventId: "agy:conv-1:0",
      tsMs: now - 3600_000,
      harness: "antigravity",
      provider: "google",
      model: "gemini-3.1-pro-high",
      effort: "high",
      accountId: "agy:user2@gmail.com",
      sessionId: "conv-1",
      inputTokens: 10_000,
      outputTokens: 2_000,
      cacheReadTokens: 90_000,
      cacheWriteTokens: 0,
      reasoningTokens: 800,
      costUsd: 0.12,
    });
    // Upserting same eventId with bare accountId must NOT clobber email-qualified accountId
    evWriter.upsert({
      machineId: "mac-1",
      eventId: "agy:conv-1:0",
      tsMs: now - 3600_000,
      harness: "antigravity",
      provider: "google",
      model: "gemini-3.1-pro-high",
      effort: "",
      accountId: "agy",
      sessionId: "conv-1",
      inputTokens: 10_000,
      outputTokens: 2_000,
      cacheReadTokens: 90_000,
      cacheWriteTokens: 0,
      reasoningTokens: 800,
      costUsd: 0.12,
    });

    const row = db.prepare("SELECT effort, account_id FROM usage_events WHERE event_id = 'agy:conv-1:0'").get();
    assert.equal(row.effort, "high");
    assert.equal(row.account_id, "agy:user2@gmail.com");

    // Multi-account live report recording drops 3p buckets and writes per-account rows
    const recorded = recordLiveLimitStates(db, {
      agy: {
        report: {
          status: "ok",
          observedAt: Math.floor(now / 1000),
          accounts: [
            {
              id: "email:user1@gmail.com",
              email: "user1@gmail.com",
              status: "ok",
              observedAt: Math.floor(now / 1000),
              windows: [
                { id: "gemini-weekly", percent: 17, resetsAt: Math.floor((now + SEVEN_DAY_MS) / 1000), durationSec: 604800 },
                { id: "3p-weekly", percent: 99, resetsAt: Math.floor((now + SEVEN_DAY_MS) / 1000), durationSec: 604800 },
              ],
            },
          ],
        },
      },
    }, "mac-1");
    assert.equal(recorded, 1, "only gemini-weekly should be stored; 3p-weekly must be dropped");

    // Manual exhausted mark & unmark round-trip on an unmeasured cycle
    const planBefore = derivePlanUsageFromLedger(db, { nowMs: now });
    const acc2Before = planBefore.accounts.find((a) => a.id === "agy:user2@gmail.com");
    assert.ok(acc2Before);
    const wUnmeasured = acc2Before.pools.gemini.windows7d[0];
    assert.equal(wUnmeasured.exhausted, false);

    const qWriter = createQuotaWriter(db);
    qWriter.setManualExhausted({
      accountId: "agy:user2@gmail.com",
      harness: "antigravity",
      poolId: "gemini",
      windowKind: "7d",
      resetsAtMs: wUnmeasured.endMs,
      exhausted: true,
    });
    const planMarked = derivePlanUsageFromLedger(db, { nowMs: now });
    const acc2Marked = planMarked.accounts.find((a) => a.id === "agy:user2@gmail.com");
    assert.equal(acc2Marked.pools.gemini.hasQualified7d, true);
    assert.equal(acc2Marked.pools.gemini.windows7d[0].manualExhausted, true);
    assert.equal(acc2Marked.pools.gemini.windows7d[0].estimatedFull.exact, true);

    qWriter.setManualExhausted({
      accountId: "agy:user2@gmail.com",
      harness: "antigravity",
      poolId: "gemini",
      windowKind: "7d",
      resetsAtMs: wUnmeasured.endMs,
      exhausted: false,
    });
    const planUnmarked = derivePlanUsageFromLedger(db, { nowMs: now });
    const acc2Unmarked = planUnmarked.accounts.find((a) => a.id === "agy:user2@gmail.com");
    assert.equal(acc2Unmarked.pools.gemini.hasQualified7d, false);

    // WebDAV v2 shard round-trip preserves `ef` and `acc`
    const shard = buildLocalMonthShard(db, "mac-1", "2026-04");
    const shardNdjson = gunzipSync(shard.gzipped).toString("utf8");
    assert.match(shardNdjson, /"ef":"high"/);
    assert.match(shardNdjson, /"acc":"agy:user2@gmail\.com"/);

    const db2 = openLedger(path.join(dir, "ledger-peer.db"));
    ensureLocalMachine(db2, { machineId: "mac-2", displayName: "Linux" });
    mergeShardNdjson(db2, "mac-1", shardNdjson);
    const mergedRow = db2.prepare("SELECT effort, account_id FROM usage_events WHERE event_id = 'sync:mac-1:agy:conv-1:0'").get();
    assert.equal(mergedRow.effort, "high");
    assert.equal(mergedRow.account_id, "agy:user2@gmail.com");
    db.close();
    db2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function claudeEvents(accountId, startMs, specs) {
  const out = [];
  let t = startMs;
  for (const { model, effort, count, output, cost } of specs) {
    for (let i = 0; i < count; i += 1) {
      t += 600_000;
      out.push({
        tsMs: t, harness: "claude", provider: "anthropic", model, effort, accountId,
        sessionId: "s", input: 100, output, cacheRead: 50_000, cacheWrite: 0, cost,
      });
    }
  }
  return out;
}

test("baseline rate is quota units per request relative to the provider's 1.0x combo", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const wEnd = now - 3600_000;
  const acc = "claude:alice@proton.me";
  const events = claudeEvents(acc, wEnd - SEVEN_DAY_MS, [
    { model: "claude-opus-5-5", effort: "medium", count: 20, output: 1_000, cost: 0.10 },
    { model: "claude-opus-5-5", effort: "max", count: 20, output: 3_000, cost: 0.25 },
    { model: "claude-sonnet-5-5", effort: "low", count: 20, output: 1_000, cost: 0.04 },
  ]);
  const snapshots = [
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: wEnd, observedAtMs: wEnd - 10_000, usedPercent: 100, latestPercent: 100, exhausted: true },
  ];
  const pool = derivePlanUsage({ events, snapshots, nowMs: now }).accounts.find((a) => a.id === acc).pools.default;
  assert.deepEqual(pool.baseline, { model: "claude-opus-5-5", effort: "medium", source: "account", requests: 20 });

  const w7 = pool.windows7d[0];
  const rate = (model, effort) => w7.models.find((m) => m.model === model && m.effort === effort).baselineRate;
  assert.ok(Math.abs(rate("claude-opus-5-5", "medium") - 1) < 1e-9);
  assert.ok(Math.abs(rate("claude-opus-5-5", "max") - 2.5) < 1e-9);
  assert.ok(Math.abs(rate("claude-sonnet-5-5", "low") - 0.4) < 1e-9);
  // Mix: (2 + 5 + 0.8) / 60 requests = 0.13 per request vs 0.10 baseline.
  assert.ok(Math.abs(w7.mixRate - 1.3) < 1e-9);

  // Exhausted cycle: the budget is the cycle's units (7.8), so the baseline gets 78 requests.
  assert.equal(w7.baseline.est7dRequests, 78);
  const perReqTokens = 100 + 1_000 + 50_000;
  assert.equal(w7.baseline.est7dTokens, 78 * perReqTokens);
});

test("an account without its own baseline combo borrows the provider-wide one", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const start = now - 2 * 86400_000;
  const events = [
    ...claudeEvents("claude:a@x.io", start, [{ model: "claude-opus-5-5", effort: "medium", count: 20, output: 1_000, cost: 0.10 }]),
    ...claudeEvents("claude:b@x.io", start, [{ model: "claude-opus-5-5", effort: "high", count: 20, output: 1_000, cost: 0.13 }]),
  ];
  const result = derivePlanUsage({ events, snapshots: [], nowMs: now });
  const b = result.accounts.find((a) => a.id === "claude:b@x.io").pools.default;
  assert.equal(b.baseline.source, "provider");
  assert.ok(Math.abs(b.windows7d[0].models[0].baselineRate - 1.3) < 1e-9);
  assert.equal(baselineStatsFrom([], "claude"), null);
});

test("5h windows calibrate even when no 7d cycle has qualified", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const acc = "agy:bob@gmail.com";
  const w5Start = now - 4 * 3600_000;
  const events = Array.from({ length: 20 }, (_, i) => ({
    tsMs: w5Start + i * 600_000, harness: "antigravity", provider: "google", model: "gemini-4-neon",
    effort: "xhigh", accountId: acc, sessionId: "c", input: 2_000, output: 1_000, cacheRead: 40_000, cacheWrite: 0, cost: 0.05,
  }));
  const snapshots = [
    { accountId: acc, harness: "antigravity", poolId: "gemini", windowKind: "5h", resetsAtMs: w5Start + FIVE_HOUR_MS, observedAtMs: now - 1000, usedPercent: 69, latestPercent: 69 },
    { accountId: acc, harness: "antigravity", poolId: "gemini", windowKind: "7d", resetsAtMs: now + 5 * 86400_000, observedAtMs: now - 1000, usedPercent: 12, latestPercent: 12 },
  ];
  const pool = derivePlanUsage({ events, snapshots, nowMs: now }).accounts.find((a) => a.id === acc).pools.gemini;
  assert.equal(pool.calibration["7d"].calibrated, false);
  assert.equal(pool.calibration["5h"].calibrated, true);
  assert.ok(pool.windows7d[0].baseline.est5hTokens > 0);
});

function quotaRows(db, accountId) {
  return db.prepare(`SELECT used_percent, latest_percent, started_at_ms, ended_at_ms, resets_at_ms, observed_at_ms
    FROM quota_snapshots WHERE account_id = ? ORDER BY observed_at_ms`).all(accountId);
}

function withLedger(fn) {
  const dir = makeTempDir();
  const db = openLedger(path.join(dir, "ledger.db"));
  try {
    return fn(db);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const H = 3600_000;
const reading = (observedAtMs, usedPercent, resetsAtMs) => ({
  accountId: "claude:a@x.io", harness: "claude", poolId: "default", windowKind: "7d",
  windowId: "weekly_all", resetsAtMs, observedAtMs, usedPercent,
});

test("a drop in used percent closes the cycle at its peak and opens a new one", () => {
  withLedger((db) => {
    const w = createQuotaWriter(db);
    const t0 = Date.UTC(2026, 3, 10);
    const resets = t0 + 5 * 86400_000;
    w.record(reading(t0, 60, resets));
    w.record(reading(t0 + H, 90, resets));
    const res = w.record(reading(t0 + 2 * H, 10, resets));
    assert.equal(res.reset, true);
    w.record(reading(t0 + 3 * H, 15, resets));

    const rows = quotaRows(db, "claude:a@x.io");
    assert.equal(rows.length, 2);
    assert.equal(rows[0].used_percent, 90);
    assert.equal(rows[0].ended_at_ms, t0 + H, "the old cycle ends at its last reading before the reset");
    assert.equal(rows[1].started_at_ms, t0 + H);
    assert.equal(rows[1].ended_at_ms, 0);
    assert.equal(rows[1].used_percent, 15);
    assert.equal(rows[1].latest_percent, 15);
  });
});

test("small dips, late readings and normal rollovers do not split cycles", () => {
  withLedger((db) => {
    const w = createQuotaWriter(db);
    const t0 = Date.UTC(2026, 3, 10);
    const resets = t0 + 5 * 86400_000;
    w.record(reading(t0, 50, resets));
    w.record(reading(t0 + H, 47, resets)); // under RESET_DROP_PCT
    w.record(reading(t0 - H, 10, resets)); // older than what is stored
    let rows = quotaRows(db, "claude:a@x.io");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].used_percent, 50);

    // The window passed its reset time and the next one began: a plain new cycle.
    w.record(reading(resets + H, 3, resets + 7 * 86400_000));
    rows = quotaRows(db, "claude:a@x.io");
    assert.equal(rows.length, 2);
    assert.equal(rows[0].ended_at_ms, 0);
    assert.equal(rows[1].started_at_ms, 0);
  });
});

test("a later reset time before the open cycle's own reset is an early reset", () => {
  withLedger((db) => {
    const w = createQuotaWriter(db);
    const t0 = Date.UTC(2026, 3, 10);
    w.record(reading(t0, 70, t0 + 3 * 86400_000));
    // The new window reports a reset 7 days after t0 + 30min: that is when it started.
    w.record(reading(t0 + H, 1, t0 + H / 2 + 7 * 86400_000));
    const rows = quotaRows(db, "claude:a@x.io");
    assert.equal(rows.length, 2);
    assert.equal(rows[0].ended_at_ms, t0 + H / 2);
    assert.equal(rows[1].started_at_ms, t0 + H / 2);
  });
});

test("overlapping windows from old early resets: the earlier one ends where the next starts", () => {
  // Codex: a window due Dec 8 22:20 was reset early; the next one (due Dec 10 00:58) began Dec 3 00:58.
  const acc = "codex:a@x.io";
  const day = 86400_000;
  const r1 = Date.UTC(2026, 11, 8, 14, 20);
  const r2 = Date.UTC(2026, 11, 9, 16, 58);
  const now = r2 - day;
  const ev = (tsMs) => ({ tsMs, harness: "codex", provider: "openai", model: "gpt-6.2-sol", effort: "low",
    accountId: acc, sessionId: "s", input: 100, output: 500, cacheRead: 5_000, cost: 0.02 });
  const events = [ev(r1 - 6 * day), ev(r2 - 6 * day + 3600_000), ev(r2 - 2 * day)];
  const snapshots = [
    { accountId: acc, harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: r1, observedAtMs: r1 - 6 * day, usedPercent: 40 },
    { accountId: acc, harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: r2, observedAtMs: now, usedPercent: 90 },
  ];
  const pool = derivePlanUsage({ events, snapshots, nowMs: now }).accounts.find((a) => a.id === acc).pools.codex;
  const ws = [...pool.windows7d].sort((a, b) => a.startMs - b.startMs);
  assert.equal(ws.length, 2);
  assert.equal(ws[0].endMs, r2 - SEVEN_DAY_MS, "the early-reset window ends where the next began");
  assert.equal(ws[1].startMs, r2 - SEVEN_DAY_MS, "the next window keeps its exact start");
  assert.equal(ws[0].actual.requests, 1);
  assert.equal(ws[1].actual.requests, 2);
});

test("split cycles become separate 7d windows with their own events and peaks", () => {
  withLedger((db) => {
    const w = createQuotaWriter(db);
    const ev = createEventWriter(db);
    const local = ensureLocalMachine(db);
    const t0 = Date.UTC(2026, 3, 10);
    const resets = t0 + 5 * 86400_000;
    const now = t0 + 4 * H;
    for (let i = 0; i < 6; i += 1) {
      ev.upsert({
        eventId: `e${i}`, machineId: local.machineId, tsMs: t0 - 2 * H + i * H + H / 2, harness: "claude",
        provider: "anthropic", model: "claude-opus-5-5", effort: "medium", accountId: "claude:a@x.io",
        sessionId: "s", inputTokens: 100, outputTokens: 1_000, cacheReadTokens: 10_000, costUsd: 0.1, source: "native",
      });
    }
    w.record(reading(t0, 80, resets));
    w.record(reading(t0 + H, 90, resets));
    w.record(reading(t0 + 2 * H, 10, resets));

    const result = derivePlanUsageFromLedger(db, { persistLive: false, nowMs: now });
    const pool = result.accounts.find((a) => a.id === "claude:a@x.io").pools.default;
    assert.equal(pool.total7dCount, 2, "the reset made two cycles");
    assert.equal(pool.qualified7dCount, 1, "only the 90% cycle qualifies");
    assert.equal(pool.windows7d.length, 2);
    const [cur, old] = pool.windows7d;
    assert.equal(cur.peakPercent, 10);
    assert.equal(cur.startMs, t0 + H);
    assert.equal(cur.isCurrent, true);
    assert.equal(cur.actual.requests, 3);
    assert.equal(old.peakPercent, 90);
    assert.equal(old.startMs, resets - SEVEN_DAY_MS);
    assert.equal(old.endMs, t0 + H);
    assert.equal(old.isCurrent, false);
    // Events at t0-1.5h, -0.5h and +0.5h fall before the reset; +1.5h onward after it.
    assert.equal(old.actual.requests, 3);
  });
});

test("w7.benchmarks lists primary first, includes account-wide combos in fresh cycles, and tags 1x baseline", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const oldEnd = now - 2 * 86400_000;
  const curEnd = now + 5 * 86400_000;
  const acc = "claude:bench@proton.me";
  const events = [
    // Previous 100% exhausted week used Opus Medium (baseline), Opus Max, and Sonnet High
    ...claudeEvents(acc, oldEnd - SEVEN_DAY_MS + 3600_000, [
      { model: "claude-opus-5-5", effort: "medium", count: 25, output: 1_000, cost: 0.10 },
      { model: "claude-opus-5-5", effort: "max", count: 20, output: 3_000, cost: 0.25 },
      { model: "claude-sonnet-5-5", effort: "high", count: 20, output: 1_000, cost: 0.04 },
    ]),
    // Fresh active week so far only used Opus High
    ...claudeEvents(acc, oldEnd + 3600_000, [
      { model: "claude-opus-5-5", effort: "high", count: 16, output: 1_500, cost: 0.15 },
    ]),
  ];
  const snapshots = [
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: oldEnd, observedAtMs: oldEnd - 60_000, usedPercent: 100, latestPercent: 100, exhausted: true },
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: curEnd, observedAtMs: now - 60_000, usedPercent: 20, latestPercent: 20, exhausted: false },
  ];

  const pool = derivePlanUsage({ events, snapshots, nowMs: now }).accounts.find((a) => a.id === acc).pools.default;
  const [cur, old] = pool.windows7d;

  // Fresh active cycle: Opus High is primary ("Top"), while Opus Medium (1x baseline), Opus Max, Sonnet High are available from account history
  assert.ok(Array.isArray(cur.benchmarks) && cur.benchmarks.length >= 4);
  assert.equal(cur.benchmarks[0].key, "claude-opus-5-5::high");
  assert.equal(cur.benchmarks[0].isPrimary, true);
  assert.equal(cur.benchmarks[0].cycleRequests, 16);
  const baseInCur = cur.benchmarks.find((b) => b.key === "claude-opus-5-5::medium");
  assert.ok(baseInCur, "baseline combo should appear as selectable benchmark even when unused in fresh cycle");
  assert.equal(baseInCur.isBaseline, true);
  assert.equal(baseInCur.baselineRate, 1);
  assert.equal(baseInCur.cycleRequests, 0);
  assert.ok(baseInCur.est7dTokens > 0);
  assert.ok(cur.benchmarks.some((b) => b.key === "claude-sonnet-5-5::high"), "historical Sonnet High should be selectable");

  // Previous week: Opus Medium is BOTH primary and 1x baseline
  assert.equal(old.benchmarks[0].key, "claude-opus-5-5::medium");
  assert.equal(old.benchmarks[0].isPrimary, true);
  assert.equal(old.benchmarks[0].isBaseline, true);
  assert.equal(old.benchmarks[0].baselineRate, 1);
  assert.equal(new Set(old.benchmarks.map((b) => b.key)).size, old.benchmarks.length, "benchmarks must be deduplicated");

  // Account-level invariant peakFullCycle picks the historical 100% exhausted week, not the 20% current week
  assert.ok(pool.peakFullCycle);
  assert.equal(pool.peakFullCycle.kind, "exhausted");
  assert.equal(pool.peakFullCycle.exhausted, true);
  assert.equal(pool.peakFullCycle.endMs, oldEnd);
  assert.equal(pool.peakFullCycle.actual.requests, 65);

  // Account-level modelMatrix includes all models & all canonical Claude effort levels (Low, Medium, High, Max)
  assert.deepEqual(pool.modelMatrix.effortColumns, ["low", "medium", "high", "max"]);
  assert.equal(pool.modelMatrix.models.length, 2);
  const opusRow = pool.modelMatrix.models.find((m) => m.model === "claude-opus-5-5");
  const sonnetRow = pool.modelMatrix.models.find((m) => m.model === "claude-sonnet-5-5");
  assert.ok(opusRow && sonnetRow);
  const opusLow = opusRow.cells.find((c) => c.effort === "low");
  const opusMed = opusRow.cells.find((c) => c.effort === "medium");
  const opusMax = opusRow.cells.find((c) => c.effort === "max");
  const sonnetHigh = sonnetRow.cells.find((c) => c.effort === "high");
  assert.equal(opusLow.hasData, false);
  assert.equal(opusMed.hasData, true);
  assert.equal(opusMed.isBaseline, true);
  assert.equal(opusMed.baselineRate, 1);
  assert.ok(opusMed.est7dTokens > 0);
  assert.equal(opusMax.hasData, true);
  assert.ok(opusMax.baselineRate > 2);
  assert.equal(sonnetHigh.hasData, true);
  assert.ok(sonnetHigh.baselineRate < 0.5);

  // Account-level summaryViews expose peakFull, avgFull, and avgActual with full Sankey model→effort arrays
  assert.ok(pool.summaryViews);
  const { peakFull, avgFull, avgActual } = pool.summaryViews;
  assert.ok(peakFull && avgFull && avgActual);
  assert.equal(peakFull.mode, "peak_full");
  assert.equal(peakFull.endMs, oldEnd);
  assert.equal(peakFull.actual.tokens, old.actual.tokens);
  assert.equal(peakFull.models.length, 3);
  assert.equal(avgFull.mode, "avg_full");
  assert.equal(avgFull.sampleCount, 2);
  assert.ok(avgFull.actual.tokens > avgActual.actual.tokens);
  assert.ok(avgFull.models.length >= 3);
  assert.equal(typeof avgFull.fiveHourStats.avgTokens, "number");
  assert.equal(avgActual.mode, "avg_actual");
  assert.equal(avgActual.sampleCount, 2);
  assert.equal(avgActual.actual.tokens, Math.round((cur.actual.tokens + old.actual.tokens) / 2));
  assert.equal(typeof avgActual.fiveHourStats.avgTokens, "number");
  assert.ok(avgActual.models.some((m) => m.model === "claude-opus-5-5" && m.effort === "high"));
  assert.ok(avgActual.models.some((m) => m.model === "claude-sonnet-5-5" && m.effort === "high"));
});

test("classifyEventPool strictly keeps only each subscription's native models and rejects third-party/proxy traffic", () => {
  // Valid subscription models
  assert.equal(classifyEventPool({ harness: "claude", provider: "anthropic", model: "claude-opus-5-5", accountId: "claude:u@x.com" })?.poolId, "default");
  assert.equal(classifyEventPool({ harness: "claude", provider: "", model: "claude-sonnet-5-5" })?.poolId, "default");
  assert.equal(classifyEventPool({ harness: "claude", provider: "anthropic", model: "claude-fable-5-2" })?.poolId, "default");
  assert.equal(classifyEventPool({ harness: "codex", provider: "openai", model: "gpt-6.2-sol", accountId: "codex:u@x.com" })?.poolId, "codex");
  assert.equal(classifyEventPool({ harness: "codex", provider: "openai", model: "o3-mini" })?.poolId, "codex");
  assert.equal(classifyEventPool({ harness: "antigravity", provider: "google", model: "gemini-4-neon", accountId: "agy:u@x.com" })?.poolId, "gemini");

  // Third-party models run inside Claude Code (e.g. DeepSeek, GLM, Kimi, Qwen, Doubao, OpenRouter) MUST be rejected
  // even when the ingestor fell back to provider="anthropic" or wrapped a Claude model name under a third-party provider.
  assert.equal(classifyEventPool({ harness: "claude", provider: "deepseek", model: "deepseek-chat" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "deepseek", model: "deepseek-flash" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "anthropic", model: "deepseek-chat" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "anthropic", model: "doubao-1.5-pro" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "anthropic", model: "glm-4.7" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "anthropic", model: "<synthetic>" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "anthropic", model: "unknown" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "deepseek", model: "claude-sonnet-5-5" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "openrouter", model: "anthropic/claude-opus-5-5" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "anthropic", model: "openrouter/anthropic/claude-opus-5-5" }), null);
  assert.equal(classifyEventPool({ harness: "claude", provider: "bedrock", model: "claude-opus-5-5" }), null);

  // Third-party models run inside Codex MUST be rejected even with provider="openai" fallback
  assert.equal(classifyEventPool({ harness: "codex", provider: "deepseek", model: "deepseek-flash" }), null);
  assert.equal(classifyEventPool({ harness: "codex", provider: "openai", model: "deepseek-reasoner" }), null);
  assert.equal(classifyEventPool({ harness: "codex", provider: "openai", model: "qwen3-coder" }), null);
  assert.equal(classifyEventPool({ harness: "codex", provider: "ollama", model: "gpt-oss-120b" }), null);
  assert.equal(classifyEventPool({ harness: "codex", provider: "openrouter", model: "openai/gpt-6.2-sol" }), null);
  assert.equal(classifyEventPool({ harness: "codex", provider: "openai", model: "claude-opus-5-5" }), null);

  // Antigravity 3P models (Anthropic Claude, DeepSeek, OpenAI) MUST be rejected from AGY Gemini pool
  assert.equal(classifyEventPool({ harness: "antigravity", provider: "anthropic", model: "claude-sonnet-5-5-low" }), null);
  assert.equal(classifyEventPool({ harness: "antigravity", provider: "google", model: "claude-opus-5-5" }), null);
  assert.equal(classifyEventPool({ harness: "antigravity", provider: "google", model: "deepseek-chat" }), null);
  assert.equal(classifyEventPool({ harness: "antigravity", provider: "openrouter", model: "gemini-4-neon" }), null);
});

test("cycleStats covers every 7d cycle: all-time tokens, cycle count and the busiest cycle", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const day = 86400 * 1000;
  // Three bursts a week apart; the middle week is the heaviest.
  const burst = (startMs, n, input) => Array.from({ length: n }, (_, i) => ({
    tsMs: startMs + i * 600_000,
    harness: "antigravity",
    provider: "google",
    model: "gemini-3.1-pro-high",
    effort: "high",
    accountId: "agy:bob@gmail.com",
    sessionId: "conv-1",
    input,
    output: 1_000,
    cacheRead: 10_000,
    cacheWrite: 0,
    cost: 0,
  }));
  const events = [
    ...burst(now - 16 * day, 4, 2_000),
    ...burst(now - 9 * day, 10, 2_000),
    ...burst(now - 1 * day, 3, 2_000),
  ];
  const result = derivePlanUsage({ events, snapshots: [], nowMs: now, max7dWindows: 1 });
  const pool = result.accounts.find((a) => a.id === "agy:bob@gmail.com").pools.gemini;
  const st = pool.cycleStats;
  assert.equal(st.cycles, pool.total7dCount);
  assert.ok(st.cycles >= 3, `expected one cycle per burst, got ${st.cycles}`);
  assert.equal(st.tokens, 17 * 13_000);
  assert.equal(st.nonCacheTokens, 17 * 3_000);
  assert.equal(st.peakTokens, 10 * 13_000, "peak comes from all cycles, not the visible slice");
  assert.equal(st.peakNonCacheTokens, 10 * 3_000);
  assert.equal(pool.windows7d.length, 1);
  assert.ok(st.sinceMs <= now - 16 * day);
});

test("resolvePlanViewState orders Current / Avg / Peak without Avg full, defaults to Current, and follows week selection", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const day = 86400 * 1000;
  const events = [];
  for (let i = 0; i < 6; i += 1) {
    events.push({
      tsMs: now - 10 * day + i * 3600_000,
      harness: "claude",
      provider: "anthropic",
      model: "claude-opus-5-5",
      effort: "high",
      accountId: "claude:u@test.com",
      sessionId: "old-s",
      input: 10_000,
      output: 2_000,
      cacheRead: 80_000,
      cacheWrite: 1_000,
      cost: 1.5,
    });
  }
  for (let i = 0; i < 3; i += 1) {
    events.push({
      tsMs: now - 1 * day + i * 3600_000,
      harness: "claude",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      effort: "medium",
      accountId: "claude:u@test.com",
      sessionId: "cur-s",
      input: 5_000,
      output: 1_000,
      cacheRead: 40_000,
      cacheWrite: 500,
      cost: 0.5,
    });
  }
  const snapshots = [
    {
      accountId: "claude:u@test.com",
      harness: "claude",
      poolId: "default",
      windowKind: "7d",
      windowId: "weekly_all",
      durationSec: 7 * 86400,
      resetsAtMs: now - 5 * day,
      observedAtMs: now - 6 * day,
      usedPercent: 100,
      exhausted: true,
      source: "live",
    },
    {
      accountId: "claude:u@test.com",
      harness: "claude",
      poolId: "default",
      windowKind: "7d",
      windowId: "weekly_all",
      durationSec: 7 * 86400,
      resetsAtMs: now + 2 * day,
      observedAtMs: now - 1000,
      usedPercent: 40,
      exhausted: false,
      source: "live",
    },
  ];
  const derived = derivePlanUsage({ events, snapshots, nowMs: now });
  const pool = derived.accounts.find((a) => a.id === "claude:u@test.com").pools.default;
  assert.ok(pool.windows7d.length >= 2);
  assert.deepEqual([...PLAN_SUMMARY_TABS], ["current", "avg_actual", "peak_full"]);

  // Default state: Current tab selected, pointing at the current 7d cycle.
  const def = resolvePlanViewState(pool);
  assert.equal(def.effectiveTab, "current");
  assert.equal(def.defaultCurrentIdx, 0);
  assert.equal(def.currentIdx, 0);
  assert.equal(def.highlightedBarIdx, 0);
  assert.equal(def.isCustomCycle, false);
  assert.equal(def.views.current.endMs, pool.windows7d[0].endMs);
  assert.equal(def.activeView.endMs, pool.windows7d[0].endMs);
  assert.equal(def.activeView.mode, "current");

  // Selecting an earlier week in the top chart updates the Current card and active view to that week.
  const picked = resolvePlanViewState(pool, { summaryTab: "current", selected7dIndex: 1 });
  assert.equal(picked.effectiveTab, "current");
  assert.equal(picked.currentIdx, 1);
  assert.equal(picked.highlightedBarIdx, 1);
  assert.equal(picked.isCustomCycle, true);
  assert.equal(picked.views.current.endMs, pool.windows7d[1].endMs);
  assert.equal(picked.views.current.actual.tokens, pool.windows7d[1].actual.tokens);
  assert.equal(picked.activeView.endMs, pool.windows7d[1].endMs);

  // Switching to Avg usage or Peak full shows that view while Current keeps tracking the selected week.
  const avg = resolvePlanViewState(pool, { summaryTab: "avg_actual", selected7dIndex: 1 });
  assert.equal(avg.effectiveTab, "avg_actual");
  assert.equal(avg.activeView.mode, "avg_actual");
  assert.equal(avg.views.current.endMs, pool.windows7d[1].endMs);

  const peak = resolvePlanViewState(pool, { summaryTab: "peak_full" });
  assert.equal(peak.effectiveTab, "peak_full");
  assert.equal(peak.activeView.mode, "peak_full");
  assert.equal(peak.highlightedBarIdx, null);

  // Removed legacy avg_full tab falls back cleanly to current.
  const legacy = resolvePlanViewState(pool, { summaryTab: "avg_full" });
  assert.equal(legacy.effectiveTab, "current");
});

test("transient 0% blip during an exhausted week does not split the cycle or leave a phantom window", () => {
  withLedger((db) => {
    const w = createQuotaWriter(db);
    const ev = createEventWriter(db);
    const local = ensureLocalMachine(db);
    const acc = "agy:wjw6500@gmail.com";
    const rReal = Date.UTC(2026, 11, 12, 23, 28, 4); // Dec 13 07:28:04 +08
    const tExhausted = Date.UTC(2026, 11, 11, 6, 0, 0);
    const tBlip = Date.UTC(2026, 11, 11, 8, 30, 4); // Dec 11 16:30:04 +08
    const tResume = Date.UTC(2026, 11, 12, 22, 23, 58); // Dec 13 06:23:58 +08
    const tNextIdle1 = Date.UTC(2026, 11, 13, 14, 0, 14);
    const tNextIdle2 = Date.UTC(2026, 11, 13, 21, 52, 17);
    const tNextActive = Date.UTC(2026, 11, 14, 7, 55, 46);
    const rNextActive = Date.UTC(2026, 11, 21, 1, 47, 1);

    const pushEv = (id, tsMs) => ev.upsert({
      eventId: id, machineId: local.machineId, tsMs, harness: "antigravity",
      provider: "google", model: "gemini-4-neon", effort: "high", accountId: acc,
      sessionId: "s", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 5000, costUsd: 0.05, source: "native",
    });
    pushEv("e-main-1", Date.UTC(2026, 11, 10, 4, 0, 0));
    pushEv("e-probe-dec12", Date.UTC(2026, 11, 12, 0, 51, 0)); // Dec 12 08:51 +08 while exhausted
    pushEv("e-next-1", Date.UTC(2026, 11, 14, 1, 50, 0));

    const snap = (observedAtMs, usedPercent, resetsAtMs) => ({
      accountId: acc, harness: "antigravity", poolId: "gemini",
      windowKind: "7d", windowId: "gemini-weekly", durationSec: 7 * 86400,
      observedAtMs, usedPercent, resetsAtMs, source: "live",
    });

    // 1. Exhausted cycle reports 100%
    w.record(snap(tExhausted, 100, rReal));
    // 2. Transient 0% glitch reports reset = now + 7d
    w.record(snap(tBlip, 0, tBlip + SEVEN_DAY_MS - 1000));
    // 3. Real exhausted cycle resumes reporting 100% until just before reset
    w.record(snap(tResume, 100, rReal));
    // 4. After real reset, idle 0% rolling window slides forward across multiple polls
    w.record(snap(tNextIdle1, 0, rReal + SEVEN_DAY_MS));
    w.record(snap(tNextIdle2, 0, tNextIdle2 + SEVEN_DAY_MS - 2000));
    // 5. First real usage pins the new active cycle
    w.record(snap(tNextActive, 12, rNextActive));

    const rows = quotaRows(db, acc);
    assert.equal(rows.length, 2, "only the exhausted cycle and new active cycle should exist");
    assert.equal(rows[0].resets_at_ms, rReal);
    assert.equal(rows[0].ended_at_ms, 0, "reopened exhausted cycle keeps its natural reset end");
    assert.equal(rows[0].used_percent, 100);
    assert.equal(rows[1].resets_at_ms, rNextActive);
    assert.equal(rows[1].used_percent, 12);

    const derived = derivePlanUsageFromLedger(db, { persistLive: false, nowMs: tNextActive + 60_000 });
    const pool = derived.accounts.find((a) => a.id === acc).pools.gemini;
    assert.equal(pool.windows7d.length, 2, "no phantom Dec 11-13 cycle");
    assert.equal(pool.windows7d[0].isCurrent, true);
    assert.equal(pool.windows7d[0].actual.requests, 1);
    assert.equal(pool.windows7d[1].status, "exhausted");
    assert.equal(pool.windows7d[1].endMs, rReal);
    assert.equal(pool.windows7d[1].actual.requests, 2, "Dec 12 probe event stays in the Dec 6-13 exhausted cycle");
  });
});

test("coalesceSnapshots & openLedger migration heal pre-existing falsely closed cycles with sandwiched 0% phantoms", () => {
  const acc = "agy:wjw6500@gmail.com";
  const rReal = Date.UTC(2026, 11, 12, 23, 28, 4);
  const tBlip = Date.UTC(2026, 11, 11, 8, 30, 3);
  const tResume = Date.UTC(2026, 11, 12, 22, 23, 58);
  const rNext = Date.UTC(2026, 11, 21, 1, 47, 1);
  const now = Date.UTC(2026, 11, 14, 8, 0, 0);

  // Direct pure derivePlanUsage with raw corrupted snapshot history
  const events = [
    { tsMs: Date.UTC(2026, 11, 10, 4, 0, 0), harness: "antigravity", provider: "google", model: "gemini-4-neon", effort: "high", accountId: acc, sessionId: "s1", input: 1000, output: 200, cacheRead: 5000, cost: 0.05 },
    { tsMs: Date.UTC(2026, 11, 12, 0, 51, 0), harness: "antigravity", provider: "google", model: "gemini-4-hydrogen", effort: "low", accountId: acc, sessionId: "s2", input: 13743, output: 19, cacheRead: 0, cost: 0.01 },
    { tsMs: Date.UTC(2026, 11, 14, 1, 50, 0), harness: "antigravity", provider: "google", model: "gemini-4-neon", effort: "high", accountId: acc, sessionId: "s3", input: 1000, output: 200, cacheRead: 5000, cost: 0.05 },
  ];
  const snapshots = [
    { accountId: acc, harness: "antigravity", poolId: "gemini", windowKind: "7d", resetsAtMs: rReal, observedAtMs: tResume, startedAtMs: 0, endedAtMs: tBlip, usedPercent: 100, latestPercent: 100, exhausted: true, source: "live" },
    { accountId: acc, harness: "antigravity", poolId: "gemini", windowKind: "7d", resetsAtMs: tBlip + SEVEN_DAY_MS, observedAtMs: tBlip + 1000, startedAtMs: tBlip, endedAtMs: rReal, usedPercent: 0, latestPercent: 0, exhausted: false, source: "live" },
    { accountId: acc, harness: "antigravity", poolId: "gemini", windowKind: "7d", resetsAtMs: rNext, observedAtMs: now, startedAtMs: Date.UTC(2026, 11, 14, 1, 8, 12), endedAtMs: 0, usedPercent: 12, latestPercent: 11, exhausted: false, source: "live" },
  ];
  const pool = derivePlanUsage({ events, snapshots, nowMs: now }).accounts.find((a) => a.id === acc).pools.gemini;
  assert.equal(pool.windows7d.length, 2);
  assert.equal(pool.windows7d[1].endMs, rReal);
  assert.equal(pool.windows7d[1].status, "exhausted");
  assert.equal(pool.windows7d[1].actual.requests, 2);

  // Migration on openLedger repairs corrupted rows on disk
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-heal-"));
  const file = path.join(dir, "ledger.db");
  try {
    const db1 = openLedger(file);
    db1.prepare(`
      INSERT INTO quota_snapshots (
        snapshot_id, account_id, harness, pool_id, window_kind, window_id,
        duration_sec, resets_at_ms, observed_at_ms, used_percent, latest_percent,
        exhausted, plan, source, machine_id, started_at_ms, ended_at_ms
      ) VALUES (?, ?, 'antigravity', 'gemini', '7d', 'gemini-weekly', 604800, ?, ?, ?, ?, ?, '', 'live', '', ?, ?)
    `).run("real", acc, rReal, tResume, 100, 100, 1, 0, tBlip);
    db1.prepare(`
      INSERT INTO quota_snapshots (
        snapshot_id, account_id, harness, pool_id, window_kind, window_id,
        duration_sec, resets_at_ms, observed_at_ms, used_percent, latest_percent,
        exhausted, plan, source, machine_id, started_at_ms, ended_at_ms
      ) VALUES (?, ?, 'antigravity', 'gemini', '7d', 'gemini-weekly', 604800, ?, ?, ?, ?, ?, '', 'live', '', ?, ?)
    `).run("phantom", acc, tBlip + SEVEN_DAY_MS, tBlip + 1000, 0, 0, 0, tBlip, rReal);
    db1.close();

    const db2 = openLedger(file);
    const rows = quotaRows(db2, acc);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].resets_at_ms, rReal);
    assert.equal(rows[0].used_percent, 100);
    assert.equal(rows[0].ended_at_ms, 0);
    db2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("multi-machine coalesceSnapshots reconciles jittered resets, pre-reset polls, and unclosed legacy rows", () => {
  const acc = "claude:team@proton.me";
  const r = Date.UTC(2026, 11, 17, 19, 0, 0);
  const t0 = Date.UTC(2026, 11, 14, 10, 0, 0);
  const t1b = Date.UTC(2026, 11, 14, 12, 10, 0); // Machine B saw reset 1 at 12:10
  const t1a = Date.UTC(2026, 11, 14, 12, 13, 0); // Machine A saw reset 1 at 12:13
  const t2a = Date.UTC(2026, 11, 14, 12, 28, 0); // Machine A saw reset 2 at 12:28 (15 min later)
  const t3a = Date.UTC(2026, 11, 15, 12, 23, 0); // Machine A saw reset 3 at Dec 15 12:23
  const t4b = Date.UTC(2026, 11, 16, 8, 0, 0);   // Machine B woke up after all resets

  const ev = (tsMs) => ({
    tsMs, harness: "claude", provider: "anthropic", model: "claude-opus-5-5", effort: "medium",
    accountId: acc, sessionId: `s-${tsMs}`, input: 1000, output: 500, cacheRead: 10_000, cost: 0.2,
  });
  const events = [
    ev(t0 - H),         // Cycle 1
    ev(t1a + 5 * 60_000), // Cycle 2 (between 12:13 and 12:28)
    ev(t2a + H),        // Cycle 3 (between Dec 14 12:28 and Dec 15 12:23)
    ev(t3a + H),        // Cycle 4 (after Dec 15 12:23)
  ];

  // Mix of Machine A's 4 split cycles, Machine B's jittered reset 1, Machine B sleeping through resets 2-3,
  // plus a stale unclosed reading observed at t0 (before reset 1).
  const snapshots = [
    // Machine A's chain
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: r, observedAtMs: t1a, startedAtMs: 0, endedAtMs: t1a, usedPercent: 42, latestPercent: 42, source: "live" },
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: r, observedAtMs: t2a, startedAtMs: t1a, endedAtMs: t2a, usedPercent: 13, latestPercent: 13, source: "live" },
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: r, observedAtMs: t3a, startedAtMs: t2a, endedAtMs: t3a, usedPercent: 25, latestPercent: 25, source: "live" },
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: r, observedAtMs: t3a + 60_000, startedAtMs: t3a, endedAtMs: 0, usedPercent: 0, latestPercent: 0, source: "live" },
    // Machine B saw reset 1 at 12:10, then slept until t4b
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: r, observedAtMs: t1b, startedAtMs: 0, endedAtMs: t1b, usedPercent: 40, latestPercent: 40, source: "live" },
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: r, observedAtMs: t4b, startedAtMs: t1b, endedAtMs: 0, usedPercent: 7, latestPercent: 7, source: "live" },
    // Machine C's stale unclosed reading from t0 (< t1a) must merge into Cycle 1, NOT corrupt Cycle 4!
    { accountId: acc, harness: "claude", poolId: "default", windowKind: "7d", resetsAtMs: r, observedAtMs: t0, startedAtMs: 0, endedAtMs: 0, usedPercent: 30, latestPercent: 30, source: "live" },
  ];

  const pool = derivePlanUsage({ events, snapshots, nowMs: t4b + H }).accounts.find((a) => a.id === acc).pools.default;
  assert.equal(pool.windows7d.length, 4, "must yield exactly the 4 real cycles without phantom duplicates");
  const [c4, c3, c2, c1] = pool.windows7d;
  assert.equal(c1.peakPercent, 42);
  assert.equal(c1.endMs, t1a);
  assert.equal(c2.peakPercent, 13);
  assert.equal(c2.startMs, t1a);
  assert.equal(c2.endMs, t2a);
  assert.equal(c3.peakPercent, 25);
  assert.equal(c3.startMs, t2a);
  assert.equal(c3.endMs, t3a);
  assert.equal(c4.peakPercent, 7, "open tail merges Machine B's 7% poll and ignores Machine C's pre-reset 30% poll");
  assert.equal(c4.startMs, t3a);
  assert.equal(c4.endMs, r);

  // Early-reset cohort with both an older unclosed reading (19%) and a closed reading (35%):
  // preserves 35% and exact early end (does not let the unclosed row truncate the closed row).
  const codexAcc = "codex:user@example.com";
  const r1 = Date.UTC(2026, 11, 16, 8, 44, 30);
  const earlyEnd = Date.UTC(2026, 11, 12, 4, 13, 38);
  const r2 = Date.UTC(2026, 11, 19, 4, 15, 1);
  const codexPool = derivePlanUsage({
    events: [
      { tsMs: Date.UTC(2026, 11, 10, 12, 0, 0), harness: "codex", provider: "openai", model: "gpt-6.2-sol", effort: "low", accountId: codexAcc, sessionId: "s1", input: 1000, output: 500, cacheRead: 10_000, cost: 0.1 },
      { tsMs: Date.UTC(2026, 11, 13, 12, 0, 0), harness: "codex", provider: "openai", model: "gpt-6.2-sol", effort: "low", accountId: codexAcc, sessionId: "s2", input: 1000, output: 500, cacheRead: 10_000, cost: 0.1 },
    ],
    snapshots: [
      { accountId: codexAcc, harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: r1, observedAtMs: Date.UTC(2026, 11, 10, 9, 31, 28), startedAtMs: 0, endedAtMs: 0, usedPercent: 19, latestPercent: 19, source: "live" },
      { accountId: codexAcc, harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: r1, observedAtMs: Date.UTC(2026, 11, 12, 3, 54, 23), startedAtMs: 0, endedAtMs: earlyEnd, usedPercent: 35, latestPercent: 35, source: "live" },
      { accountId: codexAcc, harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: r2, observedAtMs: Date.UTC(2026, 11, 15, 19, 36, 48), startedAtMs: earlyEnd, endedAtMs: 0, usedPercent: 77, latestPercent: 77, source: "live" },
    ],
    nowMs: Date.UTC(2026, 11, 15, 20, 0, 0),
  }).accounts.find((a) => a.id === codexAcc).pools.codex;
  assert.equal(codexPool.windows7d.length, 2);
  assert.equal(codexPool.windows7d[1].peakPercent, 35);
  assert.equal(codexPool.windows7d[1].endMs, earlyEnd);
  assert.equal(codexPool.windows7d[0].peakPercent, 77);
  assert.equal(codexPool.windows7d[0].startMs, earlyEnd);
});
