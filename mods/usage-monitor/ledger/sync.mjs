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
import { loadAccountResolver } from "./account-resolver.mjs";
import { freshInputTokens, harnessOfCcSwitch } from "./ccswitch-bridge.mjs";
import { listSyncablePricing, mergeRemotePricing, providerOf } from "./pricing.mjs";
import {
  applyManualQuotaMark,
  createEventWriter,
  createRollupWriter,
  defaultDataDir,
  ensureLocalMachine,
  getRollupCutoffs,
  listMachines,
  listManualQuotaMarks,
  manualQuotaMarkKey,
  migrateLegacyDataDirIfNeeded,
  openLedger,
  sanitizeMachineId,
  sanitizeMachineName,
  setRollupCutoff,
  syncConfigPathForDir,
  upsertMachine,
} from "./schema.mjs";
import { syncSharedSettings } from "./shared-settings.mjs";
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

function resolveExportAccountId(resolver, harness, rawAccountId, { sessionId = "", tsMs = 0 } = {}) {
  const id = String(rawAccountId || "").trim();
  if (!resolver || id.includes(":")) return id;
  if (harness === "claude") return resolver.resolveClaudeAccount("", id || "claude");
  if (harness === "codex") return resolver.resolveCodexAccount("");
  if (harness === "antigravity") return resolver.resolveAgyAccount({ conversationId: sessionId, tsMs });
  return id;
}

function serializeEventLine(r, resolver = null) {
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
  const acc = resolveExportAccountId(resolver, r.harness, r.account_id, {
    sessionId: r.session_id || "",
    tsMs: Number(r.ts_ms) || 0,
  });
  if (acc) payload.acc = acc;
  if (r.latency_ms > 0) payload.lat = r.latency_ms;
  if (r.first_token_ms > 0) payload.ttft = r.first_token_ms;
  return JSON.stringify(payload);
}

/** Builds deterministic NDJSON + sha256 for one local month shard (`source != 'sync'`). */
export function buildLocalMonthShard(db, machineId, month, { resolver = null } = {}) {
  const rows = db.prepare(`
    SELECT event_id, ts_ms, harness, provider, model, session_id, project,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           reasoning_tokens, cost_usd, cost_source, active_ms, source, effort, account_id,
           latency_ms, first_token_ms
    FROM usage_events
    WHERE machine_id = ? AND month_utc = ? AND source != 'sync'
    ORDER BY event_id ASC
  `).all(machineId, month);
  const ndjson = rows.map((r) => serializeEventLine(r, resolver)).join("\n");
  const sha256 = sha256Hex(ndjson);
  const gzipped = gzipSync(Buffer.from(ndjson, "utf8"), { level: 6 });
  return { month, eventCount: rows.length, sha256, gzipped };
}

/**
 * Builds deterministic gzipped JSON + sha256 for all local non-manual quota
 * snapshots (`live`, `codex_log`, `claude_limit_hit`, including reset-split
 * cycle bounds `started_at_ms` / `ended_at_ms`).
 */
