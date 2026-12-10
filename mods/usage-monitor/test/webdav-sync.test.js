import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createEventWriter, createRollupWriter, ensureLocalMachine, openLedger } from "../ledger/schema.mjs";
import { runLedgerSync } from "../ledger/sync.mjs";
import { createWebdavTransport, createFolderTransport, parsePropfindEntries, parsePropfindFiles } from "../ledger/transport.mjs";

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
  } finally {
    local.close();
    peer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
