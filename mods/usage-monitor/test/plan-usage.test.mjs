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
  SEVEN_DAY_MS,
  derivePlanUsage,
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

test("strict >=80% 7d qualification filters low-usage cycles and enforces exact 100% exhausted equality", () => {
  const now = Date.UTC(2026, 3, 20, 12, 0, 0);
  const w1End = now - 14 * 86400 * 1000; // 100% exhausted (qualified)
  const w2End = now - 7 * 86400 * 1000;  // 88% (qualified)
  const w3End = now + 2 * 86400 * 1000;  // 32% (below 80%, should be excluded when >=80% exist)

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
  // Cycle 3 (32% used, active): 16 requests
  pushBatch(w3End - SEVEN_DAY_MS + 3600_000, 16);

  const snapshots = [
    { accountId: "codex:alice@example.com", harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: w1End, observedAtMs: w1End - 60_000, usedPercent: 100, latestPercent: 100, exhausted: true, plan: "plus" },
    { accountId: "codex:alice@example.com", harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: w2End, observedAtMs: w2End - 60_000, usedPercent: 88, latestPercent: 88, exhausted: false, plan: "plus" },
    { accountId: "codex:alice@example.com", harness: "codex", poolId: "codex", windowKind: "7d", resetsAtMs: w3End, observedAtMs: now - 60_000, usedPercent: 32, latestPercent: 32, exhausted: false, plan: "plus" },
    // Triggered 5h snapshot inside cycle 2
    { accountId: "codex:alice@example.com", harness: "codex", poolId: "codex", windowKind: "5h", resetsAtMs: w2End - SEVEN_DAY_MS + 3600_000 + FIVE_HOUR_MS, observedAtMs: w2End - SEVEN_DAY_MS + 4 * 3600_000, usedPercent: 100, latestPercent: 100, exhausted: true, plan: "plus" },
  ];

  const result = derivePlanUsage({ events, snapshots, nowMs: now });
  const codex = result.accounts.find((a) => a.id === "codex:alice@example.com");
  assert.ok(codex, "expected codex account");
  const pool = codex.pools.codex;
  assert.equal(MIN_7D_ANALYSIS_PCT, 80);
  assert.equal(pool.hasQualified7d, true);
  assert.equal(pool.qualified7dCount, 2);
  assert.equal(pool.windows7d.length, 2, "only >=80% 7d cycles should remain when qualified samples exist");

  // Newest qualified is cycle 2 (88%), older is cycle 1 (100%)
  const cyc88 = pool.windows7d[0];
  const cyc100 = pool.windows7d[1];
  assert.equal(cyc88.peakPercent, 88);
  assert.ok(cyc88.estimatedFull.tokens > cyc88.actual.tokens, "88% cycle should extrapolate > actual");
  assert.equal(cyc100.exhausted, true);
  assert.equal(cyc100.estimatedFull.exact, true);
  assert.equal(cyc100.estimatedFull.tokens, cyc100.actual.tokens, "100% exhausted estimate must strictly equal actual");
  assert.ok(cyc88.fiveHourStats.windows.length > 0, "should carry 5h windows inside 7d for adaptive column chart");
});

test("accounts with only <80% 7d cycles do NOT extrapolate full capacity", () => {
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