export function buildLocalQuotasPayload(db, machineId, { resolver = null } = {}) {
  const rows = db.prepare(`
    SELECT snapshot_id, account_id, harness, pool_id, window_kind, window_id,
           duration_sec, resets_at_ms, observed_at_ms, used_percent, latest_percent,
           exhausted, plan, source, started_at_ms, ended_at_ms
    FROM quota_snapshots
    WHERE (machine_id = ? OR machine_id = '')
      AND snapshot_id NOT LIKE 'sync:%'
      AND source != 'manual'
    ORDER BY snapshot_id ASC
  `).all(machineId);
  if (!rows.length) return null;
  const quotas = rows.map((r) => {
    const obsMs = nonNegInt(r.observed_at_ms);
    const acc = (!String(r.account_id || "").includes(":") && resolver && typeof resolver.resolveSnapshotAccount === "function")
      ? resolver.resolveSnapshotAccount(r.account_id, r.harness, obsMs)
      : String(r.account_id || "");
    const item = {
      id: r.snapshot_id,
      acc,
      h: r.harness,
      pool: r.pool_id || "default",
      wk: r.window_kind,
      wid: r.window_id,
      dur: nonNegInt(r.duration_sec),
      res: nonNegInt(r.resets_at_ms),
      obs: obsMs,
      pct: Number.isFinite(Number(r.used_percent)) ? Number(r.used_percent) : 0,
      lpct: Number.isFinite(Number(r.latest_percent ?? r.used_percent)) ? Number(r.latest_percent ?? r.used_percent) : 0,
      exh: r.exhausted ? 1 : 0,
      src: r.source || "live",
    };
    if (r.plan) item.plan = String(r.plan);
    const st = nonNegInt(r.started_at_ms);
    const en = nonNegInt(r.ended_at_ms);
    if (st > 0) item.st = st;
    if (en > 0) item.en = en;
    return item;
  });
  const json = JSON.stringify({
    version: SYNC_PROTOCOL_VERSION,
    machineId,
    quotas,
  });
  const sha256 = sha256Hex(json);
  const gzipped = gzipSync(Buffer.from(json, "utf8"), { level: 6 });
  return { count: quotas.length, sha256, gzipped };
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

/**
 * Merges a downloaded `quotas.json.gz` payload into `quota_snapshots`.
 * For a remote peer, atomically replaces that peer's cached `sync:<remoteId>:*`
 * rows so cycle splits, reopened cycles, and deleted phantom rows mirror the
 * author machine faithfully without mutating local rows.
 * For self-rehydration, restores missing local rows using original snapshot IDs.
 */
export function mergeQuotasPayload(db, machineId, payload, { isSelfRehydrate = false } = {}) {
  if (!payload || !Array.isArray(payload.quotas)) return 0;
  const insertPeerStmt = db.prepare(`
    INSERT OR REPLACE INTO quota_snapshots (
      snapshot_id, account_id, harness, pool_id, window_kind, window_id,
      duration_sec, resets_at_ms, observed_at_ms, used_percent, latest_percent,
      exhausted, plan, source, machine_id, started_at_ms, ended_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertSelfStmt = db.prepare(`
    INSERT INTO quota_snapshots (
      snapshot_id, account_id, harness, pool_id, window_kind, window_id,
      duration_sec, resets_at_ms, observed_at_ms, used_percent, latest_percent,
      exhausted, plan, source, machine_id, started_at_ms, ended_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(snapshot_id) DO UPDATE SET
      observed_at_ms = MAX(quota_snapshots.observed_at_ms, excluded.observed_at_ms),
      used_percent = MAX(quota_snapshots.used_percent, excluded.used_percent),
      latest_percent = CASE WHEN excluded.observed_at_ms >= quota_snapshots.observed_at_ms THEN excluded.latest_percent ELSE quota_snapshots.latest_percent END,
      exhausted = MAX(quota_snapshots.exhausted, excluded.exhausted),
      plan = CASE WHEN excluded.plan != '' THEN excluded.plan ELSE quota_snapshots.plan END,
      started_at_ms = CASE WHEN quota_snapshots.started_at_ms = 0 AND excluded.started_at_ms > 0 THEN excluded.started_at_ms ELSE quota_snapshots.started_at_ms END,
      ended_at_ms = CASE WHEN quota_snapshots.ended_at_ms = 0 AND excluded.ended_at_ms > 0 THEN excluded.ended_at_ms ELSE quota_snapshots.ended_at_ms END
  `);

  let count = 0;
  const prefix = `sync:${machineId}:`;
  db.exec("BEGIN IMMEDIATE;");
  try {
    if (!isSelfRehydrate) {
      db.prepare("DELETE FROM quota_snapshots WHERE machine_id = ? AND snapshot_id LIKE 'sync:%'").run(machineId);
    }
    for (const q of payload.quotas) {
      if (!q || typeof q !== "object" || !q.id) continue;
      const src = String(q.src || "live").trim() || "live";
      if (src === "manual") continue;
      const acc = String(q.acc || "").trim();
      const h = String(q.h || "").trim();
      const wk = String(q.wk || "").trim();
      const wid = String(q.wid || "").trim();
      const resMs = nonNegInt(q.res);
      if (!acc || !h || !wk || !wid || resMs <= 0) continue;
      const rawId = String(q.id).startsWith(prefix) ? String(q.id).slice(prefix.length) : String(q.id);
      if (!rawId || rawId.startsWith("sync:")) continue;
      const snapshotId = isSelfRehydrate ? rawId : `${prefix}${rawId}`;
      const obsMs = nonNegInt(q.obs) || resMs;
      const dur = nonNegInt(q.dur) || (wk === "7d" ? 7 * 86400 : 5 * 3600);
      const pct = Math.max(0, Math.min(100, Number(q.pct) || 0));
      const lpct = Math.max(0, Math.min(100, Number(q.lpct ?? q.pct) || 0));
      const exh = (q.exh || pct >= 99.5) ? 1 : 0;
      const pool = String(q.pool || "default").trim() || "default";
      const plan = String(q.plan || "").trim();
      const st = nonNegInt(q.st);
      const en = nonNegInt(q.en);
      (isSelfRehydrate ? insertSelfStmt : insertPeerStmt).run(
        snapshotId,
        acc,
        h,
        pool,
        wk,
        wid,
        dur,
        resMs,
        obsMs,
        pct,
        lpct,
        exh,
        plan,
        src,
        machineId,
        st,
        en,
      );
      count += 1;
    }
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
  return count;
}

function normalizeManualMarkEntry(raw, resolver = null) {
  if (!raw || typeof raw !== "object") return null;
  const h = String(raw.harness ?? "").trim();
  const pool = String(raw.poolId ?? raw.pool_id ?? "default").trim() || "default";
  const wk = (raw.windowKind ?? raw.window_kind) === "5h" ? "5h" : "7d";
  const resMs = nonNegInt(raw.resetsAtMs ?? raw.resets_at_ms);
  const updMs = nonNegInt(raw.updatedMs ?? raw.updated_ms);
  let acc = String(raw.accountId ?? raw.account_id ?? "").trim();
  if (!acc || !h || resMs <= 0 || updMs <= 0) return null;
  if (!acc.includes(":") && resolver && typeof resolver.resolveSnapshotAccount === "function") {
    acc = resolver.resolveSnapshotAccount(acc, h, resMs);
  }
  return {
    markKey: manualQuotaMarkKey(acc, pool, wk, resMs),
    accountId: acc,
    harness: h,
    poolId: pool,
    windowKind: wk,
    resetsAtMs: resMs,
    exhausted: Boolean(raw.exhausted),
    updatedMs: updMs,
    machineId: String(raw.machineId ?? raw.machine_id ?? "").trim(),
  };
}

function canonicalManualMarksBody(entries) {
  const sorted = [...entries].sort((a, b) => a.markKey.localeCompare(b.markKey));
  const marks = {};
  for (const e of sorted) {
    marks[e.markKey] = {
      accountId: e.accountId,
      harness: e.harness,
      poolId: e.poolId,
      windowKind: e.windowKind,
      resetsAtMs: e.resetsAtMs,
      exhausted: e.exhausted,
      updatedMs: e.updatedMs,
      ...(e.machineId ? { machineId: e.machineId } : {}),
    };
  }
  return { version: 1, marks };
}

/**
 * Synchronizes manual exhausted cycle marks (including unmark tombstones) via
 * `v2/plan-marks.json` using per-cycle LWW timestamps.
 */
export async function syncManualQuotaMarks(db, transport, {
  resolver = null,
  remotePath = "v2/plan-marks.json",
} = {}) {
  const remotePayload = parseJsonBuffer(await transport.getBuffer(remotePath));
  const remoteEntries = [];
  if (remotePayload?.marks && typeof remotePayload.marks === "object") {
    for (const raw of Object.values(remotePayload.marks)) {
      const entry = normalizeManualMarkEntry(raw, null);
      if (entry) remoteEntries.push(entry);
    }
  }

  let applied = 0;
  let changed = false;
  if (remoteEntries.length > 0) {
    db.exec("BEGIN IMMEDIATE;");
    try {
      for (const entry of remoteEntries) {
        const res = applyManualQuotaMark(db, entry);
        if (res.applied) applied += 1;
        if (res.changed) changed = true;
      }
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
  }

  // Deduplicate local marks (with canonical account IDs) against fuzzy-near keys.
  const localRaw = listManualQuotaMarks(db)
    .map((r) => normalizeManualMarkEntry(r, resolver))
    .filter(Boolean);
  const byKey = new Map();
  for (const e of localRaw) {
    const prev = byKey.get(e.markKey);
    if (!prev || e.updatedMs > prev.updatedMs) byKey.set(e.markKey, e);
  }
  const mergedEntries = [...byKey.values()];
  const mergedBody = canonicalManualMarksBody(mergedEntries);
  const remoteBody = canonicalManualMarksBody(remoteEntries);

  let pushed = false;
  if (mergedEntries.length > 0 && JSON.stringify(mergedBody) !== JSON.stringify(remoteBody)) {
    await transport.putBuffer(remotePath, Buffer.from(`${JSON.stringify(mergedBody, null, 2)}\n`, "utf8"), "application/json");
    pushed = true;
  }
  return { applied, changed, pushed, count: mergedEntries.length };
}

function pricingContentSignature(rows) {
  return JSON.stringify(
    [...rows]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => [r.id, r.name, r.in, r.out, r.cr, r.cw, r.src]),
  );
}

/**
 * Synchronizes non-builtin model pricing (`user` > `ccswitch` > `builtin`) via
 * `v2/pricing.json.gz`. Only uploads when effective rates actually differ.
 */
export async function syncModelPricing(db, transport, { remotePath = "v2/pricing.json.gz" } = {}) {
  let remoteRows = [];
  const remoteBuf = await transport.getBuffer(remotePath);
  if (remoteBuf) {
    try {
      const parsed = JSON.parse(gunzipSync(remoteBuf).toString("utf8"));
      if (Array.isArray(parsed?.rows)) {
        remoteRows = parsed.rows
          .filter((r) => r && typeof r === "object" && r.id && (r.src === "user" || r.src === "ccswitch"))
          .map((r) => ({
            id: String(r.id).trim(),
            name: String(r.name ?? r.id),
            in: nonNegFloat(r.in),
            out: nonNegFloat(r.out),
            cr: nonNegFloat(r.cr),
            cw: nonNegFloat(r.cw),
            src: r.src,
            upd: nonNegInt(r.upd),
          }))
          .filter((r) => r.id);
      }
    } catch {
      remoteRows = [];
    }
  }

  const { updated } = mergeRemotePricing(db, remoteRows);
  const localRows = listSyncablePricing(db).map((r) => ({
    id: r.model_id,
    name: r.display_name,
    in: Number(r.input_per_m) || 0,
    out: Number(r.output_per_m) || 0,
    cr: Number(r.cache_read_per_m) || 0,
    cw: Number(r.cache_write_per_m) || 0,
    src: r.source,
    upd: nonNegInt(r.updated_ms),
  }));

  let pushed = false;
  if (localRows.length > 0 && pricingContentSignature(localRows) !== pricingContentSignature(remoteRows)) {
    const json = JSON.stringify({ version: 1, rows: localRows });
    const gzipped = gzipSync(Buffer.from(json, "utf8"), { level: 6 });
    await transport.putBuffer(remotePath, gzipped, "application/gzip");
    pushed = true;
  }
  return { updated, pushed, count: localRows.length };
}

// ---------------------------------------------------------------------------
// Legacy v1 read-only importer (for peers still running old single-file sync)

function removeCachedPeer(db, machineId) {
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.prepare("DELETE FROM usage_events WHERE machine_id = ? AND source = 'sync'").run(machineId);
    db.prepare("DELETE FROM usage_rollups WHERE machine_id = ? AND source = 'sync'").run(machineId);
    db.prepare("DELETE FROM quota_snapshots WHERE machine_id = ? AND snapshot_id LIKE 'sync:%'").run(machineId);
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
  resolver = null,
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
  let rehydratedQuotas = 0;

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
    // Rehydrate local quota snapshots only on a fresh/wiped DB that has never pushed
    // quotas before, so healing/deleting phantom 0% rows on an intact DB is never undone.
    const pushedQuotasBefore = getRecordedShardHash(db, selfId, "quotas", "push");
    if (!pushedQuotasBefore && remoteSelfManifest.quotas?.count > 0) {
      const localQuotaCount = db.prepare(
        "SELECT COUNT(*) AS cnt FROM quota_snapshots WHERE (machine_id = ? OR machine_id = '') AND snapshot_id NOT LIKE 'sync:%' AND source != 'manual'",
      ).get(selfId)?.cnt ?? 0;
      if (remoteSelfManifest.quotas.count > localQuotaCount) {
        const buf = await transport.getBuffer(`${selfPrefix}/quotas.json.gz`);
        if (buf) {
          const text = gunzipSync(buf).toString("utf8");
          if (!remoteSelfManifest.quotas.sha256 || sha256Hex(text) === remoteSelfManifest.quotas.sha256) {
            rehydratedQuotas += mergeQuotasPayload(db, selfId, JSON.parse(text), { isSelfRehydrate: true });
          }
        }
      }
    }
  }

  // 2. Push ONLY changed local month shards + rollups + quota snapshots (history stays frozen).
  const remoteShardsMeta = remoteSelfManifest?.shards && typeof remoteSelfManifest.shards === "object"
    ? remoteSelfManifest.shards
    : {};
  const nextShardsMeta = {};
  let pushedShards = 0;
  let pushedBytes = 0;
  let totalLocalEvents = 0;

  for (const { month } of getLocalMonths(db, selfId)) {
    const shard = buildLocalMonthShard(db, selfId, month, { resolver });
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

  let nextQuotasMeta = null;
  let pushedQuotas = 0;
  const localQuotas = buildLocalQuotasPayload(db, selfId, { resolver });
  if (localQuotas) {
    const remoteQuotaHash = remoteSelfManifest?.quotas?.sha256 ?? null;
    if (remoteQuotaHash !== localQuotas.sha256) {
      await transport.putBuffer(`${selfPrefix}/quotas.json.gz`, localQuotas.gzipped, "application/gzip");
      pushedQuotas = localQuotas.count;
      pushedBytes += localQuotas.gzipped.length;
    }
    recordShardHash(db, selfId, "quotas", "push", localQuotas.sha256, localQuotas.count, nowMs);
    nextQuotasMeta = {
      sha256: localQuotas.sha256,
      count: localQuotas.count,
      bytes: localQuotas.gzipped.length,
    };
  }

  // Write manifest only if something changed or display name/platform updated.
  const manifestChanged = !remoteSelfManifest
    || remoteSelfManifest.displayName !== local.displayName
    || remoteSelfManifest.platform !== local.platform
    || pushedShards > 0
    || pushedQuotas > 0
    || JSON.stringify(remoteSelfManifest.shards ?? {}) !== JSON.stringify(nextShardsMeta)
    || JSON.stringify(remoteSelfManifest.rollups ?? null) !== JSON.stringify(nextRollupsMeta)
    || JSON.stringify(remoteSelfManifest.quotas ?? null) !== JSON.stringify(nextQuotasMeta);

  if (manifestChanged) {
    const manifest = {
      version: SYNC_PROTOCOL_VERSION,
      machineId: selfId,
      displayName: local.displayName,
      platform: local.platform,
      updatedAt: nowMs,
      shards: nextShardsMeta,
      rollups: nextRollupsMeta,
      quotas: nextQuotasMeta,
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
  let pulledQuotaPeers = 0;
  let insertedEvents = rehydratedEvents;
  let mergedRollups = rehydratedRollups;
  let mergedQuotas = 0;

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

    if (remoteManifest.quotas?.sha256) {
      const seen = getRecordedShardHash(db, remoteId, "quotas", "pull");
      if (!seen || seen.hash !== remoteManifest.quotas.sha256) {
        const buf = await transport.getBuffer(`v2/machines/${remoteId}/quotas.json.gz`);
        if (buf) {
          const text = gunzipSync(buf).toString("utf8");
          if (sha256Hex(text) === remoteManifest.quotas.sha256) {
            const count = mergeQuotasPayload(db, remoteId, JSON.parse(text), { isSelfRehydrate: false });
            recordShardHash(db, remoteId, "quotas", "pull", remoteManifest.quotas.sha256, count, nowMs);
            mergedQuotas += count;
            pulledQuotaPeers += 1;
          }
        }
      }
    } else if (getRecordedShardHash(db, remoteId, "quotas", "pull")) {
      db.prepare("DELETE FROM quota_snapshots WHERE machine_id = ? AND snapshot_id LIKE 'sync:%'").run(remoteId);
      db.prepare("DELETE FROM sync_shards WHERE machine_id = ? AND shard_key = 'quotas' AND direction = 'pull'").run(remoteId);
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

  // 5. Sync shared cross-device annotations (manual exhausted marks) and pricing table.
  let manualMarks = { applied: 0, changed: false, pushed: false, count: 0 };
  try {
    manualMarks = await syncManualQuotaMarks(db, transport, { resolver });
  } catch {
    // Core ledger sync succeeded; manual marks retry next sync.
  }

  let pricingSync = { updated: 0, pushed: false, count: 0 };
  try {
    pricingSync = await syncModelPricing(db, transport);
  } catch {
    // Core ledger sync succeeded; pricing retries next sync.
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
    pushedQuotas,
    pulledQuotaPeers,
    rehydratedEvents,
    rehydratedRollups,
    rehydratedQuotas,
    insertedCalls: insertedEvents,
    mergedRollups,
    mergedQuotas,
    manualMarksChanged: manualMarks.changed,
    manualMarksPushed: manualMarks.pushed,
    pricingUpdated: pricingSync.updated,
    pricingPushed: pricingSync.pushed,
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
  let resolver = null;
  try {
    resolver = await loadAccountResolver(home);
  } catch {
    // Best-effort canonical account resolution for exported events & quotas.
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
      resolver,
    });
    // Shared analytics settings (time zone, week start, cache inclusion, heatmap
    // palette) travel with the data so every machine buckets & aggregates alike.
    try {
      const shared = await syncSharedSettings(transport, dataDir);
      result.timeZone = shared.timeZone;
      result.timeZoneChanged = shared.timeZoneChanged;
      result.settings = shared.settings;
      result.settingsChanged = shared.settingsChanged;
    } catch {
      // Usage sync succeeded; shared settings try again next time.
    }
    return result;
  } finally {
    db.close();
  }
}
