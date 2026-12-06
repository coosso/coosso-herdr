import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { exportNativeUsage, mergeRemoteUsage, parsePropfindFiles } from "../helpers/webdav-sync.mjs";

function createTestDb(file) {
  const conn = new DatabaseSync(file);
  conn.exec(`
    CREATE TABLE proxy_request_logs (
      request_id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, app_type TEXT NOT NULL, model TEXT NOT NULL,
      request_model TEXT, pricing_model TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
      input_cost_usd TEXT NOT NULL DEFAULT '0', output_cost_usd TEXT NOT NULL DEFAULT '0',
      cache_read_cost_usd TEXT NOT NULL DEFAULT '0', cache_creation_cost_usd TEXT NOT NULL DEFAULT '0',
      total_cost_usd TEXT NOT NULL DEFAULT '0', latency_ms INTEGER NOT NULL, first_token_ms INTEGER,
      duration_ms INTEGER, status_code INTEGER NOT NULL, error_message TEXT, session_id TEXT,
      provider_type TEXT, is_streaming INTEGER NOT NULL DEFAULT 0,
      cost_multiplier TEXT NOT NULL DEFAULT '1.0', created_at INTEGER NOT NULL,
      data_source TEXT NOT NULL DEFAULT 'proxy', input_token_semantics INTEGER NOT NULL DEFAULT 0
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

describe("webdav-sync", () => {
  it("exports only native rows and merges remote rows idempotently with zero echo", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ul-webdav-"));
    try {
      const dbA = path.join(dir, "a.db");
      const dbB = path.join(dir, "b.db");

      const connA = createTestDb(dbA);
      connA.prepare(`
        INSERT INTO proxy_request_logs
        (request_id, provider_id, app_type, model, input_tokens, output_tokens, total_cost_usd, latency_ms, status_code, session_id, created_at)
        VALUES ('req-a1', 'prov-a', 'claude', 'claude-opus-5-5', 1000, 500, '1.25', 100, 200, 'sess-1', 1764900000)
      `).run();
      connA.prepare(`
        INSERT INTO usage_daily_rollups
        (date, app_type, provider_id, model, request_count, success_count, input_tokens, output_tokens, total_cost_usd)
        VALUES ('2026-10-01', 'claude', 'prov-a', 'claude-opus-5-5', 3, 3, 5000, 2000, '4.50')
      `).run();
      connA.close();

      const connB = createTestDb(dbB);
      connB.prepare(`
        INSERT INTO proxy_request_logs
        (request_id, provider_id, app_type, model, input_tokens, output_tokens, total_cost_usd, latency_ms, status_code, session_id, created_at)
        VALUES ('req-b1', 'prov-b', 'codex', 'gpt-6.2-sol', 2000, 800, '2.10', 120, 200, 'sess-1', 1764900500)
      `).run();
      connB.prepare(`
        INSERT INTO usage_daily_rollups
        (date, app_type, provider_id, model, request_count, success_count, input_tokens, output_tokens, total_cost_usd)
        VALUES ('2026-10-01', 'claude', 'prov-a', 'claude-opus-5-5', 2, 2, 3000, 1000, '2.00')
      `).run();
      connB.close();

      // Export B and merge into A.
      const exportedB = exportNativeUsage(dbB);
      assert.equal(exportedB.calls.length, 1);
      assert.equal(exportedB.rollups.length, 1);

      const m1 = mergeRemoteUsage(dbA, "mac-b", exportedB);
      assert.equal(m1.insertedCalls, 1);
      assert.equal(m1.mergedRollups, 1);

      // Merging the exact same payload again inserts 0 duplicate calls.
      const m2 = mergeRemoteUsage(dbA, "mac-b", exportedB);
      assert.equal(m2.insertedCalls, 0);

      // Verify A now has BOTH A and B's usage combined.
      const checkA = new DatabaseSync(dbA, { readOnly: true });
      const totalCalls = checkA.prepare("SELECT COUNT(*) AS n, SUM(input_tokens) AS inp FROM proxy_request_logs").get();
      const totalRollups = checkA.prepare("SELECT COUNT(*) AS n, SUM(input_tokens) AS inp FROM usage_daily_rollups").get();
      checkA.close();
      assert.equal(totalCalls.n, 2);
      assert.equal(totalCalls.inp, 3000);
      assert.equal(totalRollups.n, 2);
      assert.equal(totalRollups.inp, 8000);

      // Re-exporting A still exports ONLY A's native rows (zero echo!).
      const exportedA = exportNativeUsage(dbA);
      assert.equal(exportedA.calls.length, 1);
      assert.equal(exportedA.calls[0].request_id, "req-a1");
      assert.equal(exportedA.rollups.length, 1);
      assert.equal(exportedA.rollups[0].provider_id, "prov-a");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses .json.gz entries from WebDAV PROPFIND XML", () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response><D:href>/webdav/cc-switch-usage/</D:href></D:response>
        <D:response><D:href>/webdav/cc-switch-usage/mac-a.json.gz</D:href></D:response>
        <D:response><href>https://coosso.com/webdav/cc-switch-usage/mac-b.json.gz</href></D:response>
        <D:response><D:href>/webdav/cc-switch-usage/notes.txt</D:href></D:response>
      </D:multistatus>`;
    assert.deepEqual(parsePropfindFiles(xml), ["mac-a.json.gz", "mac-b.json.gz"]);
  });
});
