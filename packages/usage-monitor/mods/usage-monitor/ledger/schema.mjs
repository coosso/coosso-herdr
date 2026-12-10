// Standalone SQLite usage ledger owned by Herdr (usage-monitor).
// Single source of truth for native log ingestion, read-only CC Switch bridging,
// and immutable monthly shard cross-device synchronization.
// Uses Node's built-in node:sqlite (Node 22.15+/24+); zero external binaries.
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { seedBuiltinPricing } from "./pricing.mjs";

export const LEDGER_SCHEMA_VERSION = 1;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS machines (
  machine_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  is_local INTEGER NOT NULL DEFAULT 0,
  last_seen_ms INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS usage_events (
  event_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  month_utc TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  harness TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  project TEXT NOT NULL DEFAULT 'unknown',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  cost_source TEXT NOT NULL DEFAULT 'none',
  active_ms INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  external_ref TEXT NOT NULL DEFAULT '',
  updated_ms INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_events_machine_month ON usage_events(machine_id, month_utc);
CREATE INDEX IF NOT EXISTS idx_events_ts ON usage_events(ts_ms);
CREATE INDEX IF NOT EXISTS idx_events_dedup_match ON usage_events(machine_id, harness, session_id, ts_ms);
CREATE INDEX IF NOT EXISTS idx_events_harness_day ON usage_events(machine_id, harness, day_utc);

CREATE TABLE IF NOT EXISTS usage_rollups (
  rollup_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL,
  date TEXT NOT NULL,
  harness TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'ccswitch',
  updated_ms INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_rollups_machine_date ON usage_rollups(machine_id, date);

CREATE TABLE IF NOT EXISTS rollup_cutoffs (
  machine_id TEXT NOT NULL,
  harness TEXT NOT NULL,
  cutoff_day_utc TEXT NOT NULL,
  PRIMARY KEY (machine_id, harness)
);

CREATE TABLE IF NOT EXISTS ingest_cursors (
  cursor_key TEXT PRIMARY KEY,
  cursor_json TEXT NOT NULL,
  updated_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sync_shards (
  machine_id TEXT NOT NULL,
  shard_key TEXT NOT NULL,
  direction TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0,
  synced_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (machine_id, shard_key, direction)
);

CREATE TABLE IF NOT EXISTS model_pricing (
  model_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  input_per_m REAL NOT NULL DEFAULT 0,
  output_per_m REAL NOT NULL DEFAULT 0,
  cache_read_per_m REAL NOT NULL DEFAULT 0,
  cache_write_per_m REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'builtin',
  updated_ms INTEGER NOT NULL DEFAULT 0
);
`;

export function sanitizeMachineName(name) {
  return String(name || os.hostname())
    .replace(/\.local$/i, "")
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff ]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64) || "machine";
}

export function sanitizeMachineId(id) {
  const clean = String(id ?? "").trim().replace(/[^a-zA-Z0-9._-]/g, "");
  return clean.length >= 4 && clean.length <= 64 ? clean : null;
}

export function generateMachineId() {
  return `m_${randomBytes(6).toString("hex")}`;
}

export function utcDay(tsMs) {
  const d = new Date(Number(tsMs));
  if (Number.isNaN(d.getTime())) return "1970-01-01";
  return d.toISOString().slice(0, 10);
}

export function utcMonth(tsMs) {
  return utcDay(tsMs).slice(0, 7);
}

export function defaultDataDir(home = os.homedir(), env = process.env) {
  if (env?.HERDR_APP_HOME) {
    return path.join(path.resolve(env.HERDR_APP_HOME), "data", "usage-monitor");
  }
  const xdg = env?.XDG_CONFIG_HOME;
  const cfgRoot = xdg ? path.resolve(xdg) : path.join(path.resolve(home), ".config");
  return path.join(cfgRoot, "herdr-app", "data", "usage-monitor");
}

/**
 * One-time non-destructive migration when upgrading from legacy `data/insights/`
 * to `data/usage-monitor/`. Copies ledger.db (+ WAL/SHM), sync-config.json, and
 * insights.json -> stats.json if the destination directory does not have a ledger yet.
 */
export function migrateLegacyDataDirIfNeeded(dataDir) {
  const targetDir = path.resolve(dataDir);
  if (path.basename(targetDir) !== "usage-monitor") return false;
  const targetLedger = path.join(targetDir, "ledger.db");
  if (existsSync(targetLedger)) return false;
  const legacyDir = path.join(path.dirname(targetDir), "insights");
  const legacyLedger = path.join(legacyDir, "ledger.db");
  const legacySync = path.join(legacyDir, "sync-config.json");
  if (!existsSync(legacyLedger) && !existsSync(legacySync)) return false;

  mkdirSync(targetDir, { recursive: true });
  let migrated = false;
  for (const name of ["ledger.db", "ledger.db-wal", "ledger.db-shm", "sync-config.json"]) {
    const src = path.join(legacyDir, name);
    const dst = path.join(targetDir, name);
    if (existsSync(src) && !existsSync(dst)) {
      try {
        copyFileSync(src, dst);
        migrated = true;
      } catch {
        // Best-effort migration.
      }
    }
  }
  const legacyStore = path.join(legacyDir, "insights.json");
  const targetStore = path.join(targetDir, "stats.json");
  if (existsSync(legacyStore) && !existsSync(targetStore)) {
    try {
      copyFileSync(legacyStore, targetStore);
    } catch {
      // Optional config store.
    }
  }
  return migrated;
}

export function ledgerPathForStore(storePath) {
  if (!storePath) return path.join(defaultDataDir(), "ledger.db");
  const resolved = path.resolve(storePath);
  if (resolved.endsWith(".db")) return resolved;
  return path.join(path.dirname(resolved), "ledger.db");
}

export function syncConfigPathForDir(dataDir) {
  return path.join(path.resolve(dataDir), "sync-config.json");
}

/** Opens and initializes the standalone SQLite ledger database. */
export function openLedger(dbPath, { readOnly = false } = {}) {
  const resolved = path.resolve(dbPath);
  if (!readOnly) {
    migrateLegacyDataDirIfNeeded(path.dirname(resolved));
    mkdirSync(path.dirname(resolved), { recursive: true });
  }
  const db = new DatabaseSync(resolved, { readOnly });
  if (!readOnly) {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA busy_timeout = 8000;");
    db.exec(SCHEMA_SQL);
    const ver = getMeta(db, "schema_version");
    if (!ver) {
      setMeta(db, "schema_version", String(LEDGER_SCHEMA_VERSION));
      seedBuiltinPricing(db);
    }
  } else {
    db.exec("PRAGMA busy_timeout = 5000;");
  }
  return db;
}

export function getMeta(db, key) {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
  return row ? String(row.value) : null;
}

export function setMeta(db, key, value) {
  db.prepare(`
    INSERT INTO meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}

/**
 * Ensures this machine has an immutable machine_id stored in ledger.db.
 * Display name can be edited freely without splitting historical records.
 */
export function ensureLocalMachine(db, { machineId = null, displayName = null, platform = process.platform } = {}) {
  let id = sanitizeMachineId(getMeta(db, "local_machine_id"));
  if (!id) {
    id = sanitizeMachineId(machineId) ?? generateMachineId();
    setMeta(db, "local_machine_id", id);
  }
  const existing = db.prepare("SELECT display_name FROM machines WHERE machine_id = ?").get(id);
  const name = displayName ? sanitizeMachineName(displayName) : (existing?.display_name || sanitizeMachineName(os.hostname()));
  const now = Date.now();
  db.prepare(`
    INSERT INTO machines (machine_id, display_name, platform, is_local, last_seen_ms, hidden)
    VALUES (?, ?, ?, 1, ?, 0)
    ON CONFLICT(machine_id) DO UPDATE SET
      display_name = excluded.display_name,
      platform = CASE WHEN excluded.platform != '' THEN excluded.platform ELSE machines.platform END,
      is_local = 1,
      last_seen_ms = excluded.last_seen_ms
  `).run(id, name, String(platform || ""), now);
  return { machineId: id, displayName: name, platform: String(platform || "") };
}

export function upsertMachine(db, { machineId, displayName, platform = "", isLocal = false, lastSeenMs = Date.now() }) {
  const id = sanitizeMachineId(machineId);
  if (!id) return null;
  const name = sanitizeMachineName(displayName || id);
  db.prepare(`
    INSERT INTO machines (machine_id, display_name, platform, is_local, last_seen_ms, hidden)
    VALUES (?, ?, ?, ?, ?, 0)
    ON CONFLICT(machine_id) DO UPDATE SET
      display_name = excluded.display_name,
      platform = CASE WHEN excluded.platform != '' THEN excluded.platform ELSE machines.platform END,
      is_local = CASE WHEN machines.is_local = 1 THEN 1 ELSE excluded.is_local END,
      last_seen_ms = MAX(machines.last_seen_ms, excluded.last_seen_ms)
  `).run(id, name, String(platform || ""), isLocal ? 1 : 0, Math.floor(lastSeenMs));
  return { machineId: id, displayName: name };
}

export function listMachines(db) {
  return db.prepare(`
    SELECT machine_id, display_name, platform, is_local, last_seen_ms, hidden
    FROM machines
    ORDER BY is_local DESC, display_name ASC, machine_id ASC
  `).all();
}

export function getCursor(db, key) {
  const row = db.prepare("SELECT cursor_json FROM ingest_cursors WHERE cursor_key = ?").get(key);
  if (!row) return null;
  try {
    return JSON.parse(row.cursor_json);
  } catch {
    return null;
  }
}

export function setCursor(db, key, value, nowMs = Date.now()) {
  db.prepare(`
    INSERT INTO ingest_cursors (cursor_key, cursor_json, updated_ms)
    VALUES (?, ?, ?)
    ON CONFLICT(cursor_key) DO UPDATE SET
      cursor_json = excluded.cursor_json,
      updated_ms = excluded.updated_ms
  `).run(key, JSON.stringify(value), Math.floor(nowMs));
}

export function getRollupCutoffs(db, machineId) {
  const rows = db.prepare("SELECT harness, cutoff_day_utc FROM rollup_cutoffs WHERE machine_id = ?").all(machineId);
  const map = new Map();
  for (const r of rows) map.set(r.harness, r.cutoff_day_utc);
  return map;
}

export function setRollupCutoff(db, machineId, harness, cutoffDayUtc) {
  if (!machineId || !harness || !cutoffDayUtc) return;
  db.prepare(`
    INSERT INTO rollup_cutoffs (machine_id, harness, cutoff_day_utc)
    VALUES (?, ?, ?)
    ON CONFLICT(machine_id, harness) DO UPDATE SET
      cutoff_day_utc = CASE
        WHEN excluded.cutoff_day_utc > rollup_cutoffs.cutoff_day_utc THEN excluded.cutoff_day_utc
        ELSE rollup_cutoffs.cutoff_day_utc
      END
  `).run(machineId, harness, cutoffDayUtc);
}

const nonNegInt = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const nonNegFloat = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/**
 * Prepares reusable statements for high-throughput batched event ingestion.
 * Supports streaming max-upsert (e.g., Claude streaming updates on the same
 * message.id) and cross-source deduplication between native logs and CC Switch.
 */
export function createEventWriter(db) {
  const upsertStmt = db.prepare(`
    INSERT INTO usage_events (
      event_id, machine_id, ts_ms, month_utc, day_utc, harness, provider, model,
      session_id, project, input_tokens, output_tokens, cache_read_tokens,
      cache_write_tokens, reasoning_tokens, cost_usd, cost_source, active_ms,
      source, external_ref, updated_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(event_id) DO UPDATE SET
      ts_ms = CASE WHEN usage_events.source = 'native' AND excluded.source != 'native' THEN usage_events.ts_ms ELSE excluded.ts_ms END,
      provider = CASE WHEN usage_events.provider = 'unknown' AND excluded.provider != 'unknown' THEN excluded.provider ELSE usage_events.provider END,
      model = CASE WHEN usage_events.model = 'unknown' AND excluded.model != 'unknown' THEN excluded.model ELSE usage_events.model END,
      session_id = CASE WHEN usage_events.session_id = '' AND excluded.session_id != '' THEN excluded.session_id ELSE usage_events.session_id END,
      project = CASE
        WHEN excluded.project != '' AND excluded.project != 'unknown' AND (usage_events.project = '' OR usage_events.project = 'unknown')
        THEN excluded.project
        ELSE usage_events.project
      END,
      input_tokens = MAX(usage_events.input_tokens, excluded.input_tokens),
      output_tokens = MAX(usage_events.output_tokens, excluded.output_tokens),
      cache_read_tokens = MAX(usage_events.cache_read_tokens, excluded.cache_read_tokens),
      cache_write_tokens = MAX(usage_events.cache_write_tokens, excluded.cache_write_tokens),
      reasoning_tokens = MAX(usage_events.reasoning_tokens, excluded.reasoning_tokens),
      cost_usd = CASE
        WHEN excluded.cost_source IN ('exact', 'ccswitch') AND excluded.cost_usd > 0
          AND (usage_events.cost_source NOT IN ('exact') OR usage_events.cost_usd = 0)
        THEN excluded.cost_usd
        WHEN excluded.cost_usd > usage_events.cost_usd THEN excluded.cost_usd
        ELSE usage_events.cost_usd
      END,
      cost_source = CASE
        WHEN excluded.cost_source IN ('exact', 'ccswitch') AND excluded.cost_usd > 0
          AND (usage_events.cost_source NOT IN ('exact') OR usage_events.cost_usd = 0)
        THEN excluded.cost_source
        WHEN excluded.cost_usd > usage_events.cost_usd THEN excluded.cost_source
        ELSE usage_events.cost_source
      END,
      active_ms = MAX(usage_events.active_ms, excluded.active_ms),
      source = CASE WHEN usage_events.source = 'native' OR excluded.source = 'native' THEN 'native' ELSE usage_events.source END,
      external_ref = CASE WHEN excluded.external_ref != '' THEN excluded.external_ref ELSE usage_events.external_ref END,
      updated_ms = excluded.updated_ms
  `);

  const findMatchStmt = db.prepare(`
    SELECT event_id, source, project, cost_usd, cost_source, external_ref
    FROM usage_events
    WHERE machine_id = ?
      AND harness = ?
      AND session_id = ?
      AND ts_ms BETWEEN ? AND ?
      AND input_tokens = ?
      AND output_tokens = ?
      AND cache_read_tokens = ?
      AND cache_write_tokens = ?
    LIMIT 1
  `);

  const enrichMatchedStmt = db.prepare(`
    UPDATE usage_events SET
      project = CASE WHEN (? != '' AND ? != 'unknown' AND (project = '' OR project = 'unknown')) THEN ? ELSE project END,
      reasoning_tokens = MAX(reasoning_tokens, ?),
      active_ms = MAX(active_ms, ?),
      cost_usd = CASE
        WHEN (? IN ('exact', 'ccswitch') AND ? > 0 AND (cost_source NOT IN ('exact') OR cost_usd = 0)) THEN ?
        WHEN ? > cost_usd THEN ?
        ELSE cost_usd
      END,
      cost_source = CASE
        WHEN (? IN ('exact', 'ccswitch') AND ? > 0 AND (cost_source NOT IN ('exact') OR cost_usd = 0)) THEN ?
        WHEN ? > cost_usd THEN ?
        ELSE cost_source
      END,
      source = CASE WHEN source = 'native' OR ? = 'native' THEN 'native' ELSE source END,
      external_ref = CASE WHEN ? != '' THEN ? ELSE external_ref END,
      updated_ms = ?
    WHERE event_id = ?
  `);

  const existsStmt = db.prepare("SELECT 1 FROM usage_events WHERE event_id = ?");
  const findAliasStmt = db.prepare(`
    SELECT event_id FROM usage_events
    WHERE event_id = ?
       OR (machine_id = ? AND external_ref = ?)
    LIMIT 1
  `);

  function upsert(ev, { matchCrossSource = false, matchWindowMs = 15_000 } = {}) {
    const tsMs = nonNegInt(ev.tsMs);
    if (!ev.eventId || !ev.machineId || tsMs <= 0) return { inserted: false, merged: false };
    const input = nonNegInt(ev.inputTokens);
    const output = nonNegInt(ev.outputTokens);
    const cacheRead = nonNegInt(ev.cacheReadTokens);
    const cacheWrite = nonNegInt(ev.cacheWriteTokens);
    const reasoning = nonNegInt(ev.reasoningTokens);
    const costUsd = nonNegFloat(ev.costUsd);
    if (input + output + cacheRead + cacheWrite === 0 && costUsd === 0) {
      return { inserted: false, merged: false };
    }

    const harness = String(ev.harness || "unknown");
    const provider = String(ev.provider || "unknown");
    const model = String(ev.model || "unknown");
    const sessionId = String(ev.sessionId || "");
    const project = String(ev.project || "unknown");
    const costSource = String(ev.costSource || (costUsd > 0 ? "pricing" : "none"));
    const activeMs = nonNegInt(ev.activeMs);
    const source = String(ev.source || "native");
    const externalRef = String(ev.externalRef || "");
    const nowMs = nonNegInt(ev.updatedMs) || Date.now();

    const existedById = Boolean(existsStmt.get(ev.eventId));
    if (!existedById && matchCrossSource) {
      const alias = findAliasStmt.get(`ccswitch:${ev.eventId}`, ev.machineId, ev.eventId);
      const matched = alias ?? (sessionId
        ? findMatchStmt.get(
          ev.machineId,
          harness,
          sessionId,
          tsMs - matchWindowMs,
          tsMs + matchWindowMs,
          input,
          output,
          cacheRead,
          cacheWrite,
        )
        : null);
      if (matched) {
        enrichMatchedStmt.run(
          project, project, project,
          reasoning,
          activeMs,
          costSource, costUsd, costUsd,
          costUsd, costUsd,
          costSource, costUsd, costSource,
          costUsd, costSource,
          source,
          externalRef, externalRef,
          nowMs,
          matched.event_id,
        );
        return { inserted: false, merged: true, eventId: matched.event_id };
      }
    }

    upsertStmt.run(
      ev.eventId,
      ev.machineId,
      tsMs,
      utcMonth(tsMs),
      utcDay(tsMs),
      harness,
      provider,
      model,
      sessionId,
      project,
      input,
      output,
      cacheRead,
      cacheWrite,
      reasoning,
      costUsd,
      costSource,
      activeMs,
      source,
      externalRef,
      nowMs,
    );
    return { inserted: !existedById, merged: existedById, eventId: ev.eventId };
  }

  return { upsert };
}

export function createRollupWriter(db) {
  const upsertStmt = db.prepare(`
    INSERT INTO usage_rollups (
      rollup_id, machine_id, date, harness, provider, model, request_count,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
      reasoning_tokens, cost_usd, source, updated_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(rollup_id) DO UPDATE SET
      request_count = excluded.request_count,
      input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens,
      cache_read_tokens = excluded.cache_read_tokens,
      cache_write_tokens = excluded.cache_write_tokens,
      reasoning_tokens = excluded.reasoning_tokens,
      cost_usd = excluded.cost_usd,
      updated_ms = excluded.updated_ms
  `);

  function upsert(r) {
    if (!r?.rollupId || !r?.machineId || !r?.date) return false;
    const reqs = nonNegInt(r.requestCount);
    const input = nonNegInt(r.inputTokens);
    const output = nonNegInt(r.outputTokens);
    const cacheRead = nonNegInt(r.cacheReadTokens);
    const cacheWrite = nonNegInt(r.cacheWriteTokens);
    const reasoning = nonNegInt(r.reasoningTokens);
    const costUsd = nonNegFloat(r.costUsd);
    if (reqs === 0 && input + output + cacheRead + cacheWrite === 0 && costUsd === 0) return false;
    upsertStmt.run(
      r.rollupId,
      r.machineId,
      String(r.date),
      String(r.harness || "unknown"),
      String(r.provider || "unknown"),
      String(r.model || "unknown"),
      reqs,
      input,
      output,
      cacheRead,
      cacheWrite,
      reasoning,
      costUsd,
      String(r.source || "ccswitch"),
      nonNegInt(r.updatedMs) || Date.now(),
    );
    return true;
  }

  return { upsert };
}
