process.env.TZ = "UTC";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as zlib from "node:zlib";
import {
  THIS_COMPUTER,
  deriveDashboard,
  derivePopoverSummary,
  formatLatencyMs,
  formatTps,
  isIngestPayload,
  isSectionPayload,
  leaderboard,
  sumTokens,
} from "../stats/analytics.js";
import { decodeAntigravityGeneration } from "../stats/core/antigravity.mjs";
import { mergeSnapshots } from "../stats/merge.mjs";
import { run as runPresenter } from "../stats/presenter.mjs";
import { bridgeCcSwitchLogs, migrateCcSwitchRollupsOnce } from "../ledger/ccswitch-bridge.mjs";
import { refreshLocalLedger } from "../ledger/cli.mjs";
import { ingestNativeLogs } from "../ledger/native-ingest.mjs";
import { loadPricingIndex, providerOf } from "../ledger/pricing.mjs";
import { rowsFromLedger, snapshotFromLedger } from "../ledger/query.mjs";
import { createEventWriter, ensureLocalMachine, openLedger } from "../ledger/schema.mjs";
import { readSyncConfig, runLedgerSync } from "../ledger/sync.mjs";
import { createFolderTransport } from "../ledger/transport.mjs";

function createFakeCcSwitchDb(file) {
  const conn = new DatabaseSync(file);
  conn.exec(`
    CREATE TABLE model_pricing (
      model_id TEXT PRIMARY KEY, display_name TEXT NOT NULL,
      input_cost_per_million TEXT NOT NULL, output_cost_per_million TEXT NOT NULL,
      cache_read_cost_per_million TEXT NOT NULL DEFAULT '0',
      cache_creation_cost_per_million TEXT NOT NULL DEFAULT '0'
    );
    CREATE TABLE proxy_request_logs (
      request_id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, app_type TEXT NOT NULL, model TEXT NOT NULL,
      request_model TEXT, pricing_model TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
      total_cost_usd TEXT NOT NULL DEFAULT '0', latency_ms INTEGER NOT NULL DEFAULT 10,
      status_code INTEGER NOT NULL DEFAULT 200, session_id TEXT,
      created_at INTEGER NOT NULL, data_source TEXT NOT NULL DEFAULT 'proxy',
      input_token_semantics INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE usage_daily_rollups (
      date TEXT NOT NULL, app_type TEXT NOT NULL, provider_id TEXT NOT NULL, model TEXT NOT NULL,
      request_model TEXT NOT NULL DEFAULT '', pricing_model TEXT NOT NULL DEFAULT '',
      request_count INTEGER NOT NULL DEFAULT 0, success_count INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
      total_cost_usd TEXT NOT NULL DEFAULT '0', avg_latency_ms INTEGER NOT NULL DEFAULT 0,
      input_token_semantics INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (date, app_type, provider_id, model, request_model, pricing_model)
    );
  `);
  return conn;
}

