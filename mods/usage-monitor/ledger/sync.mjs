// Immutable Monthly Shard Sync v2 for Herdr's standalone SQLite usage ledger.
//
// Properties:
// - Zero writes to ~/.cc-switch/cc-switch.db (ever).
// - Zero echo by construction: each machine writes ONLY to `v2/machines/<selfId>/`
//   and exports ONLY local events (`source != 'sync'`).
// - Monotonic Guard: before pushing, compares against our own remote manifest;
//   if remote holds a month or more events than local (e.g., after OS reinstall),
//   automatically hydrates local ledger first instead of clobbering cloud data.
// - Incremental bandwidth: historical months are frozen; everyday sync transfers
//   only tiny manifests (~500 B) and the current month's shard when changed.
// - Backward-compatible legacy v1 reader: read-only imports v1 `<name>.json.gz`
//   files for machines that have not yet upgraded to v2.
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { freshInputTokens, harnessOfCcSwitch } from "./ccswitch-bridge.mjs";
import { providerOf } from "./pricing.mjs";
import {
  createEventWriter,
  createRollupWriter,
  defaultDataDir,
  ensureLocalMachine,
  getRollupCutoffs,
  listMachines,
  migrateLegacyDataDirIfNeeded,
  openLedger,
  sanitizeMachineId,
  sanitizeMachineName,
  setRollupCutoff,
  syncConfigPathForDir,
  upsertMachine,
} from "./schema.mjs";
import { syncTimeZoneSetting } from "./time-zone.mjs";
import { createWebdavTransport } from "./transport.mjs";

export const SYNC_PROTOCOL_VERSION = 2;

const nonNegInt = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const nonNegFloat = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function legacyCcSwitchSyncConfigPath(home) {
  return path.join(home, ".cc-switch", "usage-sync.json");
}

function normalizeSyncConfig(raw, fallbackMachine) {
  return {
    enabled: raw?.enabled === true,
    url: typeof raw?.url === "string" ? raw.url.trim().replace(/\/+$/, "") : "",
    username: typeof raw?.username === "string" ? raw.username.trim() : "",
    password: typeof raw?.password === "string" ? raw.password : "",
    machine: sanitizeMachineName(raw?.machine || fallbackMachine || os.hostname()),
    machineId: sanitizeMachineId(raw?.machineId) || null,
  };
}

/**
 * Reads Herdr's own sync configuration from `<dataDir>/sync-config.json`.
 * If missing, performs a one-time read-only migration from legacy
 * `~/.cc-switch/usage-sync.json` so existing setups continue seamlessly.
 */
export async function readSyncConfig({ dataDir = defaultDataDir(), home = os.homedir() } = {}) {
  migrateLegacyDataDirIfNeeded(dataDir);
  const cfgFile = syncConfigPathForDir(dataDir);
  try {
    const raw = JSON.parse(await readFile(cfgFile, "utf8"));
    return normalizeSyncConfig(raw);
  } catch {
    // Try one-time read-only import from legacy CC Switch sync config.
    try {
      const legacy = JSON.parse(await readFile(legacyCcSwitchSyncConfigPath(home), "utf8"));
      const migrated = normalizeSyncConfig(legacy);
      await writeSyncConfig(migrated, { dataDir });
      return migrated;
    } catch {
      return normalizeSyncConfig({});
    }
  }
}

