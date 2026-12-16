import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  createEventWriter,
  createQuotaWriter,
  createRollupWriter,
  ensureLocalMachine,
  openLedger,
} from "../ledger/schema.mjs";
import { derivePlanUsageFromLedger } from "../ledger/plan-query.mjs";
import { loadPricingIndex } from "../ledger/pricing.mjs";
import {
  readSharedStatsSettings,
  recordSharedStatsSettings,
  syncSharedSettings,
} from "../ledger/shared-settings.mjs";
import { runLedgerSync } from "../ledger/sync.mjs";
import { readTimeZoneSetting, syncTimeZoneSetting, writeTimeZoneSetting } from "../ledger/time-zone.mjs";
import { createWebdavTransport, createFolderTransport, parsePropfindEntries, parsePropfindFiles } from "../ledger/transport.mjs";
import { loadStore, saveStore } from "../stats/core/store.mjs";
import { defaultConfig } from "../stats/core/config.mjs";

describe("webdav-sync v2", () => {
  it("syncs monthly shards idempotently across machines with zero echo and frozen historical months", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-sync-v2-"));
    try {
      const remoteDir = path.join(dir, "remote");
      const transport = createFolderTransport(remoteDir);

      const dbA = openLedger(path.join(dir, "a.db"));
      const localA = ensureLocalMachine(dbA, { machineId: "m_aaaa1111", displayName: "mac-a" });
      const wA = createEventWriter(dbA);
      wA.upsert({
        eventId: "claude:msg_a_nov",
        machineId: localA.machineId,
        tsMs: Date.UTC(2026, 10, 15, 10, 0, 0),
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        sessionId: "sess-a1",
        project: "/code/app",
        inputTokens: 1000,
        outputTokens: 500,
        costUsd: 1.25,
        costSource: "pricing",
        source: "native",
      });
      wA.upsert({
        eventId: "claude:msg_a_dec",
        machineId: localA.machineId,
        tsMs: Date.UTC(2026, 11, 5, 12, 0, 0),
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        sessionId: "sess-a2",
        project: "/code/app",
        inputTokens: 2000,
        outputTokens: 400,
        costUsd: 2.0,
        costSource: "pricing",
        source: "native",
      });
      createRollupWriter(dbA).upsert({
        rollupId: "ccr:a1",
        machineId: localA.machineId,
        date: "2026-10-01",
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        requestCount: 3,
        inputTokens: 5000,
        outputTokens: 2000,
        costUsd: 4.5,
        source: "ccswitch",
      });

      const dbB = openLedger(path.join(dir, "b.db"));
      const localB = ensureLocalMachine(dbB, { machineId: "m_bbbb2222", displayName: "win-b" });
      createEventWriter(dbB).upsert({
        eventId: "codex:resp_b1",
        machineId: localB.machineId,
        tsMs: Date.UTC(2026, 11, 6, 8, 0, 0),
        harness: "codex",
        provider: "openai",
        model: "gpt-6.2-sol",
        sessionId: "sess-b1",
        project: "C:\\work\\repo",
        inputTokens: 3000,
        outputTokens: 800,
        costUsd: 2.1,
        costSource: "pricing",
        source: "native",
      });

      // 1. A pushes 2 monthly shards + rollups; B pushes 1 monthly shard and pulls A's 2 shards + rollups.
      const sA1 = await runLedgerSync(dbA, transport, { displayName: "mac-a" });
      assert.equal(sA1.ok, true);
      assert.equal(sA1.pushedShards, 2);
      assert.equal(sA1.pulledShards, 0);

      const sB1 = await runLedgerSync(dbB, transport, { displayName: "win-b" });
      assert.equal(sB1.ok, true);
      assert.equal(sB1.pushedShards, 1);
      assert.equal(sB1.pulledShards, 2);
      assert.equal(sB1.insertedCalls, 2);
      assert.equal(sB1.mergedRollups, 1);

      // 2. A syncs again: pushes 0 shards (unchanged!), pulls B's 1 shard.
      const sA2 = await runLedgerSync(dbA, transport, { displayName: "mac-a" });
      assert.equal(sA2.pushedShards, 0);
      assert.equal(sA2.pulledShards, 1);
      assert.equal(sA2.insertedCalls, 1);

      // 3. No-op sync on both: 0 shards pushed, 0 shards pulled, zero echo!
      const sB2 = await runLedgerSync(dbB, transport, { displayName: "win-b" });
      assert.equal(sB2.pushedShards, 0);
      assert.equal(sB2.pulledShards, 0);
      assert.equal(sB2.insertedCalls, 0);

      // 4. Add a new event in 2026-12 on A -> ONLY 2026-12 is pushed (2026-11 remains frozen!).
      wA.upsert({
        eventId: "claude:msg_a_dec2",
        machineId: localA.machineId,
        tsMs: Date.UTC(2026, 11, 6, 14, 0, 0),
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        sessionId: "sess-a2",
        project: "/code/app",
        inputTokens: 500,
        outputTokens: 100,
        costUsd: 0.5,
        costSource: "pricing",
        source: "native",
      });
      const sA3 = await runLedgerSync(dbA, transport, { displayName: "mac-a" });
      assert.equal(sA3.pushedShards, 1);
      assert.equal(sA3.pulledShards, 0);

      const sB3 = await runLedgerSync(dbB, transport, { displayName: "win-b" });
      assert.equal(sB3.pushedShards, 0);
      assert.equal(sB3.pulledShards, 1);
      assert.equal(sB3.insertedCalls, 1);

      // Both A and B converge on exact same total events (4) and rollups (1).
      const totA = dbA.prepare("SELECT COUNT(*) AS n, SUM(input_tokens) AS inp FROM usage_events").get();
      const totB = dbB.prepare("SELECT COUNT(*) AS n, SUM(input_tokens) AS inp FROM usage_events").get();
      assert.deepEqual({ ...totA }, { n: 4, inp: 6500 });
      assert.deepEqual({ ...totB }, { n: 4, inp: 6500 });

      // 5. Renaming A propagates to B without duplicating machines or splitting history!
      const sARename = await runLedgerSync(dbA, transport, { displayName: "mac-studio-renamed" });
      assert.equal(sARename.pushedShards, 0);
      await runLedgerSync(dbB, transport, { displayName: "win-b" });
      const machinesOnB = dbB.prepare("SELECT machine_id, display_name FROM machines ORDER BY is_local DESC").all();
      assert.deepEqual(machinesOnB.map((m) => [m.machine_id, m.display_name]), [
        ["m_bbbb2222", "win-b"],
        ["m_aaaa1111", "mac-studio-renamed"],
      ]);

      dbA.close();
      dbB.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("monotonic guard rehydrates a wiped machine instead of clobbering cloud history", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-sync-guard-"));
    try {
      const transport = createFolderTransport(path.join(dir, "remote"));

      // Original machine pushes events + rollups.
      const db1 = openLedger(path.join(dir, "orig.db"));
      const m1 = ensureLocalMachine(db1, { machineId: "m_persist01", displayName: "my-mac" });
      createEventWriter(db1).upsert({
        eventId: "claude:msg_keep",
        machineId: m1.machineId,
        tsMs: Date.UTC(2026, 11, 2, 10, 0, 0),
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        sessionId: "s1",
        inputTokens: 4000,
        outputTokens: 1000,
        costUsd: 3.5,
        source: "native",
      });
      createRollupWriter(db1).upsert({
        rollupId: "ccr:keep",
        machineId: m1.machineId,
        date: "2026-09-15",
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        requestCount: 10,
        inputTokens: 9000,
        outputTokens: 3000,
        costUsd: 8.0,
        source: "ccswitch",
      });
      await runLedgerSync(db1, transport, { machineId: "m_persist01", displayName: "my-mac" });
      db1.close();

      // Simulate wiped/reinstalled disk reusing the same machineId with an empty local DB.
      const dbWiped = openLedger(path.join(dir, "wiped.db"));
      const res = await runLedgerSync(dbWiped, transport, { machineId: "m_persist01", displayName: "my-mac" });
      assert.equal(res.ok, true);
      assert.equal(res.rehydratedEvents, 1);
      assert.equal(res.rehydratedRollups, 1);
      assert.equal(res.pushedShards, 0);

      const ev = dbWiped.prepare("SELECT event_id, input_tokens, source FROM usage_events").all();
      assert.equal(ev.length, 1);
      assert.equal(ev[0].event_id, "claude:msg_keep");
      assert.equal(ev[0].input_tokens, 4000);
      assert.equal(ev[0].source, "native");

      const ru = dbWiped.prepare("SELECT rollup_id, input_tokens FROM usage_rollups").all();
      assert.equal(ru.length, 1);
      assert.equal(ru[0].input_tokens, 9000);
      dbWiped.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("imports legacy v1 peer read-only and retires it once the peer upgrades to v2", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-sync-v1-compat-"));
    try {
      const transport = createFolderTransport(path.join(dir, "remote"));

      // Place a legacy v1 file for `win-old` at remote root.
      const legacyPayload = {
        version: 1,
        machine: "win-old",
        updatedAt: Date.now(),
        calls: [{
          request_id: "req-v1-1",
          app_type: "codex",
          model: "gpt-6.2-sol",
          session_id: "s-v1",
          created_at: Math.floor(Date.UTC(2026, 11, 4, 12, 0, 0) / 1000),
          input_token_semantics: 1,
          input_tokens: 1500,
          output_tokens: 300,
          cache_read_tokens: 500,
          cache_creation_tokens: 0,
          total_cost_usd: "0.95",
        }],
        rollups: [],
      };
      await transport.putBuffer("win-old.json.gz", gzipSync(Buffer.from(JSON.stringify(legacyPayload))));

      const dbMac = openLedger(path.join(dir, "mac.db"));
      const s1 = await runLedgerSync(dbMac, transport, { machineId: "m_mac0001", displayName: "mac-main" });
      assert.equal(s1.insertedCalls, 1);
      assert.equal(dbMac.prepare("SELECT COUNT(*) AS n FROM usage_events").get().n, 1);

      // Now `win-old` upgrades to v2 and syncs under its own immutable machineId.
      const dbWin = openLedger(path.join(dir, "win.db"));
      const mWin = ensureLocalMachine(dbWin, { machineId: "m_win0002", displayName: "win-old" });
      createEventWriter(dbWin).upsert({
        eventId: "codex:resp_v2_1",
        machineId: mWin.machineId,
        tsMs: Date.UTC(2026, 11, 4, 12, 0, 0),
        harness: "codex",
        provider: "openai",
        model: "gpt-6.2-sol",
        sessionId: "s-v1",
        inputTokens: 1000,
        outputTokens: 300,
        cacheReadTokens: 500,
        costUsd: 0.95,
        source: "native",
      });
      await runLedgerSync(dbWin, transport, { machineId: "m_win0002", displayName: "win-old" });
      dbWin.close();

      // Mac syncs again: legacy v1 peer is cleanly retired and replaced by v2 without double counting!
      await runLedgerSync(dbMac, transport, { machineId: "m_mac0001", displayName: "mac-main" });
      const rows = dbMac.prepare("SELECT machine_id, input_tokens FROM usage_events").all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].machine_id, "m_win0002");
      assert.equal(rows[0].input_tokens, 1000);
      dbMac.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles WebDAV HTTP methods (MKCOL, PUT, GET, PROPFIND, 404, 401)", async () => {
    const store = new Map();
    const dirs = new Set(["/webdav/tokens"]);
    const calls = [];
    const mockFetch = async (url, init = {}) => {
      const u = new URL(url);
      const p = u.pathname.replace(/\/+$/, "") || "/";
      calls.push({ method: init.method, path: p, auth: init.headers?.authorization });
      if (init.headers?.authorization !== `Basic ${Buffer.from("alice:pw").toString("base64")}`) {
        return { ok: false, status: 401, text: async () => "Unauthorized" };
      }
      if (init.method === "MKCOL") {
        dirs.add(p);
        return { ok: true, status: 201, text: async () => "" };
      }
      if (init.method === "PUT") {
        store.set(p, Buffer.from(init.body));
        return { ok: true, status: 201, text: async () => "" };
      }
      if (init.method === "GET") {
        if (!store.has(p)) return { ok: false, status: 404, text: async () => "Not found" };
        const buf = store.get(p);
        return { ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
      }
      if (init.method === "PROPFIND") {
        const children = [];
        for (const d of dirs) {
          if (d !== p && d.startsWith(`${p}/`) && !d.slice(p.length + 1).includes("/")) {
            children.push(`<D:response><D:href>${d}/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>`);
          }
        }
        for (const k of store.keys()) {
          if (k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes("/")) {
            children.push(`<D:response><D:href>${k}</D:href></D:response>`);
          }
        }
        return {
          ok: true,
          status: 207,
          text: async () => `<D:multistatus xmlns:D="DAV:"><D:response><D:href>${p}/</D:href></D:response>${children.join("")}</D:multistatus>`,
        };
      }
      return { ok: false, status: 405, text: async () => "" };
    };

    const transport = createWebdavTransport({
      url: "https://example.com/webdav/tokens/",
      username: "alice",
      password: "pw",
      fetchImpl: mockFetch,
    });
    assert.equal(await transport.getBuffer("v2/machines/m_1/manifest.json"), null);
    await transport.putBuffer("v2/machines/m_1/manifest.json", Buffer.from('{"ok":true}'), "application/json");
    const got = await transport.getBuffer("v2/machines/m_1/manifest.json");
    assert.equal(got.toString("utf8"), '{"ok":true}');
    const listed = await transport.listDir("v2/machines");
    assert.deepEqual(listed, [{ name: "m_1", isDir: true }]);

    const bad = createWebdavTransport({ url: "https://example.com/webdav/tokens", username: "wrong", password: "x", fetchImpl: mockFetch });
    await assert.rejects(() => bad.getBuffer("v2/machines/m_1/manifest.json"), /auth failed \(401\)/);

    // Retries transient 521/5xx errors automatically.
    let attempts = 0;
    const flaky = createWebdavTransport({
      url: "https://example.com/webdav/tokens",
      username: "alice",
      password: "pw",
      retries: 2,
      retryDelayMs: 1,
      fetchImpl: async (url, init) => {
        attempts += 1;
        if (attempts < 3) return { ok: false, status: 521, text: async () => "" };
        return mockFetch(url, init);
      },
    });
    const recovered = await flaky.getBuffer("v2/machines/m_1/manifest.json");
    assert.equal(attempts, 3);
    assert.equal(recovered.toString("utf8"), '{"ok":true}');
  });

  it("parses .json.gz entries and subdirectories from WebDAV PROPFIND XML", () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response><D:href>/webdav/herdr-usage/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
        <D:response><D:href>/webdav/herdr-usage/mac-a.json.gz</D:href></D:response>
        <D:response><href>https://example.com/webdav/herdr-usage/mac-b.json.gz</href></D:response>
        <D:response><D:href>/webdav/herdr-usage/v2/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
        <D:response><D:href>/webdav/herdr-usage/notes.txt</D:href></D:response>
      </D:multistatus>`;
    assert.deepEqual(parsePropfindFiles(xml), ["mac-a.json.gz", "mac-b.json.gz"]);
    const entries = parsePropfindEntries(xml, "/webdav/herdr-usage/");
    assert.deepEqual(entries, [
      { name: "mac-a.json.gz", isDir: false },
      { name: "mac-b.json.gz", isDir: false },
      { name: "notes.txt", isDir: false },
      { name: "v2", isDir: true },
    ]);
  });
});

it("drops cached data for a peer deleted remotely after a complete directory listing", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-sync-removed-"));
  const local = openLedger(path.join(dir, "a.db"));
  const peer = openLedger(path.join(dir, "b.db"));
  try {
    const remoteDir = path.join(dir, "remote");
    const transport = createFolderTransport(remoteDir);
    const peerId = "m_peer123";
    const localId = "m_local123";
    createEventWriter(peer).upsert({
      eventId: "codex:peer",
      machineId: peerId,
      tsMs: Date.UTC(2026, 11, 9),
      harness: "codex",
      inputTokens: 50,
      source: "native",
    });
    await runLedgerSync(peer, transport, { machineId: peerId, displayName: "Old ThinkPad" });
    const first = await runLedgerSync(local, transport, { machineId: localId, displayName: "Mac" });
    assert.deepEqual(first.machines, ["Mac", "Old-ThinkPad"]);

    const partial = { ...transport, listDir: async (path) => path === "v2/machines" ? [] : transport.listDir(path) };
    assert.deepEqual((await runLedgerSync(local, partial)).machines, first.machines);

    rmSync(path.join(remoteDir, "v2", "machines", peerId), { recursive: true });
    const after = await runLedgerSync(local, transport);
    assert.deepEqual(after.machines, ["Mac"]);
    assert.equal(after.removedPeers, 1);
    assert.equal(local.prepare("SELECT count(*) AS n FROM usage_events WHERE machine_id = ?").get(peerId).n, 0);
    assert.equal(local.prepare("SELECT count(*) AS n FROM sync_shards WHERE machine_id = ?").get(peerId).n, 0);
    assert.equal(local.prepare("SELECT count(*) AS n FROM quota_snapshots WHERE machine_id = ?").get(peerId).n, 0);
  } finally {
    local.close();
    peer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("webdav-sync v2 quotas, manual marks, pricing, and shared settings", () => {
  it("syncs reset-split quota cycles across machines, propagates phantom healing, and rehydrates wiped DBs", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-sync-quotas-"));
    try {
      const transport = createFolderTransport(path.join(dir, "remote"));
      const dbA = openLedger(path.join(dir, "a.db"));
      const dbB = openLedger(path.join(dir, "b.db"));
      const localA = ensureLocalMachine(dbA, { machineId: "m_maca0001", displayName: "MacBook-Air" });
      const localB = ensureLocalMachine(dbB, { machineId: "m_winb0002", displayName: "ThinkPad" });

      const t0 = Date.UTC(2026, 11, 14, 10, 0, 0);
      const resets = Date.UTC(2026, 11, 17, 19, 0, 0);
      const H = 3600_000;
      const acc = "claude:alice@proton.me";

      // Machine A records events across 3 reset-split cycles under the SAME reset timestamp.
      const evA = createEventWriter(dbA);
      const pushEv = (id, tsMs) => evA.upsert({
        eventId: id,
        machineId: localA.machineId,
        tsMs,
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        effort: "medium",
        accountId: acc,
        sessionId: `s-${id}`,
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 10_000,
        costUsd: 0.2,
        source: "native",
      });
      pushEv("c1", t0 - H);
      pushEv("c2", t0 + H + 30 * 60_000);
      pushEv("c3", t0 + 3 * H + 30 * 60_000);

      const qA = createQuotaWriter(dbA);
      const snap = (obs, pct) => ({
        accountId: acc,
        harness: "claude",
        poolId: "default",
        windowKind: "7d",
        windowId: "weekly_all",
        durationSec: 7 * 86400,
        resetsAtMs: resets,
        observedAtMs: obs,
        usedPercent: pct,
        plan: "pro",
        source: "live",
        machineId: localA.machineId,
      });
      qA.record(snap(t0, 42));
      qA.record(snap(t0 + H, 42));
      qA.record(snap(t0 + 2 * H, 13)); // Reset 1 -> splits at t0 + H
      qA.record(snap(t0 + 3 * H, 25));
      qA.record(snap(t0 + 4 * H, 2)); // Reset 2 -> splits at t0 + 3*H

      // Machine B also recorded one unsplit local poll before syncing.
      const qB = createQuotaWriter(dbB);
      qB.record({ ...snap(t0 + 5 * H, 4), machineId: localB.machineId });

      const sA1 = await runLedgerSync(dbA, transport, { machineId: localA.machineId, displayName: "MacBook-Air" });
      assert.equal(sA1.ok, true);
      assert.equal(sA1.pushedQuotas, 3);

      const sB1 = await runLedgerSync(dbB, transport, { machineId: localB.machineId, displayName: "ThinkPad" });
      assert.equal(sB1.ok, true);
      assert.equal(sB1.mergedQuotas, 3);
      assert.equal(sB1.pulledQuotaPeers, 1);
      assert.equal(sB1.pushedQuotas, 1);

      // Machine B now sees ALL 3 split cycles with exact boundaries and peaks!
      const planB = derivePlanUsageFromLedger(dbB, { persistLive: false, nowMs: t0 + 6 * H });
      const claudeB = planB.accounts.find((a) => a.id === acc);
      assert.ok(claudeB);
      const winsB = claudeB.pools.default.windows7d;
      assert.equal(winsB.length, 3, "ThinkPad must see all 3 reset-split cycles synced from MacBook-Air");
      assert.equal(winsB[0].peakPercent, 4, "latest open cycle merges ThinkPad's 4% poll");
      assert.equal(winsB[0].startMs, t0 + 3 * H);
      assert.equal(winsB[1].peakPercent, 25);
      assert.equal(winsB[1].startMs, t0 + H);
      assert.equal(winsB[1].endMs, t0 + 3 * H);
      assert.equal(winsB[2].peakPercent, 42);
      assert.equal(winsB[2].endMs, t0 + H);

      // Local polls on Machine B must never mutate Machine A's `sync:` rows.
      qB.record({ ...snap(t0 + 6 * H, 9), machineId: localB.machineId });
      const syncedRowsOnB = dbB.prepare("SELECT snapshot_id, used_percent FROM quota_snapshots WHERE snapshot_id LIKE 'sync:%'").all();
      assert.equal(syncedRowsOnB.length, 3);
      assert.ok(syncedRowsOnB.every((r) => r.used_percent !== 9));

      // Second no-op sync on A pulls B's updated 9% reading and does NOT echo A's quotas.
      const sA2 = await runLedgerSync(dbA, transport, { machineId: localA.machineId, displayName: "MacBook-Air" });
      assert.equal(sA2.pushedQuotas, 0);
      assert.equal(sA2.mergedQuotas, 1);
      const sA3 = await runLedgerSync(dbA, transport, { machineId: localA.machineId, displayName: "MacBook-Air" });
      assert.equal(sA3.pushedQuotas, 0);
      assert.equal(sA3.mergedQuotas, 0);

      // Healing/deleting a phantom row on an intact DB propagates removal to peers (no resurrection).
      dbA.prepare(`
        INSERT INTO quota_snapshots (
          snapshot_id, account_id, harness, pool_id, window_kind, window_id,
          duration_sec, resets_at_ms, observed_at_ms, used_percent, latest_percent,
          exhausted, plan, source, machine_id, started_at_ms, ended_at_ms
        ) VALUES ('phantom-1', ?, 'claude', 'default', '7d', 'weekly_all', 604800, ?, ?, 0, 0, 0, 'pro', 'live', ?, 0, 0)
      `).run(acc, resets + 7 * 86400_000, t0 + 7 * H, localA.machineId);
      await runLedgerSync(dbA, transport, { machineId: localA.machineId, displayName: "MacBook-Air" });
      await runLedgerSync(dbB, transport, { machineId: localB.machineId, displayName: "ThinkPad" });
      assert.equal(dbB.prepare("SELECT COUNT(*) AS n FROM quota_snapshots WHERE snapshot_id = 'sync:m_maca0001:phantom-1'").get().n, 1);

      // Now delete phantom on A -> next sync removes it from remote and from B without rehydrating it on A!
      dbA.prepare("DELETE FROM quota_snapshots WHERE snapshot_id = 'phantom-1'").run();
      const sAHeal = await runLedgerSync(dbA, transport, { machineId: localA.machineId, displayName: "MacBook-Air" });
      assert.equal(sAHeal.rehydratedQuotas, 0);
      assert.equal(sAHeal.pushedQuotas, 3);
      await runLedgerSync(dbB, transport, { machineId: localB.machineId, displayName: "ThinkPad" });
      assert.equal(dbB.prepare("SELECT COUNT(*) AS n FROM quota_snapshots WHERE snapshot_id = 'sync:m_maca0001:phantom-1'").get().n, 0);

      // Wiped Machine A rehydrates its 3 local quota snapshots from cloud backup!
      const dbAWiped = openLedger(path.join(dir, "a-wiped.db"));
      const sRehydrate = await runLedgerSync(dbAWiped, transport, { machineId: localA.machineId, displayName: "MacBook-Air" });
      assert.equal(sRehydrate.rehydratedQuotas, 3);
      assert.equal(dbAWiped.prepare("SELECT COUNT(*) AS n FROM quota_snapshots WHERE snapshot_id NOT LIKE 'sync:%'").get().n, 3);

      dbA.close();
      dbB.close();
      dbAWiped.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("syncs manual exhausted marks and unmark tombstones via LWW across machines", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-sync-marks-"));
    try {
      const transport = createFolderTransport(path.join(dir, "remote"));
      const dbA = openLedger(path.join(dir, "a.db"));
      const dbB = openLedger(path.join(dir, "b.db"));
      ensureLocalMachine(dbA, { machineId: "m_marka01", displayName: "Mac" });
      ensureLocalMachine(dbB, { machineId: "m_markb02", displayName: "Win" });

      const endMs = Date.UTC(2026, 11, 10, 0, 0, 0);
      const spec = {
        accountId: "agy:bob@gmail.com",
        harness: "antigravity",
        poolId: "gemini",
        windowKind: "7d",
        resetsAtMs: endMs,
      };

      // Mark exhausted on A -> syncs to B.
      createQuotaWriter(dbA).setManualExhausted({ ...spec, exhausted: true, machineId: "m_marka01", updatedMs: 1000 });
      const sA1 = await runLedgerSync(dbA, transport, { machineId: "m_marka01", displayName: "Mac" });
      assert.equal(sA1.manualMarksPushed, true);

      const sB1 = await runLedgerSync(dbB, transport, { machineId: "m_markb02", displayName: "Win" });
      assert.equal(sB1.manualMarksChanged, true);
      assert.equal(dbB.prepare("SELECT COUNT(*) AS n FROM quota_snapshots WHERE source = 'manual'").get().n, 1);

      // Unmark on B (newer timestamp) -> removes from A on next sync without resurrection!
      createQuotaWriter(dbB).setManualExhausted({ ...spec, exhausted: false, machineId: "m_markb02", updatedMs: 2000 });
      const sB2 = await runLedgerSync(dbB, transport, { machineId: "m_markb02", displayName: "Win" });
      assert.equal(sB2.manualMarksPushed, true);

      const sA2 = await runLedgerSync(dbA, transport, { machineId: "m_marka01", displayName: "Mac" });
      assert.equal(sA2.manualMarksChanged, true);
      assert.equal(dbA.prepare("SELECT COUNT(*) AS n FROM quota_snapshots WHERE source = 'manual'").get().n, 0);

      // Subsequent syncs are pure no-ops.
      const sB3 = await runLedgerSync(dbB, transport, { machineId: "m_markb02", displayName: "Win" });
      assert.equal(sB3.manualMarksChanged, false);
      assert.equal(sB3.manualMarksPushed, false);

      dbA.close();
      dbB.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("syncs non-builtin model pricing with user > ccswitch > builtin priority and zero ping-pong", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-sync-pricing-"));
    try {
      const transport = createFolderTransport(path.join(dir, "remote"));
      const dbA = openLedger(path.join(dir, "a.db"));
      const dbB = openLedger(path.join(dir, "b.db"));
      ensureLocalMachine(dbA, { machineId: "m_prica01", displayName: "Mac" });
      ensureLocalMachine(dbB, { machineId: "m_pricb02", displayName: "Win" });

      dbA.prepare(`
        INSERT OR REPLACE INTO model_pricing
          (model_id, display_name, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, source, updated_ms)
        VALUES ('custom-new-model', 'Custom New', 4.0, 20.0, 0.4, 5.0, 'ccswitch', 1000)
      `).run();

      const sA1 = await runLedgerSync(dbA, transport, { machineId: "m_prica01", displayName: "Mac" });
      assert.equal(sA1.pricingPushed, true);

      // Machine B has no CC Switch -> inherits pricing from cloud!
      const sB1 = await runLedgerSync(dbB, transport, { machineId: "m_pricb02", displayName: "Win" });
      assert.equal(sB1.pricingUpdated, 1);
      assert.equal(sB1.pricingPushed, false);
      assert.deepEqual(loadPricingIndex(dbB).lookup("custom-new-model"), {
        input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5,
      });

      // User override on B beats ccswitch on A even with an earlier timestamp.
      dbB.prepare(`
        INSERT OR REPLACE INTO model_pricing
          (model_id, display_name, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, source, updated_ms)
        VALUES ('custom-new-model', 'Custom User', 6.0, 30.0, 0.6, 7.5, 'user', 500)
      `).run();
      const sB2 = await runLedgerSync(dbB, transport, { machineId: "m_pricb02", displayName: "Win" });
      assert.equal(sB2.pricingPushed, true);

      const sA2 = await runLedgerSync(dbA, transport, { machineId: "m_prica01", displayName: "Mac" });
      assert.equal(sA2.pricingUpdated, 1);
      assert.equal(sA2.pricingPushed, false);
      assert.deepEqual(loadPricingIndex(dbA).lookup("custom-new-model"), {
        input: 6, output: 30, cacheRead: 0.6, cacheWrite: 7.5,
      });

      dbA.close();
      dbB.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("syncs shared analytics settings (timeZone, weekStartsOn, includeCache, palette) while preserving local sources", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-sync-settings-"));
    try {
      const transport = createFolderTransport(path.join(dir, "remote"));
      const dirA = path.join(dir, "mac");
      const dirB = path.join(dir, "win");
      const storeA = path.join(dirA, "stats.json");
      const storeB = path.join(dirB, "stats.json");

      // Mac configures custom weekStartsOn=1, includeCache=false, palette="green", timeZone="Asia/Shanghai", and macOS roots.
      const cfgA = {
        ...defaultConfig(),
        weekStartsOn: 1,
        includeCache: false,
        palette: "green",
        sources: [{ id: "claude", label: "Claude", adapter: "claude", enabled: true, roots: ["/Users/mac/.claude/projects"] }],
      };
      const loadedA = await loadStore(storeA);
      loadedA.store.config = cfgA;
      await saveStore(storeA, loadedA.store, { status: "complete", completed: true });
      recordSharedStatsSettings(dirA, defaultConfig(), cfgA, 1000, { storePath: storeA });
      writeTimeZoneSetting(dirA, { timeZone: "Asia/Shanghai", updatedMs: 1000 });

      // Win has its own Windows source paths and default analytics settings.
      const cfgB = {
        ...defaultConfig(),
        sources: [{ id: "claude", label: "Claude", adapter: "claude", enabled: true, roots: ["C:/Users/win/.claude/projects"] }],
      };
      const loadedB = await loadStore(storeB);
      loadedB.store.config = cfgB;
      await saveStore(storeB, loadedB.store, { status: "complete", completed: true });

      const pushA = await syncSharedSettings(transport, dirA, { storePath: storeA });
      assert.equal(pushA.pushed, true);

      const pullB = await syncSharedSettings(transport, dirB, { storePath: storeB });
      assert.equal(pullB.settingsChanged, true);
      assert.equal(pullB.timeZoneChanged, true);
      assert.equal(readTimeZoneSetting(dirB).timeZone, "Asia/Shanghai");
      const afterB = await loadStore(storeB);
      assert.equal(afterB.store.config.weekStartsOn, 1);
      assert.equal(afterB.store.config.includeCache, false);
      assert.equal(afterB.store.config.palette, "green");
      assert.deepEqual(afterB.store.config.sources[0].roots, ["C:/Users/win/.claude/projects"], "local sources must remain untouched");

      // Legacy peer calling `syncTimeZoneSetting` preserves the new shared fields in `v2/settings.json`.
      writeTimeZoneSetting(dirB, { timeZone: "UTC", updatedMs: 2000 });
      await syncTimeZoneSetting(transport, dirB);
      const pullA = await syncSharedSettings(transport, dirA, { storePath: storeA });
      assert.equal(pullA.timeZoneChanged, true);
      assert.equal(pullA.settingsChanged, false);
      assert.equal(readTimeZoneSetting(dirA).timeZone, "UTC");
      assert.equal(readSharedStatsSettings(dirA, { storePath: storeA }).palette.value, "green");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves unqualified account IDs on export so peers attribute snapshots and events accurately", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-sync-acc-"));
    try {
      const transport = createFolderTransport(path.join(dir, "remote"));
      const dbA = openLedger(path.join(dir, "a.db"));
      const dbB = openLedger(path.join(dir, "b.db"));
      ensureLocalMachine(dbA, { machineId: "m_acca001", displayName: "Mac" });
      ensureLocalMachine(dbB, { machineId: "m_accb002", displayName: "Win" });

      const ts = Date.UTC(2026, 11, 14, 10, 0, 0);
      createEventWriter(dbA).upsert({
        eventId: "ccswitch:legacy-1",
        machineId: "m_acca001",
        tsMs: ts,
        harness: "antigravity",
        provider: "google",
        model: "gemini-4-neon",
        sessionId: "conv-1",
        inputTokens: 1000,
        outputTokens: 200,
        costUsd: 0.1,
        source: "ccswitch",
        accountId: "",
      });
      createQuotaWriter(dbA).record({
        accountId: "agy",
        harness: "antigravity",
        poolId: "gemini",
        windowKind: "7d",
        windowId: "gemini-weekly",
        durationSec: 7 * 86400,
        resetsAtMs: ts + 5 * 86400_000,
        observedAtMs: ts,
        usedPercent: 60,
        source: "live",
        machineId: "m_acca001",
      });

      const resolverA = {
        resolveClaudeAccount: () => "claude:mac@example.com",
        resolveCodexAccount: () => "codex:mac@example.com",
        resolveAgyAccount: () => "agy:account-one@gmail.com",
        resolveSnapshotAccount: (id) => (id === "agy" ? "agy:account-one@gmail.com" : id),
      };

      await runLedgerSync(dbA, transport, { machineId: "m_acca001", displayName: "Mac", resolver: resolverA });
      await runLedgerSync(dbB, transport, { machineId: "m_accb002", displayName: "Win" });

      const evOnB = dbB.prepare("SELECT account_id FROM usage_events WHERE machine_id = 'm_acca001'").get();
      const qOnB = dbB.prepare("SELECT account_id FROM quota_snapshots WHERE machine_id = 'm_acca001'").get();
      assert.equal(evOnB.account_id, "agy:account-one@gmail.com");
      assert.equal(qOnB.account_id, "agy:account-one@gmail.com");

      dbA.close();
      dbB.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