describe("standalone usage ledger", () => {
  it("ingests Claude, Codex, and Pi native logs incrementally without double counting", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-ledger-native-"));
    try {
      const home = path.join(dir, "home");
      // Claude streaming lines (same message.id revised upward) + turn_duration
      const claudeDir = path.join(home, ".claude", "projects", "proj-a");
      mkdirSync(claudeDir, { recursive: true });
      const claudeFile = path.join(claudeDir, "sess-c1.jsonl");
      writeFileSync(claudeFile, [
        JSON.stringify({
          type: "assistant",
          sessionId: "sess-c1",
          cwd: "/repo/alpha",
          timestamp: "2026-12-05T10:00:01.000Z",
          message: {
            id: "msg_stream1",
            model: "claude-opus-5-5",
            usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 },
          },
        }),
        JSON.stringify({
          type: "assistant",
          sessionId: "sess-c1",
          cwd: "/repo/alpha",
          timestamp: "2026-12-05T10:00:05.000Z",
          message: {
            id: "msg_stream1",
            model: "claude-opus-5-5",
            usage: {
              input_tokens: 100,
              output_tokens: 300,
              cache_read_input_tokens: 1000,
              cache_creation_input_tokens: 200,
              output_tokens_details: { thinking_tokens: 120 },
            },
          },
        }),
        JSON.stringify({
          type: "system",
          subtype: "turn_duration",
          sessionId: "sess-c1",
          durationMs: 4200,
        }),
      ].join("\n") + "\n");

      // Codex modern file with BOTH token_usage_record and shadow event_msg.token_count
      const codexDir = path.join(home, ".codex", "sessions", "2026", "12", "05");
      mkdirSync(codexDir, { recursive: true });
      writeFileSync(path.join(codexDir, "rollout-2026-12-05T11-00-00-01a24a81-e42b-7292-9677-eecebdca1360.jsonl"), [
        JSON.stringify({
          type: "session_meta",
          timestamp: "2026-12-05T11:00:00.000Z",
          payload: { id: "01a24a81-e42b-7292-9677-eecebdca1360", cwd: "/repo/beta" },
        }),
        JSON.stringify({
          type: "turn_context",
          timestamp: "2026-12-05T11:00:01.000Z",
          payload: { model: "gpt-6.2-sol", cwd: "/repo/beta" },
        }),
        JSON.stringify({
          type: "token_usage_record",
          timestamp: "2026-12-05T11:00:05.000Z",
          payload: {
            thread_id: "01a24a81-e42b-7292-9677-eecebdca1360",
            response_id: "resp_codex_1",
            usage: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 250, reasoning_output_tokens: 80 },
          },
        }),
        // Shadow token_count emitted right after token_usage_record must NOT double count!
        JSON.stringify({
          type: "event_msg",
          timestamp: "2026-12-05T11:00:06.000Z",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 250 },
              last_token_usage: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 250 },
            },
          },
        }),
      ].join("\n") + "\n");

      // Pi session with exact usage.cost.total
      const piDir = path.join(home, ".pi", "agent", "sessions", "proj-p");
      mkdirSync(piDir, { recursive: true });
      writeFileSync(path.join(piDir, "sess-p1.jsonl"), [
        JSON.stringify({ type: "session", id: "pi-s1", cwd: "/repo/gamma", timestamp: "2026-12-05T12:00:00.000Z" }),
        JSON.stringify({
          type: "message",
          id: "entry-1",
          timestamp: "2026-12-05T12:00:10.000Z",
          message: {
            role: "assistant",
            model: "deepseek-flash",
            provider: "deepseek",
            usage: { input: 200, output: 150, cacheRead: 800, cacheWrite: 0, cost: { total: 0.0042 } },
          },
        }),
      ].join("\n") + "\n");

      const db = openLedger(path.join(dir, "ledger.db"));
      const local = ensureLocalMachine(db, { displayName: "dev-mac" });
      const r1 = await ingestNativeLogs(db, { home, machineId: local.machineId });
      assert.equal(r1.inserted, 3);
      assert.equal(r1.errors, 0);

      // Verify Claude max-upsert kept final output=300, thinking=120, active_ms=4200, project=/repo/alpha
      const claudeEv = db.prepare("SELECT * FROM usage_events WHERE event_id = 'claude:msg_stream1'").get();
      assert.equal(claudeEv.input_tokens, 100);
      assert.equal(claudeEv.output_tokens, 300);
      assert.equal(claudeEv.cache_read_tokens, 1000);
      assert.equal(claudeEv.cache_write_tokens, 200);
      assert.equal(claudeEv.reasoning_tokens, 120);
      assert.equal(claudeEv.active_ms, 4200);
      assert.equal(claudeEv.project, "/repo/alpha");
      assert.ok(claudeEv.cost_usd > 0);

      // Verify Codex deducted cached tokens from fresh input (5000 - 4000 = 1000) and ignored shadow token_count
      const codexEvs = db.prepare("SELECT * FROM usage_events WHERE harness = 'codex'").all();
      assert.equal(codexEvs.length, 1);
      assert.equal(codexEvs[0].input_tokens, 1000);
      assert.equal(codexEvs[0].cache_read_tokens, 4000);
      assert.equal(codexEvs[0].output_tokens, 250);
      assert.equal(codexEvs[0].project, "/repo/beta");

      // Verify Pi preserved exact cost
      const piEv = db.prepare("SELECT * FROM usage_events WHERE harness = 'pi'").get();
      assert.equal(piEv.cost_usd, 0.0042);
      assert.equal(piEv.cost_source, "exact");

      // Incremental append to Claude file reads only new line
      writeFileSync(claudeFile, [
        "",
        JSON.stringify({
          type: "assistant",
          sessionId: "sess-c1",
          cwd: "/repo/alpha",
          timestamp: "2026-12-05T10:05:00.000Z",
          message: {
            id: "msg_stream2",
            model: "claude-opus-5-5",
            usage: { input_tokens: 50, output_tokens: 40, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
          },
        }),
      ].join("\n") + "\n", { flag: "a" });
      const r2 = await ingestNativeLogs(db, { home, machineId: local.machineId });
      assert.equal(r2.filesRead, 1);
      assert.equal(r2.filesSkipped, 2);
      assert.equal(r2.inserted, 1);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bridges CC Switch strictly read-only, deduplicates native overlap, respects rollup cutoffs, and skips sync:* echoes", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-ledger-bridge-"));
    try {
      const home = path.join(dir, "home");
      const ccDir = path.join(home, ".cc-switch");
      mkdirSync(ccDir, { recursive: true });
      const ccDbPath = path.join(ccDir, "cc-switch.db");
      const cc = createFakeCcSwitchDb(ccDbPath);
      cc.prepare(`INSERT INTO model_pricing VALUES ('custom-pro-1', 'Custom Pro 1', '4', '20', '0.4', '5')`).run();
      // Historical rollup through 2026-11-04
      cc.prepare(`
        INSERT INTO usage_daily_rollups
          (date, app_type, provider_id, model, request_count, success_count, input_tokens, output_tokens, cache_read_tokens, total_cost_usd)
        VALUES
          ('2026-11-04', 'claude', '_session', 'claude-opus-5-5', 10, 10, 5000, 1000, 20000, '12.34'),
          ('2026-11-04', 'claude', 'sync:other-pc:_session', 'claude-opus-5-5', 99, 99, 99999, 99999, 0, '999.00')
      `).run();
      // proxy_request_logs:
      // 1) Overlapping Claude call (same msg_id as native) with exact cost
      // 2) Overlapping Codex call (different request_id, same session/tokens within 2s)
      // 3) Pruned transcript call (only in CC Switch)
      // 4) Echoed `sync:other-pc:` row (MUST be skipped!)
      cc.prepare(`
        INSERT INTO proxy_request_logs
          (request_id, provider_id, app_type, model, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, total_cost_usd, session_id, created_at, data_source, input_token_semantics)
        VALUES
          ('session:msg_overlap', '_session', 'claude', 'claude-opus-5-5', 100, 200, 1000, 0, '0.777', 'sess-c1', ?, 'session_log', 0),
          ('codex_session:thread-v1:codex-s1:1', '_codex_session', 'codex', 'gpt-6.2-sol', 3500, 400, 3000, 0, '0.123', 'codex-s1', ?, 'codex_session', 1),
          ('copilot:cp-1:1', '_copilot_session', 'copilot', 'deepseek-flash', 800, 100, 0, 0, '0.02', 'cp-1', ?, 'copilot_session', 2),
          ('sync:other-pc:req-echo', '_session', 'claude', 'claude-opus-5-5', 99999, 99999, 0, 0, '500', 'other:s1', ?, 'session_log', 0)
      `).run(
        Math.floor(Date.UTC(2026, 11, 5, 10, 0, 0) / 1000),
        Math.floor(Date.UTC(2026, 11, 5, 11, 0, 2) / 1000),
        Math.floor(Date.UTC(2026, 11, 5, 12, 0, 0) / 1000),
        Math.floor(Date.UTC(2026, 11, 5, 13, 0, 0) / 1000),
      );
      cc.close();
      const ccStatBefore = statSync(ccDbPath);

      // Native files: one Claude file with BOTH a pre-cutoff day (2026-11-04, must skip!) and post-cutoff overlapping call
      const claudeDir = path.join(home, ".claude", "projects", "p");
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(path.join(claudeDir, "sess-c1.jsonl"), [
        JSON.stringify({
          type: "assistant",
          sessionId: "sess-c1",
          cwd: "/repo/old",
          timestamp: "2026-11-04T15:00:00.000Z",
          message: { id: "msg_before_cutoff", model: "claude-opus-5-5", usage: { input_tokens: 999, output_tokens: 999 } },
        }),
        JSON.stringify({
          type: "assistant",
          sessionId: "sess-c1",
          cwd: "/repo/live",
          timestamp: "2026-12-05T10:00:00.400Z",
          message: { id: "msg_overlap", model: "claude-opus-5-5", usage: { input_tokens: 100, output_tokens: 200, cache_read_input_tokens: 1000 } },
        }),
      ].join("\n") + "\n");

      const codexDir = path.join(home, ".codex", "sessions", "2026", "12", "05");
      mkdirSync(codexDir, { recursive: true });
      writeFileSync(path.join(codexDir, "rollout-codex-s1.jsonl"), [
        JSON.stringify({ type: "session_meta", timestamp: "2026-12-05T11:00:00.000Z", payload: { id: "codex-s1", cwd: "/repo/codex" } }),
        JSON.stringify({ type: "turn_context", timestamp: "2026-12-05T11:00:00.000Z", payload: { model: "gpt-6.2-sol" } }),
        JSON.stringify({
          type: "token_usage_record",
          timestamp: "2026-12-05T11:00:00.500Z",
          payload: { thread_id: "codex-s1", response_id: "resp_native_c1", usage: { input_tokens: 3500, cached_input_tokens: 3000, output_tokens: 400 } },
        }),
      ].join("\n") + "\n");

      const db = openLedger(path.join(dir, "ledger.db"));
      const res = await refreshLocalLedger(db, { home, displayName: "test-mac" });

      assert.equal(res.rollups.rollupsImported, 1); // sync:* rollup skipped
      assert.equal(res.native.inserted, 2);         // pre-cutoff 2026-11-04 Claude event skipped!
      assert.equal(res.bridge.inserted, 1);         // ONLY copilot inserted; claude & codex merged, sync:* skipped!
      assert.equal(res.bridge.merged, 2);

      // Verify cc-switch.db was NEVER written to
      const ccStatAfter = statSync(ccDbPath);
      assert.equal(ccStatAfter.size, ccStatBefore.size);
      assert.equal(ccStatAfter.mtimeMs, ccStatBefore.mtimeMs);

      // Verify native Claude event kept project='/repo/live' AND adopted CC Switch's exact cost 0.777
      const claudeRow = db.prepare("SELECT project, cost_usd, cost_source, source FROM usage_events WHERE event_id = 'claude:msg_overlap'").get();
      assert.deepEqual({ ...claudeRow }, { project: "/repo/live", cost_usd: 0.777, cost_source: "ccswitch", source: "native" });

      // Verify native Codex event adopted CC Switch's cost 0.123 with ZERO duplicate row
      const codexRows = db.prepare("SELECT event_id, project, input_tokens, cost_usd, source FROM usage_events WHERE harness = 'codex'").all();
      assert.equal(codexRows.length, 1);
      assert.equal(codexRows[0].event_id, "codex:resp:resp_native_c1");
      assert.equal(codexRows[0].project, "/repo/codex");
      assert.equal(codexRows[0].input_tokens, 500);
      assert.equal(codexRows[0].cost_usd, 0.123);

      // Verify pricing synced from CC Switch works for custom models
      const pricing = loadPricingIndex(db);
      assert.equal(pricing.calculateCost("custom-pro-1-high", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }), 4);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates legacy ~/.cc-switch/usage-sync.json read-only into Herdr dataDir and projects combined + per-machine views", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-ledger-views-"));
    try {
      const home = path.join(dir, "home");
      const dataDir = path.join(dir, "herdr-data");
      mkdirSync(path.join(home, ".cc-switch"), { recursive: true });
      writeFileSync(path.join(home, ".cc-switch", "usage-sync.json"), JSON.stringify({
        enabled: true,
        url: "https://example.com/webdav/tokens/",
        username: "u1",
        password: "secret",
        machine: "Mac-Pro",
      }));

      const migratedCfg = await readSyncConfig({ dataDir, home });
      assert.equal(migratedCfg.enabled, true);
      assert.equal(migratedCfg.url, "https://example.com/webdav/tokens");
      assert.equal(migratedCfg.machine, "Mac-Pro");

      // Sync two machines and verify presenter + analytics projection, bucketed in the statistics time zone
      const transport = createFolderTransport(path.join(dir, "remote"));
      const dbA = openLedger(path.join(dataDir, "ledger.db"));
      const mA = ensureLocalMachine(dbA, { machineId: "m_a1", displayName: "Mac-Pro" });
      // 2026-12-05 02:30 UTC -> still 2026-12-04 in Los Angeles.
      const wA = createEventWriter(dbA);
      wA.upsert({
        eventId: "claude:late-night",
        machineId: mA.machineId,
        tsMs: Date.UTC(2026, 11, 5, 2, 30, 0),
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        sessionId: "s-late",
        inputTokens: 1000,
        outputTokens: 500,
        costUsd: 1.5,
        source: "native",
      });
      await runLedgerSync(dbA, transport, { machineId: mA.machineId, displayName: "Mac-Pro" });

      const dbB = openLedger(path.join(dir, "win.db"));
      const mB = ensureLocalMachine(dbB, { machineId: "m_b2", displayName: "Win-Rig" });
      createEventWriter(dbB).upsert({
        eventId: "codex:afternoon",
        machineId: mB.machineId,
        tsMs: Date.UTC(2026, 11, 5, 14, 0, 0),
        harness: "codex",
        provider: "openai",
        model: "gpt-6.2-sol",
        sessionId: "s-win",
        inputTokens: 2000,
        outputTokens: 1000,
        costUsd: 2.5,
        source: "native",
      });
      await runLedgerSync(dbB, transport, { machineId: mB.machineId, displayName: "Win-Rig" });
      dbB.close();

      await runLedgerSync(dbA, transport, { machineId: mA.machineId, displayName: "Mac-Pro" });

      const savedTz = process.env.TZ;
      try {
        process.env.TZ = "UTC";
        assert.equal(rowsFromLedger(dbA).find((r) => r.session === "claude:s-late").day, "2026-12-05");
        process.env.TZ = "America/Los_Angeles";
        const la = rowsFromLedger(dbA).find((r) => r.session === "claude:s-late");
        assert.equal(la.day, "2026-12-04");
        assert.deepEqual(Object.keys(la.hourly), ["18"]);
      } finally {
        if (savedTz === undefined) delete process.env.TZ;
        else process.env.TZ = savedTz;
      }

      const snap = mergeSnapshots(snapshotFromLedger(dbA, { config: {} }), []);
      const dashAll = deriveDashboard(snap, { today: "2026-12-05", period: "all" });
      const dashLocal = deriveDashboard(snap, { today: "2026-12-05", period: "all", filters: { machine: THIS_COMPUTER } });
      const dashWin = deriveDashboard(snap, { today: "2026-12-05", period: "all", filters: { machine: "Win-Rig" } });
      assert.equal(dashAll.lifetime.total, 4500);
      assert.equal(dashLocal.lifetime.total, 1500);
      assert.equal(dashWin.lifetime.total, 3000);
      assert.equal(dashAll.lifetime.cost, 4.0);

      const pop = derivePopoverSummary(snap, { today: "2026-12-05" });
      assert.deepEqual(pop.machines, [THIS_COMPUTER, "Win-Rig"]);
      assert.equal(pop.byMachine[THIS_COMPUTER].all.totals.total, 1500);
      assert.equal(pop.byMachine["Win-Rig"].all.totals.total, 3000);
      dbA.close();

      // End-to-end presenter.mjs commands without CC Switch present!
      const storePath = path.join(dataDir, "stats.json");
      const prep = await runPresenter(["prepare", "--store", storePath, "--home", home]);
      assert.equal(prep.exitCode, 0);
      const parsed = JSON.parse(prep.stdout);
      assert.equal(parsed.dashboard.lifetime.total, 4500);
      assert.equal(providerOf("qwen3-coder", "pi"), "qwen");
      assert.equal(providerOf("kimi-k2", "pi"), "moonshot");

      // Legacy data/insights -> data/usage-monitor automatic migration
      const migBase = path.join(dir, "mig-data");
      const legacyDir = path.join(migBase, "insights");
      const newDir = path.join(migBase, "usage-monitor");
      mkdirSync(legacyDir, { recursive: true });
      const legDb = openLedger(path.join(legacyDir, "ledger.db"));
      const legM = ensureLocalMachine(legDb, { machineId: "m_leg9999", displayName: "Legacy-Mac" });
      createEventWriter(legDb).upsert({
        eventId: "claude:leg1",
        machineId: legM.machineId,
        tsMs: Date.UTC(2026, 11, 5, 10, 0, 0),
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        sessionId: "s-leg",
        inputTokens: 123,
        outputTokens: 45,
        costUsd: 0.1,
        source: "native",
      });
      legDb.close();
      const newDb = openLedger(path.join(newDir, "ledger.db"));
      assert.equal(newDb.prepare("SELECT COUNT(*) AS n FROM usage_events").get().n, 1);
      assert.equal(ensureLocalMachine(newDb).machineId, "m_leg9999");
      newDb.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("auto-detects DSH, Copilot, and CC Switch in Local Sources, ingests natively with project attribution, and deduplicates legacy CC Switch rows", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-ledger-detect-"));
    try {
      const home = path.join(dir, "home");
      const dataDir = path.join(dir, "data");
      mkdirSync(dataDir, { recursive: true });

      // Multi-frame zstd DSH session + a forked copy sharing the same message ID
      const dshDir1 = path.join(home, ".dsh", "sessions", "proj-a", "session-dsh-1");
      const dshDir2 = path.join(home, ".dsh", "sessions", "proj-a", "session-dsh-fork");
      mkdirSync(dshDir1, { recursive: true });
      mkdirSync(dshDir2, { recursive: true });
      const dshFrame1 = zlib.zstdCompressSync(Buffer.from(
        `${JSON.stringify({ type: "session", version: 4, id: "session-dsh-1", cwd: "/repo/dsh-app" })}\n`,
      ));
      const dshMsg = JSON.stringify({
        type: "assistant/message",
        time: Date.UTC(2026, 11, 5, 14, 0, 0),
        data: {
          message: { id: "dsh-msg-1", source: { model: "deepseek-flash" } },
          usage: { inputTokens: 1500, outputTokens: 300, cacheReadTokens: 8000, cacheWriteTokens: 0, reasoningTokens: 40 },
        },
      });
      const dshFrame2 = zlib.zstdCompressSync(Buffer.from(`${dshMsg}\n`));
      writeFileSync(path.join(dshDir1, "session.v4.jsonl.zstd"), Buffer.concat([dshFrame1, dshFrame2]));
      writeFileSync(path.join(dshDir2, "session.v4.jsonl.zstd"), Buffer.concat([
        zlib.zstdCompressSync(Buffer.from(`${JSON.stringify({ type: "session", version: 4, id: "session-dsh-fork", cwd: "/repo/dsh-app" })}\n`)),
        dshFrame2,
      ]));

      // Copilot session with workspace.yaml cwd, cached input tokens, and non-USD credit cost
      const copDir = path.join(home, ".copilot", "session-state", "cop-s1");
      mkdirSync(copDir, { recursive: true });
      writeFileSync(path.join(copDir, "workspace.yaml"), "id: cop-s1\ncwd: /repo/cop-app\n");
      writeFileSync(path.join(copDir, "events.jsonl"), [
        JSON.stringify({ type: "session.start", data: { sessionId: "cop-s1" } }),
        JSON.stringify({
          type: "session.usage_record",
          id: "cop-ev-1",
          timestamp: "2026-12-05T15:00:00.000Z",
          data: {
            usage: {
              model: "deepseek-flash",
              inputTokens: 16858,
              outputTokens: 284,
              cacheReadTokens: 5632,
              cacheWriteTokens: 0,
              reasoningTokens: 39,
              cost: 1,
              duration: 1800,
            },
          },
        }),
      ].join("\n") + "\n");

      // CC Switch DB containing the same DSH & Copilot events with exact USD costs
      const ccDir = path.join(home, ".cc-switch");
      mkdirSync(ccDir, { recursive: true });
      const cc = createFakeCcSwitchDb(path.join(ccDir, "cc-switch.db"));
      cc.prepare(`
        INSERT INTO proxy_request_logs
          (request_id, provider_id, app_type, model, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, total_cost_usd, session_id, created_at, data_source, input_token_semantics)
        VALUES
          ('dsh:dsh-msg-1', '_dsh_session', 'dsh', 'deepseek-flash', 1500, 300, 8000, 0, '0.0099', 'session-dsh-1', ?, 'dsh_session', 0),
          ('copilot:cop-s1:cop-ev-1', '_copilot_session', 'copilot', 'deepseek-flash', 11226, 284, 5632, 0, '0.0123', 'cop-s1', ?, 'copilot_session', 2)
      `).run(
        Math.floor(Date.UTC(2026, 11, 5, 14, 0, 0) / 1000),
        Math.floor(Date.UTC(2026, 11, 5, 15, 0, 0) / 1000),
      );
      cc.close();

      // Seed a legacy pre-existing ccswitch:* row in ledger.db to confirm zero duplicates on upgrade!
      const ledgerFile = path.join(dataDir, "ledger.db");
      const seedDb = openLedger(ledgerFile);
      const local = ensureLocalMachine(seedDb, { displayName: "mac-detect" });
      createEventWriter(seedDb).upsert({
        eventId: "ccswitch:dsh:dsh-msg-1",
        machineId: local.machineId,
        tsMs: Date.UTC(2026, 11, 5, 14, 0, 0),
        harness: "dsh",
        provider: "deepseek",
        model: "deepseek-flash",
        sessionId: "session-dsh-1",
        project: "unknown",
        inputTokens: 1500,
        outputTokens: 300,
        cacheReadTokens: 8000,
        costUsd: 0.0099,
        costSource: "ccswitch",
        source: "ccswitch",
        externalRef: "dsh:dsh-msg-1",
      });
      seedDb.close();

      // Saved legacy 5-source stats.json (without dsh / copilot / ccswitch)
      const storePath = path.join(dataDir, "stats.json");
      const legacyConfig = {
        profile: { name: "Developer", handle: "", avatar: "" },
        palette: "blue",
        includeCache: true,
        weekStartsOn: 0,
        dayStartHour: 0,
        refreshSeconds: 60,
        sources: [
          { id: "pi", label: "Pi", adapter: "pi", enabled: true, roots: ["~/.pi/agent/sessions"] },
          { id: "codex", label: "Codex", adapter: "codex", enabled: true, roots: ["~/.codex/sessions"] },
          { id: "opencode", label: "OpenCode", adapter: "opencode", enabled: false, roots: ["~/.local/share/opencode"] },
          { id: "claude", label: "Claude Code", adapter: "claude", enabled: true, roots: ["~/.claude/projects"] },
          { id: "antigravity", label: "Antigravity", adapter: "antigravity", enabled: true, roots: ["~/.gemini/antigravity/conversations"] },
        ],
      };
      const cfgRes = await runPresenter(["configure", "--store", storePath, "--home", home, "--config", JSON.stringify(legacyConfig)]);
      assert.equal(cfgRes.exitCode, 0);

      // Snapshot must auto-detect dsh, copilot, and ccswitch while keeping opencode disabled
      const snapRes = await runPresenter(["snapshot", "--store", storePath, "--home", home]);
      assert.equal(snapRes.exitCode, 0);
      const snap = JSON.parse(snapRes.stdout).snapshot;
      const sourceIds = snap.config.sources.map((s) => s.id);
      assert.ok(sourceIds.includes("dsh"));
      assert.ok(sourceIds.includes("copilot"));
      assert.ok(sourceIds.includes("ccswitch"));
      assert.equal(snap.config.sources.find((s) => s.id === "opencode").enabled, false);
      assert.equal(snap.sourceStats.dsh.status, "ok");
      assert.equal(snap.sourceStats.dsh.files, 2);
      assert.equal(snap.sourceStats.copilot.status, "ok");
      assert.equal(snap.sourceStats.copilot.files, 1);
      assert.equal(snap.sourceStats.ccswitch.status, "ok");
      assert.equal(snap.sourceStats.ccswitch.files, 1);
      assert.equal(snap.sourceStats.opencode.status, "disabled");

      // Prepare must surface cached sourceStats & file totals immediately
      const prepRes = await runPresenter(["prepare", "--store", storePath, "--home", home]);
      assert.equal(prepRes.exitCode, 0);
      const prep = JSON.parse(prepRes.stdout).snapshot;
      assert.equal(prep.sourceStats.dsh.files, 2);
      assert.equal(prep.sourceStats.ccswitch.status, "ok");
      assert.equal(prep.stats.files, 4);

      // Disabling ccswitch via configure persists disabled state and skips CC Switch bridge
      const disabledConfig = {
        ...snap.config,
        sources: snap.config.sources.map((s) => (s.id === "ccswitch" ? { ...s, enabled: false } : s)),
      };
      const disRes = await runPresenter(["configure", "--store", storePath, "--home", home, "--config", JSON.stringify(disabledConfig)]);
      assert.equal(disRes.exitCode, 0);
      const disSnap = JSON.parse(disRes.stdout).snapshot;
      assert.equal(disSnap.config.sources.find((s) => s.id === "ccswitch").enabled, false);
      assert.equal(disSnap.sourceStats.ccswitch.status, "disabled");

      // Verify zero duplicate events, real project attribution, deducted Copilot cache, and CC Switch cost
      const verifyDb = openLedger(ledgerFile);
      const dshRows = verifyDb.prepare("SELECT * FROM usage_events WHERE harness = 'dsh'").all();
      assert.equal(dshRows.length, 1);
      assert.equal(dshRows[0].project, "/repo/dsh-app");
      assert.equal(dshRows[0].cost_usd, 0.0099);
      assert.equal(dshRows[0].reasoning_tokens, 40);

      const copRows = verifyDb.prepare("SELECT * FROM usage_events WHERE harness = 'copilot'").all();
      assert.equal(copRows.length, 1);
      assert.equal(copRows[0].input_tokens, 11226);
      assert.equal(copRows[0].cache_read_tokens, 5632);
      assert.equal(copRows[0].project, "/repo/cop-app");
      assert.equal(copRows[0].cost_usd, 0.0123);
      assert.equal(copRows[0].active_ms, 1800);
      verifyDb.close();

      // Progressive per-section presenter commands and lightweight ingest
      for (const sec of ["plans", "stats", "models", "agents", "projects"]) {
        const secRes = await runPresenter(["section", "--section", sec, "--store", storePath, "--home", home]);
        assert.equal(secRes.exitCode, 0, `section ${sec} failed: ${secRes.stderr}`);
        const secPayload = JSON.parse(secRes.stdout);
        assert.equal(isSectionPayload(secPayload), true);
        assert.equal(secPayload.section, sec);
        assert.ok(secPayload.data && typeof secPayload.data === "object");
        if (sec === "plans") assert.ok(secPayload.data.planUsage);
        if (sec === "stats") {
          assert.ok(secPayload.data.lifetime.total > 0);
          assert.ok(secPayload.data.heatmap);
          assert.ok(secPayload.data.overviewQuick);
        }
        if (sec === "models") assert.ok(secPayload.data.leaders && secPayload.data.facets);
        if (sec === "agents") assert.ok(secPayload.data.agents);
        if (sec === "projects") assert.ok(secPayload.data.projects);
      }

      // Repeat incremental ingest with no new log files reports changed=false
      const ing1 = await runPresenter(["ingest", "--store", storePath, "--home", home]);
      assert.equal(ing1.exitCode, 0);
      const ingPayload1 = JSON.parse(ing1.stdout);
      assert.equal(isIngestPayload(ingPayload1), true);
      const ing2 = await runPresenter(["ingest", "--store", storePath, "--home", home]);
      assert.equal(ing2.exitCode, 0);
      const ingPayload2 = JSON.parse(ing2.stdout);
      assert.equal(isIngestPayload(ingPayload2), true);
      assert.equal(ingPayload2.changed, false);

      // Fast cached popover mode (ingest:false) skips log scanning and returns summary
      const popFast = await runPresenter([
        "popover", "--store", storePath, "--home", home,
        "--options", JSON.stringify({ ingest: false }),
      ]);
      assert.equal(popFast.exitCode, 0);
      const popData = JSON.parse(popFast.stdout);
      assert.ok(popData.periods?.all?.totals?.total > 0);
      assert.ok(Array.isArray(popData.planAccounts));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("extracts TTFT & latency natively (AGY, Claude, Codex, DSH, Copilot), computes P50/TPS, and formats cleanly", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-timing-"));
    try {
      const home = path.join(dir, "home");
      const storePath = path.join(dir, "data", "stats.json");
      const ledgerFile = path.join(dir, "data", "ledger.db");

      // 1. Antigravity protobuf decode with Duration fields 11 (first_token) & 12 (streaming)
      const encodeVarint = (n) => {
        let v = BigInt(n);
        const bytes = [];
        do {
          let b = Number(v & 0x7fn);
          v >>= 7n;
          if (v > 0n) b |= 0x80;
          bytes.push(b);
        } while (v > 0n);
        return Buffer.from(bytes);
      };
      const fieldVarint = (num, val) => Buffer.concat([encodeVarint((num << 3) | 0), encodeVarint(val)]);
      const fieldBytes = (num, buf) => Buffer.concat([encodeVarint((num << 3) | 2), encodeVarint(buf.length), buf]);
      const encodeDuration = (sec, nanos) => Buffer.concat([fieldVarint(1, sec), fieldVarint(2, nanos)]);

      const usageMsg = Buffer.concat([
        fieldVarint(2, 1000), // input
        fieldVarint(3, 500),  // output
        fieldVarint(9, 500),  // outputText
        fieldBytes(11, Buffer.from("resp-1")),
      ]);
      const innerMsg = Buffer.concat([
        fieldBytes(4, usageMsg),
        fieldBytes(11, encodeDuration(1, 200_000_000)), // 1200ms TTFT
        fieldBytes(12, encodeDuration(2, 500_000_000)), // 2500ms streaming -> 3700ms latency
        fieldBytes(19, Buffer.from("gemini-4-pro")),
      ]);
      const outerMsg = fieldBytes(1, innerMsg);
      const agyDecoded = decodeAntigravityGeneration(outerMsg);
      assert.equal(agyDecoded.length, 1);
      assert.equal(agyDecoded[0].firstTokenMs, 1200);
      assert.equal(agyDecoded[0].latencyMs, 3700);

      // 2. Claude Code native JSONL with parent user line + thinking block + stop_reason
      const claudeDir = path.join(home, ".claude", "projects", "demo");
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(path.join(claudeDir, "s1.jsonl"), [
        JSON.stringify({
          type: "user",
          uuid: "u-1",
          sessionId: "c-sess-1",
          cwd: "/repo/demo",
          timestamp: "2026-04-10T10:00:00.000Z",
        }),
        JSON.stringify({
          type: "assistant",
          uuid: "a-1",
          parentUuid: "u-1",
          sessionId: "c-sess-1",
          cwd: "/repo/demo",
          apiBlockIndex: 0,
          thinkingDurationMs: 2000,
          timestamp: "2026-04-10T10:00:03.200Z", // thinking ended at +3.2s -> started at +1.2s => TTFT = 1200ms
          message: {
            id: "msg_c1",
            model: "claude-sonnet-4-6",
            content: [{ type: "thinking", thinking: "..." }],
            stop_reason: null,
            usage: { input_tokens: 500, output_tokens: 50 },
          },
        }),
        JSON.stringify({
          type: "assistant",
          uuid: "a-2",
          parentUuid: "a-1",
          sessionId: "c-sess-1",
          cwd: "/repo/demo",
          apiBlockIndex: 1,
          timestamp: "2026-04-10T10:00:06.200Z", // total latency = 6200ms, decode = 5000ms, output = 500 => 100 tok/s
          message: {
            id: "msg_c1",
            model: "claude-sonnet-4-6",
            content: [{ type: "text", text: "Done." }],
            stop_reason: "end_turn",
            usage: { input_tokens: 500, output_tokens: 500, cache_read_input_tokens: 200 },
          },
        }),
      ].join("\n") + "\n");

      // 3. Codex native JSONL with turn_context + item_completed + token_usage_record
      const codexDir = path.join(home, ".codex", "sessions", "2026", "04", "10");
      mkdirSync(codexDir, { recursive: true });
      const t0 = Date.parse("2026-04-10T11:00:00.000Z");
      writeFileSync(path.join(codexDir, "rollout-x.jsonl"), [
        JSON.stringify({ type: "session_meta", timestamp: new Date(t0).toISOString(), payload: { id: "cx-1", cwd: "/repo/demo" } }),
        JSON.stringify({ type: "turn_context", timestamp: new Date(t0 + 1000).toISOString(), payload: { model: "gpt-5.4", cwd: "/repo/demo" } }),
        JSON.stringify({
          type: "event_msg",
          timestamp: new Date(t0 + 4000).toISOString(),
          payload: { type: "item_completed", started_at_ms: t0 + 2500, item: { type: "AgentMessage" } }, // TTFT = 1500ms
        }),
        JSON.stringify({
          type: "token_usage_record",
          timestamp: new Date(t0 + 6500).toISOString(), // latency = 5500ms, decode = 4000ms, output = 400 => 100 tok/s
          payload: {
            response_id: "resp_cx1",
            model: "gpt-5.4",
            usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 400 },
          },
        }),
      ].join("\n") + "\n");

      // 4. DSH native JSONL with step/start + stream
      const dshDir = path.join(home, ".dsh", "sessions", "proj", "s1");
      mkdirSync(dshDir, { recursive: true });
      const d0 = Date.parse("2026-04-10T12:00:00.000Z");
      writeFileSync(path.join(dshDir, "session.v4.jsonl"), [
        JSON.stringify({ type: "session", id: "dsh-1", cwd: "/repo/demo" }),
        JSON.stringify({ type: "step/start", time: d0, data: { turn: 1, step: 1 } }),
        JSON.stringify({
          type: "assistant/message",
          time: d0 + 3600,
          data: {
            turn: 1,
            step: 1,
            message: { id: "dm1", source: { model: "deepseek-flash" } },
            usage: { inputTokens: 200, outputTokens: 600, cacheReadTokens: 100, cacheWriteTokens: 0 },
            stream: [{ time: d0 + 600 }], // TTFT = 600ms, decode = 3000ms, output = 600 => 200 tok/s
          },
        }),
      ].join("\n") + "\n");

      // 5. Copilot native events.jsonl with duration + timeToFirstTokenMs
      const copDir = path.join(home, ".copilot", "session-state", "cop-1");
      mkdirSync(copDir, { recursive: true });
      writeFileSync(path.join(copDir, "events.jsonl"), [
        JSON.stringify({ type: "session.start", data: { sessionId: "cop-1", cwd: "/repo/demo" } }),
        JSON.stringify({
          type: "session.usage_record",
          id: "u1",
          timestamp: "2026-04-10T13:00:00.000Z",
          data: {
            usage: {
              model: "gpt-5-mini",
              inputTokens: 1000,
              outputTokens: 300,
              cacheReadTokens: 200,
              cacheWriteTokens: 0,
              duration: 4000,
              timeToFirstTokenMs: 1000, // decode = 3000ms, output = 300 => 100 tok/s
            },
          },
        }),
      ].join("\n") + "\n");

      const db = openLedger(ledgerFile);
      const { machineId } = ensureLocalMachine(db, { displayName: "timing-host" });
      await ingestNativeLogs(db, { home, machineId });

      const claudeEv = db.prepare("SELECT latency_ms, first_token_ms FROM usage_events WHERE event_id = 'claude:msg_c1'").get();
      assert.equal(claudeEv.latency_ms, 6200);
      assert.equal(claudeEv.first_token_ms, 1200);

      const codexEv = db.prepare("SELECT latency_ms, first_token_ms FROM usage_events WHERE event_id = 'codex:resp:resp_cx1'").get();
      assert.equal(codexEv.latency_ms, 5500);
      assert.equal(codexEv.first_token_ms, 1500);

      const dshEv = db.prepare("SELECT latency_ms, first_token_ms FROM usage_events WHERE event_id = 'dsh:dm1'").get();
      assert.equal(dshEv.latency_ms, 3600);
      assert.equal(dshEv.first_token_ms, 600);

      const copEv = db.prepare("SELECT latency_ms, first_token_ms FROM usage_events WHERE event_id = 'copilot:cop-1:u1'").get();
      assert.equal(copEv.latency_ms, 4000);
      assert.equal(copEv.first_token_ms, 1000);

      // Add a Pi event with latency only (no TTFT) to verify estimated TPS fallback, plus a short burst filtered out
      const writer = createEventWriter(db);
      writer.upsert({
        eventId: "pi:est-1",
        machineId,
        tsMs: Date.parse("2026-04-10T14:00:00.000Z"),
        harness: "pi",
        provider: "openai",
        model: "pi-est-model",
        sessionId: "p1",
        inputTokens: 100,
        outputTokens: 400,
        latencyMs: 5000,
        firstTokenMs: 0,
      });
      writer.upsert({
        eventId: "claude:tiny-burst",
        machineId,
        tsMs: Date.parse("2026-04-10T14:05:00.000Z"),
        harness: "claude",
        provider: "anthropic",
        model: "tiny-model",
        sessionId: "c-tiny",
        inputTokens: 100,
        outputTokens: 12, // below 100 token floor -> excluded from TPS
        latencyMs: 250,
        firstTokenMs: 120,
      });

      const rows = rowsFromLedger(db);
      const totals = sumTokens(rows, true);
      assert.ok(totals.timing);
      assert.equal(totals.timing.ttftSamples, 5);
      assert.ok(totals.timing.tokensPerSec > 100);

      const board = leaderboard(rows, null, { groupBy: "model", metric: "tokens", includeCache: true, limit: 20 });
      const byName = Object.fromEntries(board.entries.map((e) => [e.name, e]));
      assert.equal(byName["claude-sonnet-4-6"].timing.ttftP50Ms, 1200);
      assert.equal(byName["claude-sonnet-4-6"].timing.tokensPerSec, 100);
      assert.equal(byName["claude-sonnet-4-6"].timing.tpsEstimated, false);
      assert.equal(byName["deepseek-flash"].timing.ttftP50Ms, 600);
      assert.equal(byName["deepseek-flash"].timing.tokensPerSec, 200);
      assert.equal(byName["pi-est-model"].timing.ttftP50Ms, null);
      assert.equal(byName["pi-est-model"].timing.tokensPerSec, 80);
      assert.equal(byName["pi-est-model"].timing.tpsEstimated, true);
      assert.equal(byName["tiny-model"].timing.tokensPerSec, null);
      assert.equal(byName["tiny-model"].timing.ttftSamples, 1);

      // Popover summary surfaces timing on period totals
      const pop = derivePopoverSummary(snapshotFromLedger(db, {}), { today: "2026-04-10" });
      assert.ok(pop.periods.all.totals.timing.tokensPerSec > 100);
      assert.ok(pop.periods.day.totals.timing.ttftP50Ms > 0);
      db.close();

      // Formatting helpers
      assert.equal(formatLatencyMs(null), "—");
      assert.equal(formatLatencyMs(540), "540ms");
      assert.equal(formatLatencyMs(1250), "1.3s");
      assert.equal(formatLatencyMs(15400), "15s");
      assert.equal(formatTps(null), "—");
      assert.equal(formatTps(45.14), "45.1 tok/s");
      assert.equal(formatTps(158.3, { short: true }), "158 t/s");
      assert.equal(formatTps(80, { estimated: true, short: true }), "~80 t/s");

      // Presenter popover fast cached read includes timing
      const popRes = await runPresenter([
        "popover", "--store", storePath, "--home", home,
        "--options", JSON.stringify({ ingest: false }),
      ]);
      assert.equal(popRes.exitCode, 0);
      const popJson = JSON.parse(popRes.stdout);
      assert.ok(popJson.periods.all.totals.timing.tokensPerSec > 100);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