export async function writeSyncConfig(cfg, { dataDir = defaultDataDir() } = {}) {
  const clean = normalizeSyncConfig(cfg);
  const cfgFile = syncConfigPathForDir(dataDir);
  await mkdir(path.dirname(cfgFile), { recursive: true });
  const tmp = `${cfgFile}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(clean, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, cfgFile);
  try {
    await chmod(cfgFile, 0o600);
  } catch {
    // Non-POSIX filesystems.
  }
  return clean;
}

// ---------------------------------------------------------------------------
// Canonical shard serialization & deserialization

function serializeEventLine(r) {
  // Strip `sync:<machineId>:` if ever present, keeping canonical per-machine event ID.
  const payload = {
    id: r.event_id,
    ts: r.ts_ms,
    h: r.harness,
    p: r.provider,
    m: r.model,
    s: r.session_id || "",
    proj: r.project || "unknown",
    in: r.input_tokens,
    out: r.output_tokens,
    cr: r.cache_read_tokens,
    cw: r.cache_write_tokens,
    r: r.reasoning_tokens,
    cost: r.cost_usd,
    cs: r.cost_source || "none",
    act: r.active_ms || 0,
    src: r.source || "native",
  };
  if (r.effort) payload.ef = r.effort;
  if (r.account_id) payload.acc = r.account_id;
  if (r.latency_ms > 0) payload.lat = r.latency_ms;
  if (r.first_token_ms > 0) payload.ttft = r.first_token_ms;
  return JSON.stringify(payload);
}

/** Builds deterministic NDJSON + sha256 for one local month shard (`source != 'sync'`). */
export function buildLocalMonthShard(db, machineId, month) {
  const rows = db.prepare(`
    SELECT event_id, ts_ms, harness, provider, model, session_id, project,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           reasoning_tokens, cost_usd, cost_source, active_ms, source, effort, account_id,
           latency_ms, first_token_ms
    FROM usage_events
    WHERE machine_id = ? AND month_utc = ? AND source != 'sync'
    ORDER BY event_id ASC
  `).all(machineId, month);
  const ndjson = rows.map(serializeEventLine).join("\n");
  const sha256 = sha256Hex(ndjson);
  const gzipped = gzipSync(Buffer.from(ndjson, "utf8"), { level: 6 });
  return { month, eventCount: rows.length, sha256, gzipped };
}

export function buildLocalRollupsPayload(db, machineId) {
  const rollups = db.prepare(`
    SELECT rollup_id, date, harness, provider, model, request_count,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           reasoning_tokens, cost_usd, source
    FROM usage_rollups
    WHERE machine_id = ? AND source != 'sync'
    ORDER BY rollup_id ASC
  `).all(machineId);
  if (!rollups.length) return null;
  const cutoffs = Object.fromEntries(
    [...getRollupCutoffs(db, machineId).entries()].sort((a, b) => a[0].localeCompare(b[0])),
  );
  const json = JSON.stringify({
    version: SYNC_PROTOCOL_VERSION,
    machineId,
    cutoffs,
    rollups: rollups.map((r) => ({
      id: r.rollup_id,
      date: r.date,
      h: r.harness,
      p: r.provider,
      m: r.model,
      n: r.request_count,
      in: r.input_tokens,
      out: r.output_tokens,
      cr: r.cache_read_tokens,
      cw: r.cache_write_tokens,
      r: r.reasoning_tokens,
      cost: r.cost_usd,
    })),
  });
  const sha256 = sha256Hex(json);
  const gzipped = gzipSync(Buffer.from(json, "utf8"), { level: 6 });
  return { count: rollups.length, sha256, gzipped };
}

function getLocalMonths(db, machineId) {
  return db.prepare(`
    SELECT month_utc AS month, COUNT(*) AS cnt
    FROM usage_events
    WHERE machine_id = ? AND source != 'sync'
    GROUP BY month_utc
    ORDER BY month_utc ASC
  `).all(machineId);
}

function getRecordedShardHash(db, machineId, shardKey, direction) {
  const row = db.prepare(`
    SELECT content_hash, event_count FROM sync_shards
    WHERE machine_id = ? AND shard_key = ? AND direction = ?
  `).get(machineId, shardKey, direction);
  return row ? { hash: row.content_hash, count: row.event_count } : null;
}

function recordShardHash(db, machineId, shardKey, direction, contentHash, eventCount, nowMs = Date.now()) {
  db.prepare(`
    INSERT INTO sync_shards (machine_id, shard_key, direction, content_hash, event_count, synced_ms)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(machine_id, shard_key, direction) DO UPDATE SET
      content_hash = excluded.content_hash,
      event_count = excluded.event_count,
      synced_ms = excluded.synced_ms
  `).run(machineId, shardKey, direction, contentHash, nonNegInt(eventCount), Math.floor(nowMs));
}

function parseJsonBuffer(buf) {
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * Merges a downloaded NDJSON.gz shard into `ledger.db`.
 * When `isSelfRehydrate` is true, events keep their native event_id and source
 * (rehydrating a wiped/fresh local machine from its own cloud backup).
 * When pulling a remote machine, events are scoped under `sync:<remoteId>:`
 * and marked `source = 'sync'` so they can never echo back out.
 */
export function mergeShardNdjson(db, machineId, ndjsonText, { isSelfRehydrate = false } = {}) {
  const writer = createEventWriter(db);
  const lines = String(ndjsonText ?? "").split("\n").filter(Boolean);
  let inserted = 0;
  let merged = 0;
  const nowMs = Date.now();

  db.exec("BEGIN IMMEDIATE;");
  try {
    for (const line of lines) {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (!ev || typeof ev !== "object" || !ev.id) continue;
      const rawId = String(ev.id);
      const eventId = isSelfRehydrate
        ? rawId
        : (rawId.startsWith(`sync:${machineId}:`) ? rawId : `sync:${machineId}:${rawId}`);
      const res = writer.upsert({
        eventId,
        machineId,
        tsMs: nonNegInt(ev.ts),
        harness: String(ev.h || "unknown"),
        provider: String(ev.p || providerOf(ev.m, ev.h)),
        model: String(ev.m || "unknown"),
        sessionId: String(ev.s || ""),
        project: String(ev.proj || "unknown"),
        inputTokens: nonNegInt(ev.in),
        outputTokens: nonNegInt(ev.out),
        cacheReadTokens: nonNegInt(ev.cr),
        cacheWriteTokens: nonNegInt(ev.cw),
        reasoningTokens: nonNegInt(ev.r),
        costUsd: nonNegFloat(ev.cost),
        costSource: String(ev.cs || (ev.cost > 0 ? "pricing" : "none")),
        activeMs: nonNegInt(ev.act),
        latencyMs: nonNegInt(ev.lat),
        firstTokenMs: nonNegInt(ev.ttft),
        source: isSelfRehydrate ? String(ev.src || "native") : "sync",
        effort: typeof ev.ef === "string" ? ev.ef : "",
        accountId: typeof ev.acc === "string" ? ev.acc : "",
        updatedMs: nowMs,
      });
      if (res.inserted) inserted += 1;
      else if (res.merged) merged += 1;
    }
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
  return { inserted, merged, total: lines.length };
}

export function mergeRollupsPayload(db, machineId, payload, { isSelfRehydrate = false } = {}) {
  if (!payload || !Array.isArray(payload.rollups)) return 0;
  const writer = createRollupWriter(db);
  const nowMs = Date.now();
  let count = 0;
  db.exec("BEGIN IMMEDIATE;");
  try {
    for (const r of payload.rollups) {
      if (!r?.id || !r?.date) continue;
      const rawId = String(r.id);
      const rollupId = isSelfRehydrate
        ? rawId
        : (rawId.startsWith(`sync:${machineId}:`) ? rawId : `sync:${machineId}:${rawId}`);
      const ok = writer.upsert({
        rollupId,
        machineId,
        date: String(r.date),
        harness: String(r.h || "unknown"),
        provider: String(r.p || providerOf(r.m, r.h)),
        model: String(r.m || "unknown"),
        requestCount: nonNegInt(r.n),
        inputTokens: nonNegInt(r.in),
        outputTokens: nonNegInt(r.out),
        cacheReadTokens: nonNegInt(r.cr),
        cacheWriteTokens: nonNegInt(r.cw),
        reasoningTokens: nonNegInt(r.r),
        costUsd: nonNegFloat(r.cost),
        source: isSelfRehydrate ? "ccswitch" : "sync",
        updatedMs: nowMs,
      });
      if (ok) count += 1;
    }
    if (payload.cutoffs && typeof payload.cutoffs === "object") {
      for (const [harness, cutoff] of Object.entries(payload.cutoffs)) {
        if (typeof cutoff === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cutoff)) {
          setRollupCutoff(db, machineId, harness, cutoff);
        }
      }
    }
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Legacy v1 read-only importer (for peers still running old single-file sync)

function removeCachedPeer(db, machineId) {
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.prepare("DELETE FROM usage_events WHERE machine_id = ? AND source = 'sync'").run(machineId);
    db.prepare("DELETE FROM usage_rollups WHERE machine_id = ? AND source = 'sync'").run(machineId);
    db.prepare("DELETE FROM rollup_cutoffs WHERE machine_id = ?").run(machineId);
    db.prepare("DELETE FROM sync_shards WHERE machine_id = ?").run(machineId);
    db.prepare("DELETE FROM machines WHERE machine_id = ? AND is_local = 0").run(machineId);
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

function retireSupersededLegacyMachine(db, displayName) {
  const legacyId = `v1_${sanitizeMachineName(displayName).toLowerCase()}`;
  const existing = db.prepare("SELECT machine_id FROM machines WHERE machine_id = ? AND is_local = 0").get(legacyId);
  if (existing) removeCachedPeer(db, legacyId);
}

function mergeLegacyV1Payload(db, remoteName, payload) {
  const machineId = `v1_${sanitizeMachineName(remoteName).toLowerCase()}`;
  const displayName = sanitizeMachineName(payload?.machine || remoteName);
  upsertMachine(db, {
    machineId,
    displayName,
    platform: "legacy-v1",
    isLocal: false,
    lastSeenMs: nonNegInt(payload?.updatedAt) || Date.now(),
  });
  const evWriter = createEventWriter(db);
  const ruWriter = createRollupWriter(db);
  const nowMs = Date.now();
  let inserted = 0;
  let rollupsMerged = 0;

  db.exec("BEGIN IMMEDIATE;");
  try {
    for (const c of Array.isArray(payload?.calls) ? payload.calls : []) {
      if (!c?.request_id || String(c.request_id).startsWith("sync:")) continue;
      const createdSec = nonNegInt(c.created_at);
      if (createdSec <= 0) continue;
      const harness = harnessOfCcSwitch(c.app_type);
      const model = String(c.pricing_model || c.model || "unknown");
      const inputTokens = freshInputTokens(c.input_tokens, c.cache_read_tokens, c.input_token_semantics);
      const res = evWriter.upsert({
        eventId: `sync:${machineId}:${c.request_id}`,
        machineId,
        tsMs: createdSec * 1000,
        harness,
        provider: providerOf(model, harness),
        model,
        sessionId: String(c.session_id || "ccswitch-proxy"),
        project: "unknown",
        inputTokens,
        outputTokens: nonNegInt(c.output_tokens),
        cacheReadTokens: nonNegInt(c.cache_read_tokens),
        cacheWriteTokens: nonNegInt(c.cache_creation_tokens),
        reasoningTokens: 0,
        costUsd: nonNegFloat(c.total_cost_usd),
        costSource: nonNegFloat(c.total_cost_usd) > 0 ? "ccswitch" : "none",
        source: "sync",
        updatedMs: nowMs,
      });
      if (res.inserted) inserted += 1;
    }
    for (const r of Array.isArray(payload?.rollups) ? payload.rollups : []) {
      if (!r?.date || !r?.provider_id || String(r.provider_id).startsWith("sync:")) continue;
      const harness = harnessOfCcSwitch(r.app_type);
      const model = String(r.pricing_model || r.model || "unknown");
      const inputTokens = freshInputTokens(r.input_tokens, r.cache_read_tokens, r.input_token_semantics);
      const rid = createHash("sha256")
        .update([machineId, r.date, r.app_type, r.provider_id, model].join("\u0000"))
        .digest("hex")
        .slice(0, 24);
      const ok = ruWriter.upsert({
        rollupId: `sync:${machineId}:v1r:${rid}`,
        machineId,
        date: String(r.date),
        harness,
        provider: providerOf(model, harness),
        model,
        requestCount: nonNegInt(r.request_count),
        inputTokens,
        outputTokens: nonNegInt(r.output_tokens),
        cacheReadTokens: nonNegInt(r.cache_read_tokens),
        cacheWriteTokens: nonNegInt(r.cache_creation_tokens),
        reasoningTokens: 0,
        costUsd: nonNegFloat(r.total_cost_usd),
        source: "sync",
        updatedMs: nowMs,
      });
      if (ok) rollupsMerged += 1;
    }
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
  return { machineId, displayName, inserted, rollupsMerged };
}

// ---------------------------------------------------------------------------
// Main v2 Sync Orchestrator

export async function runLedgerSync(db, transport, {
  displayName = null,
  machineId = null,
  platform = process.platform,
  includeLegacyV1 = true,
} = {}) {
  const local = ensureLocalMachine(db, { machineId, displayName, platform });
  const selfId = local.machineId;
  const selfPrefix = `v2/machines/${selfId}`;
  const nowMs = Date.now();

  await transport.ensureDir(`${selfPrefix}/shards`);

  // 1. Read our own remote manifest first (Monotonic Guard against local wipe/reinstall).
  const remoteSelfManifest = parseJsonBuffer(await transport.getBuffer(`${selfPrefix}/manifest.json`));
  let rehydratedEvents = 0;
  let rehydratedRollups = 0;

  if (remoteSelfManifest?.version === SYNC_PROTOCOL_VERSION && remoteSelfManifest.shards) {
    const localCountByMonth = new Map(getLocalMonths(db, selfId).map((m) => [m.month, m.cnt]));
    for (const [month, meta] of Object.entries(remoteSelfManifest.shards)) {
      if (!/^\d{4}-\d{2}$/.test(month)) continue;
      const localCount = localCountByMonth.get(month) ?? 0;
      const remoteCount = nonNegInt(meta?.eventCount);
      if (remoteCount > localCount) {
        const buf = await transport.getBuffer(`${selfPrefix}/shards/${month}.jsonl.gz`);
        if (buf) {
          const text = gunzipSync(buf).toString("utf8");
          if (!meta.sha256 || sha256Hex(text) === meta.sha256) {
            const res = mergeShardNdjson(db, selfId, text, { isSelfRehydrate: true });
            rehydratedEvents += res.inserted;
          }
        }
      }
    }
    if (remoteSelfManifest.rollups?.count > 0) {
      const localRollupCount = db.prepare(
        "SELECT COUNT(*) AS cnt FROM usage_rollups WHERE machine_id = ? AND source != 'sync'",
      ).get(selfId)?.cnt ?? 0;
      if (remoteSelfManifest.rollups.count > localRollupCount) {
        const buf = await transport.getBuffer(`${selfPrefix}/rollups.json.gz`);
        if (buf) {
          const text = gunzipSync(buf).toString("utf8");
          if (!remoteSelfManifest.rollups.sha256 || sha256Hex(text) === remoteSelfManifest.rollups.sha256) {
            rehydratedRollups += mergeRollupsPayload(db, selfId, JSON.parse(text), { isSelfRehydrate: true });
          }
        }
      }
    }
  }

  // 2. Push ONLY changed local month shards + rollups (history stays frozen).
  const remoteShardsMeta = remoteSelfManifest?.shards && typeof remoteSelfManifest.shards === "object"
    ? remoteSelfManifest.shards
    : {};
  const nextShardsMeta = {};
  let pushedShards = 0;
  let pushedBytes = 0;
  let totalLocalEvents = 0;

  for (const { month } of getLocalMonths(db, selfId)) {
    const shard = buildLocalMonthShard(db, selfId, month);
    totalLocalEvents += shard.eventCount;
    const remoteHash = remoteShardsMeta[month]?.sha256 ?? null;
    if (remoteHash !== shard.sha256) {
      await transport.putBuffer(`${selfPrefix}/shards/${month}.jsonl.gz`, shard.gzipped, "application/gzip");
      pushedShards += 1;
      pushedBytes += shard.gzipped.length;
    }
    recordShardHash(db, selfId, month, "push", shard.sha256, shard.eventCount, nowMs);
    nextShardsMeta[month] = {
      sha256: shard.sha256,
      eventCount: shard.eventCount,
      bytes: shard.gzipped.length,
    };
  }

  let nextRollupsMeta = null;
  const localRollups = buildLocalRollupsPayload(db, selfId);
  if (localRollups) {
    const remoteRollupHash = remoteSelfManifest?.rollups?.sha256 ?? null;
    if (remoteRollupHash !== localRollups.sha256) {
      await transport.putBuffer(`${selfPrefix}/rollups.json.gz`, localRollups.gzipped, "application/gzip");
      pushedBytes += localRollups.gzipped.length;
    }
    recordShardHash(db, selfId, "rollups", "push", localRollups.sha256, localRollups.count, nowMs);
    nextRollupsMeta = {
      sha256: localRollups.sha256,
      count: localRollups.count,
      bytes: localRollups.gzipped.length,
    };
  }

  // Write manifest only if something changed or display name/platform updated.
  const manifestChanged = !remoteSelfManifest
    || remoteSelfManifest.displayName !== local.displayName
    || remoteSelfManifest.platform !== local.platform
    || pushedShards > 0
    || JSON.stringify(remoteSelfManifest.shards ?? {}) !== JSON.stringify(nextShardsMeta)
    || JSON.stringify(remoteSelfManifest.rollups ?? null) !== JSON.stringify(nextRollupsMeta);

  if (manifestChanged) {
    const manifest = {
      version: SYNC_PROTOCOL_VERSION,
      machineId: selfId,
      displayName: local.displayName,
      platform: local.platform,
      updatedAt: nowMs,
      shards: nextShardsMeta,
      rollups: nextRollupsMeta,
    };
    const manifestBuf = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await transport.putBuffer(`${selfPrefix}/manifest.json`, manifestBuf, "application/json");
    pushedBytes += manifestBuf.length;
  }

  // 3. Discover and incrementally pull all other v2 machines.
  const machineEntries = await transport.listDir("v2/machines");
  const remoteIds = new Set(machineEntries.filter((entry) => entry.isDir).map((entry) => entry.name));
  let removedPeers = 0;
  // A listing that omits the manifest directory we just synced may be incomplete.
  if (remoteIds.has(selfId)) {
    for (const peer of listMachines(db)) {
      if (!peer.is_local && !peer.machine_id.startsWith("v1_") && !remoteIds.has(peer.machine_id)) {
        removeCachedPeer(db, peer.machine_id);
        removedPeers += 1;
      }
    }
  }
  const v2DisplayNames = new Set([local.displayName.toLowerCase()]);
  const pulledMachines = [];
  let pulledShards = 0;
  let insertedEvents = rehydratedEvents;
  let mergedRollups = rehydratedRollups;

  for (const entry of machineEntries) {
    if (!entry.isDir) continue;
    const remoteId = sanitizeMachineId(entry.name);
    if (!remoteId || remoteId === selfId) continue;

    const remoteManifest = parseJsonBuffer(await transport.getBuffer(`v2/machines/${remoteId}/manifest.json`));
    if (!remoteManifest || remoteManifest.version !== SYNC_PROTOCOL_VERSION) continue;

    const remoteName = sanitizeMachineName(remoteManifest.displayName || remoteId);
    v2DisplayNames.add(remoteName.toLowerCase());
    upsertMachine(db, {
      machineId: remoteId,
      displayName: remoteName,
      platform: String(remoteManifest.platform || ""),
      isLocal: false,
      lastSeenMs: nonNegInt(remoteManifest.updatedAt) || nowMs,
    });
    // If this remote previously existed as a legacy v1 peer under the same name, retire v1 cleanly.
    retireSupersededLegacyMachine(db, remoteName);

    const shards = remoteManifest.shards && typeof remoteManifest.shards === "object"
      ? remoteManifest.shards
      : {};
    for (const [month, meta] of Object.entries(shards)) {
      if (!/^\d{4}-\d{2}$/.test(month) || !meta?.sha256) continue;
      const seen = getRecordedShardHash(db, remoteId, month, "pull");
      if (seen && seen.hash === meta.sha256) continue;
      const buf = await transport.getBuffer(`v2/machines/${remoteId}/shards/${month}.jsonl.gz`);
      if (!buf) continue;
      const text = gunzipSync(buf).toString("utf8");
      if (sha256Hex(text) !== meta.sha256) continue;
      const res = mergeShardNdjson(db, remoteId, text, { isSelfRehydrate: false });
      recordShardHash(db, remoteId, month, "pull", meta.sha256, res.total, nowMs);
      pulledShards += 1;
      insertedEvents += res.inserted;
    }

    if (remoteManifest.rollups?.sha256) {
      const seen = getRecordedShardHash(db, remoteId, "rollups", "pull");
      if (!seen || seen.hash !== remoteManifest.rollups.sha256) {
        const buf = await transport.getBuffer(`v2/machines/${remoteId}/rollups.json.gz`);
        if (buf) {
          const text = gunzipSync(buf).toString("utf8");
          if (sha256Hex(text) === remoteManifest.rollups.sha256) {
            const count = mergeRollupsPayload(db, remoteId, JSON.parse(text), { isSelfRehydrate: false });
            recordShardHash(db, remoteId, "rollups", "pull", remoteManifest.rollups.sha256, count, nowMs);
            mergedRollups += count;
          }
        }
      }
    }

    pulledMachines.push(remoteName);
  }

  // 4. Optional read-only fallback for legacy v1 peers (`<name>.json.gz` at root).
  if (includeLegacyV1) {
    const rootEntries = await transport.listDir("");
    for (const entry of rootEntries) {
      if (entry.isDir || !entry.name.endsWith(".json.gz")) continue;
      const peerName = sanitizeMachineName(entry.name.slice(0, -".json.gz".length));
      if (v2DisplayNames.has(peerName.toLowerCase())) continue;
      const buf = await transport.getBuffer(entry.name);
      if (!buf) continue;
      try {
        const text = gunzipSync(buf).toString("utf8");
        const hash = sha256Hex(text);
        const legacyId = `v1_${peerName.toLowerCase()}`;
        const seen = getRecordedShardHash(db, legacyId, "legacy-v1", "pull");
        if (seen && seen.hash === hash) {
          pulledMachines.push(peerName);
          continue;
        }
        const payload = JSON.parse(text);
        const res = mergeLegacyV1Payload(db, peerName, payload);
        recordShardHash(db, legacyId, "legacy-v1", "pull", hash, res.inserted, nowMs);
        insertedEvents += res.inserted;
        mergedRollups += res.rollupsMerged;
        pulledMachines.push(res.displayName);
      } catch {
        // Skip unreadable legacy file.
      }
    }
  }

  const allMachines = listMachines(db).map((m) => m.display_name);

  return {
    ok: true,
    protocol: SYNC_PROTOCOL_VERSION,
    machineId: selfId,
    machine: local.displayName,
    syncedAt: nowMs,
    pushedShards,
    removedPeers,
    pulledShards,
    pushedBytes,
    pushedCalls: totalLocalEvents,
    pushedRollups: localRollups?.count ?? 0,
    rehydratedEvents,
    rehydratedRollups,
    insertedCalls: insertedEvents,
    mergedRollups,
    machines: allMachines.length ? allMachines : [local.displayName, ...pulledMachines],
  };
}

/** High-level convenience wrapper opening ledger.db + WebDAV transport from config. */
export async function runConfiguredWebdavSync({
  dataDir = defaultDataDir(),
  home = os.homedir(),
  ledgerPath = null,
  force = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cfg = await readSyncConfig({ dataDir, home });
  if (!force && !cfg.enabled) {
    return { ok: true, skipped: true, reason: "disabled" };
  }
  if (!cfg.url) {
    return { ok: false, error: "WebDAV URL is not configured." };
  }
  const dbFile = ledgerPath ?? path.join(dataDir, "ledger.db");
  const db = openLedger(dbFile);
  try {
    const local = ensureLocalMachine(db, { machineId: cfg.machineId, displayName: cfg.machine });
    if (cfg.machineId !== local.machineId) {
      await writeSyncConfig({ ...cfg, machineId: local.machineId, machine: local.displayName }, { dataDir });
    }
    const transport = createWebdavTransport({
      url: cfg.url,
      username: cfg.username,
      password: cfg.password,
      fetchImpl,
    });
    const result = await runLedgerSync(db, transport, {
      machineId: local.machineId,
      displayName: local.displayName,
    });
    // The statistics time zone travels with the data, so every machine
    // buckets days the same way.
    try {
      const zone = await syncTimeZoneSetting(transport, dataDir);
      result.timeZone = zone.setting;
      result.timeZoneChanged = zone.changed;
    } catch {
      // Usage sync succeeded; the zone tries again next time.
    }
    return result;
  } finally {
    db.close();
  }
}
