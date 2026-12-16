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

export const LEDGER_SCHEMA_VERSION = 2;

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
  updated_ms INTEGER NOT NULL DEFAULT 0,
  effort TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL DEFAULT '',
  latency_ms INTEGER NOT NULL DEFAULT 0,
  first_token_ms INTEGER NOT NULL DEFAULT 0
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

CREATE TABLE IF NOT EXISTS quota_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  harness TEXT NOT NULL,
  pool_id TEXT NOT NULL DEFAULT 'default',
  window_kind TEXT NOT NULL,
  window_id TEXT NOT NULL,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  resets_at_ms INTEGER NOT NULL,
  observed_at_ms INTEGER NOT NULL,
  used_percent REAL NOT NULL DEFAULT 0,
  latest_percent REAL NOT NULL DEFAULT 0,
  exhausted INTEGER NOT NULL DEFAULT 0,
  plan TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'live',
  machine_id TEXT NOT NULL DEFAULT '',
  started_at_ms INTEGER NOT NULL DEFAULT 0,
  ended_at_ms INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_quota_account_window ON quota_snapshots(account_id, window_id, resets_at_ms);
CREATE INDEX IF NOT EXISTS idx_quota_harness_resets ON quota_snapshots(harness, resets_at_ms);

CREATE TABLE IF NOT EXISTS manual_quota_marks (
  mark_key TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  harness TEXT NOT NULL,
  pool_id TEXT NOT NULL DEFAULT 'default',
  window_kind TEXT NOT NULL DEFAULT '7d',
  resets_at_ms INTEGER NOT NULL,
  exhausted INTEGER NOT NULL DEFAULT 1,
  updated_ms INTEGER NOT NULL DEFAULT 0,
  machine_id TEXT NOT NULL DEFAULT ''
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

function ensureLedgerMigrations(db) {
  const cols = new Set(db.prepare("PRAGMA table_info(usage_events)").all().map((c) => c.name));
  if (!cols.has("effort")) {
    db.exec("ALTER TABLE usage_events ADD COLUMN effort TEXT NOT NULL DEFAULT '';");
  }
  if (!cols.has("account_id")) {
    db.exec("ALTER TABLE usage_events ADD COLUMN account_id TEXT NOT NULL DEFAULT '';");
  }
  if (!cols.has("latency_ms")) {
    db.exec("ALTER TABLE usage_events ADD COLUMN latency_ms INTEGER NOT NULL DEFAULT 0;");
  }
  if (!cols.has("first_token_ms")) {
    db.exec("ALTER TABLE usage_events ADD COLUMN first_token_ms INTEGER NOT NULL DEFAULT 0;");
  }
  const quotaCols = new Set(db.prepare("PRAGMA table_info(quota_snapshots)").all().map((c) => c.name));
  if (quotaCols.size > 0 && !quotaCols.has("latest_percent")) {
    db.exec("ALTER TABLE quota_snapshots ADD COLUMN latest_percent REAL NOT NULL DEFAULT 0;");
  }
  // 0 means the default bounds: started = resets_at - duration, ended = resets_at.
  // A cycle split by a detected reset stores its real bounds.
  if (quotaCols.size > 0 && !quotaCols.has("started_at_ms")) {
    db.exec("ALTER TABLE quota_snapshots ADD COLUMN started_at_ms INTEGER NOT NULL DEFAULT 0;");
  }
  if (quotaCols.size > 0 && !quotaCols.has("ended_at_ms")) {
    db.exec("ALTER TABLE quota_snapshots ADD COLUMN ended_at_ms INTEGER NOT NULL DEFAULT 0;");
  }
  // Heal any historical cycle prematurely closed by a transient 0% API blip
  // before the cycle itself kept reporting live readings (`observed_at_ms > ended_at_ms`).
  if (quotaCols.has("ended_at_ms") && quotaCols.has("started_at_ms")) {
    const falselyClosed = db.prepare(`
      SELECT snapshot_id, account_id, window_id, resets_at_ms, observed_at_ms, ended_at_ms
      FROM quota_snapshots
      WHERE ended_at_ms > 0 AND observed_at_ms > ended_at_ms
        AND snapshot_id NOT LIKE 'sync:%'
        AND source != 'manual'
    `).all();
    if (falselyClosed.length > 0) {
      const delPhantom = db.prepare(`
        DELETE FROM quota_snapshots
        WHERE account_id = ?
          AND window_id = ?
          AND snapshot_id != ?
          AND snapshot_id NOT LIKE 'sync:%'
          AND source != 'manual'
          AND used_percent = 0
          AND exhausted = 0
          AND observed_at_ms <= ?
          AND resets_at_ms > ?
          AND (started_at_ms = ? OR (started_at_ms > 0 AND started_at_ms < ?))
      `);
      const reopen = db.prepare("UPDATE quota_snapshots SET ended_at_ms = 0 WHERE snapshot_id = ?");
      for (const row of falselyClosed) {
        delPhantom.run(
          row.account_id,
          row.window_id,
          row.snapshot_id,
          row.observed_at_ms,
          row.resets_at_ms,
          row.ended_at_ms,
          row.observed_at_ms,
        );
        reopen.run(row.snapshot_id);
      }
    }
  }
  // Seed LWW manual_quota_marks from any pre-existing manual snapshots on disk.
  const existingManual = db.prepare(`
    SELECT account_id, harness, pool_id, window_kind, resets_at_ms, observed_at_ms, machine_id
    FROM quota_snapshots
    WHERE source = 'manual'
  `).all();
  if (existingManual.length > 0) {
    const seedMark = db.prepare(`
      INSERT OR IGNORE INTO manual_quota_marks (
        mark_key, account_id, harness, pool_id, window_kind, resets_at_ms, exhausted, updated_ms, machine_id
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    for (const row of existingManual) {
      const kind = row.window_kind === "5h" ? "5h" : "7d";
      const pool = String(row.pool_id || "default").trim() || "default";
      const key = manualQuotaMarkKey(row.account_id, pool, kind, row.resets_at_ms);
      seedMark.run(
        key,
        row.account_id,
        row.harness,
        pool,
        kind,
        nonNegInt(row.resets_at_ms),
        nonNegInt(row.observed_at_ms) || Date.now(),
        String(row.machine_id || ""),
      );
    }
  }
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
    ensureLedgerMigrations(db);
    const ver = Number(getMeta(db, "schema_version") || 0);
    if (!ver) {
      setMeta(db, "schema_version", String(LEDGER_SCHEMA_VERSION));
      seedBuiltinPricing(db);
    } else if (ver < LEDGER_SCHEMA_VERSION) {
      setMeta(db, "schema_version", String(LEDGER_SCHEMA_VERSION));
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
      source, external_ref, updated_ms, effort, account_id, latency_ms, first_token_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      updated_ms = excluded.updated_ms,
      effort = CASE WHEN excluded.effort != '' THEN excluded.effort ELSE usage_events.effort END,
      account_id = CASE
        WHEN excluded.account_id LIKE '%:%' THEN excluded.account_id
        WHEN usage_events.account_id = '' AND excluded.account_id != '' THEN excluded.account_id
        ELSE usage_events.account_id
      END,
      latency_ms = CASE
        WHEN usage_events.latency_ms = 0 AND excluded.latency_ms > 0 THEN excluded.latency_ms
        WHEN excluded.source = usage_events.source AND excluded.latency_ms > usage_events.latency_ms THEN excluded.latency_ms
        ELSE usage_events.latency_ms
      END,
      first_token_ms = CASE
        WHEN usage_events.first_token_ms = 0 AND excluded.first_token_ms > 0 THEN excluded.first_token_ms
        ELSE usage_events.first_token_ms
      END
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
      updated_ms = ?,
      effort = CASE WHEN ? != '' THEN ? ELSE effort END,
      account_id = CASE
        WHEN ? LIKE '%:%' THEN ?
        WHEN account_id = '' AND ? != '' THEN ?
        ELSE account_id
      END,
      latency_ms = CASE WHEN latency_ms = 0 AND ? > 0 THEN ? ELSE latency_ms END,
      first_token_ms = CASE WHEN first_token_ms = 0 AND ? > 0 THEN ? ELSE first_token_ms END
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
    const latencyMs = nonNegInt(ev.latencyMs);
    const firstTokenMs = nonNegInt(ev.firstTokenMs);
    const source = String(ev.source || "native");
    const externalRef = String(ev.externalRef || "");
    const effort = String(ev.effort || "").trim().toLowerCase();
    const accountId = String(ev.accountId || "").trim();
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
          effort, effort,
          accountId, accountId, accountId, accountId,
          latencyMs, latencyMs,
          firstTokenMs, firstTokenMs,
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
      effort,
      accountId,
      latencyMs,
      firstTokenMs,
    );
    return { inserted: !existedById, merged: existedById, eventId: ev.eventId };
  }

  return { upsert };
}

// A drop of this many points in used percent means the window was reset, even when
// the reported reset time did not change.
export const RESET_DROP_PCT = 5;

export function quotaResetBucket(windowKind, resetsAtMs) {
  return Math.round(nonNegInt(resetsAtMs) / (windowKind === "7d" ? 3600_000 : 300_000));
}

export function manualQuotaMarkKey(accountId, poolId, windowKind, resetsAtMs) {
  const acc = String(accountId || "").trim();
  const pool = String(poolId || "default").trim() || "default";
  const kind = windowKind === "5h" ? "5h" : "7d";
  return `${acc}:${pool}:${kind}:${quotaResetBucket(kind, resetsAtMs)}`;
}

export function listManualQuotaMarks(db) {
  return db.prepare(`
    SELECT mark_key, account_id, harness, pool_id, window_kind, resets_at_ms, exhausted, updated_ms, machine_id
    FROM manual_quota_marks
    ORDER BY mark_key ASC
  `).all();
}

export function applyManualQuotaMark(db, mark) {
  const acc = String(mark?.accountId || "").trim();
  const h = String(mark?.harness || "").trim();
  const pool = String(mark?.poolId || "default").trim() || "default";
  const kind = mark?.windowKind === "5h" ? "5h" : "7d";
  const endMs = nonNegInt(mark?.resetsAtMs);
  const updatedMs = nonNegInt(mark?.updatedMs);
  if (!acc || !h || endMs <= 0 || updatedMs <= 0) return { applied: false };

  const exhausted = Boolean(mark?.exhausted);
  const machineId = String(mark?.machineId || "").trim();
  const jitterMs = kind === "7d" ? 30 * 60 * 1000 : 5 * 60 * 1000;
  const key = manualQuotaMarkKey(acc, pool, kind, endMs);

  const nearRows = db.prepare(`
    SELECT mark_key, updated_ms, exhausted
    FROM manual_quota_marks
    WHERE mark_key = ?
       OR (account_id = ? AND pool_id = ? AND window_kind = ? AND resets_at_ms BETWEEN ? AND ?)
  `).all(key, acc, pool, kind, endMs - jitterMs, endMs + jitterMs);

  let newestLocal = null;
  for (const r of nearRows) {
    if (!newestLocal || r.updated_ms > newestLocal.updated_ms) newestLocal = r;
  }
  if (newestLocal && newestLocal.updated_ms >= updatedMs) {
    return { applied: false };
  }

  for (const r of nearRows) {
    if (r.mark_key !== key) {
      db.prepare("DELETE FROM manual_quota_marks WHERE mark_key = ?").run(r.mark_key);
    }
  }
  db.prepare(`
    INSERT INTO manual_quota_marks (
      mark_key, account_id, harness, pool_id, window_kind, resets_at_ms, exhausted, updated_ms, machine_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(mark_key) DO UPDATE SET
      harness = excluded.harness,
      resets_at_ms = excluded.resets_at_ms,
      exhausted = excluded.exhausted,
      updated_ms = excluded.updated_ms,
      machine_id = excluded.machine_id
  `).run(key, acc, h, pool, kind, endMs, exhausted ? 1 : 0, updatedMs, machineId);

  db.prepare(`
    DELETE FROM quota_snapshots
    WHERE account_id = ?
      AND pool_id = ?
      AND window_kind = ?
      AND source = 'manual'
      AND resets_at_ms BETWEEN ? AND ?
  `).run(acc, pool, kind, endMs - jitterMs, endMs + jitterMs);

  if (exhausted) {
    const windowId = `manual:${pool}:${kind}`;
    const bucket = quotaResetBucket(kind, endMs);
    const snapshotId = `${acc}:${windowId}:${bucket}`;
    db.prepare(`
      INSERT INTO quota_snapshots (
        snapshot_id, account_id, harness, pool_id, window_kind, window_id,
        duration_sec, resets_at_ms, observed_at_ms, used_percent, latest_percent,
        exhausted, plan, source, machine_id, started_at_ms, ended_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 100, 100, 1, '', 'manual', ?, 0, 0)
      ON CONFLICT(snapshot_id) DO UPDATE SET
        resets_at_ms = excluded.resets_at_ms,
        observed_at_ms = excluded.observed_at_ms,
        used_percent = 100,
        latest_percent = 100,
        exhausted = 1,
        source = 'manual',
        machine_id = excluded.machine_id,
        started_at_ms = 0,
        ended_at_ms = 0
    `).run(snapshotId, acc, h, pool, kind, windowId, kind === "7d" ? 7 * 86400 : 5 * 3600, endMs, endMs, machineId);
  }
  const changedEffect = !newestLocal || Boolean(newestLocal.exhausted) !== exhausted;
  return { applied: true, changed: changedEffect, exhausted, markKey: key };
}

export function createQuotaWriter(db) {
  const findNearStmt = db.prepare(`
    SELECT snapshot_id, resets_at_ms, observed_at_ms, used_percent, latest_percent, exhausted, plan, source, ended_at_ms
    FROM quota_snapshots
    WHERE account_id = ?
      AND window_id = ?
      AND resets_at_ms BETWEEN ? AND ?
      AND snapshot_id NOT LIKE 'sync:%'
      AND source != 'manual'
    ORDER BY ABS(resets_at_ms - ?) ASC, ended_at_ms = 0 DESC, observed_at_ms DESC
    LIMIT 1
  `);

  // The cycle currently being filled for this window: the newest one not closed by a reset.
  const findOpenStmt = db.prepare(`
    SELECT snapshot_id, resets_at_ms, observed_at_ms, used_percent, latest_percent, exhausted, started_at_ms
    FROM quota_snapshots
    WHERE account_id = ? AND window_id = ? AND ended_at_ms = 0
      AND snapshot_id NOT LIKE 'sync:%'
      AND source != 'manual'
    ORDER BY observed_at_ms DESC
    LIMIT 1
  `);

  const closeStmt = db.prepare("UPDATE quota_snapshots SET ended_at_ms = ? WHERE snapshot_id = ?");
  const reopenStmt = db.prepare("UPDATE quota_snapshots SET ended_at_ms = 0 WHERE snapshot_id = ?");
  const setStartStmt = db.prepare("UPDATE quota_snapshots SET started_at_ms = ? WHERE snapshot_id = ?");
  const deleteByIdStmt = db.prepare("DELETE FROM quota_snapshots WHERE snapshot_id = ?");
  const deletePhantomByStartStmt = db.prepare(`
    DELETE FROM quota_snapshots
    WHERE account_id = ?
      AND window_id = ?
      AND snapshot_id != ?
      AND snapshot_id NOT LIKE 'sync:%'
      AND source != 'manual'
      AND started_at_ms = ?
      AND used_percent = 0
      AND exhausted = 0
  `);

  const updateStmt = db.prepare(`
    UPDATE quota_snapshots SET
      resets_at_ms = CASE WHEN ? >= observed_at_ms THEN ? ELSE resets_at_ms END,
      observed_at_ms = MAX(observed_at_ms, ?),
      used_percent = MAX(used_percent, ?),
      latest_percent = CASE WHEN ? >= observed_at_ms THEN ? ELSE latest_percent END,
      exhausted = MAX(exhausted, ?),
      plan = CASE WHEN ? != '' THEN ? ELSE plan END,
      source = CASE WHEN source = 'live' OR ? = 'live' THEN 'live' ELSE source END
    WHERE snapshot_id = ?
  `);

  const insertStmt = db.prepare(`
    INSERT INTO quota_snapshots (
      snapshot_id, account_id, harness, pool_id, window_kind, window_id,
      duration_sec, resets_at_ms, observed_at_ms, used_percent, latest_percent,
      exhausted, plan, source, machine_id, started_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(snapshot_id) DO UPDATE SET
      observed_at_ms = MAX(quota_snapshots.observed_at_ms, excluded.observed_at_ms),
      used_percent = MAX(quota_snapshots.used_percent, excluded.used_percent),
      latest_percent = CASE WHEN excluded.observed_at_ms >= quota_snapshots.observed_at_ms THEN excluded.latest_percent ELSE quota_snapshots.latest_percent END,
      exhausted = MAX(quota_snapshots.exhausted, excluded.exhausted),
      plan = CASE WHEN excluded.plan != '' THEN excluded.plan ELSE quota_snapshots.plan END
  `);

  const deleteManualStmt = db.prepare(`
    DELETE FROM quota_snapshots
    WHERE account_id = ?
      AND pool_id = ?
      AND window_kind = ?
      AND source = 'manual'
      AND resets_at_ms BETWEEN ? AND ?
  `);

  function record(snap) {
    const accountId = String(snap?.accountId || "").trim();
    const harness = String(snap?.harness || "").trim();
    const windowKind = String(snap?.windowKind || "").trim();
    const windowId = String(snap?.windowId || "").trim();
    const resetsAtMs = nonNegInt(snap?.resetsAtMs);
    const observedAtMs = nonNegInt(snap?.observedAtMs) || Date.now();
    const durationSec = nonNegInt(snap?.durationSec) || (windowKind === "7d" ? 7 * 86400 : 5 * 3600);
    const pct = Number(snap?.usedPercent);
    if (!accountId || !harness || !windowKind || !windowId || resetsAtMs <= 0 || !Number.isFinite(pct)) {
      return { recorded: false };
    }
    const clampedPct = Math.max(0, Math.min(100, pct));
    const exhausted = (snap?.exhausted || clampedPct >= 99.5) ? 1 : 0;
    const poolId = String(snap?.poolId || "default").trim() || "default";
    const plan = String(snap?.plan || "").trim();
    const source = String(snap?.source || "live").trim() || "live";
    const machineId = String(snap?.machineId || "").trim();
    const jitterMs = windowKind === "7d" ? 30 * 60 * 1000 : 5 * 60 * 1000;

    const update = (row) => {
      updateStmt.run(
        observedAtMs,
        resetsAtMs,
        observedAtMs,
        clampedPct,
        observedAtMs,
        clampedPct,
        exhausted,
        plan,
        plan,
        source,
        row.snapshot_id,
      );
      return { recorded: true, updated: true, snapshotId: row.snapshot_id };
    };

    // A reset ends the open cycle at its last reading before the reset; the new cycle
    // starts there. Two signs of a reset: used percent fell (90% -> 10%) under the same
    // reset time, or a later reset time showed up before the open cycle's own reset.
    let startedAtMs = 0;
    const open = findOpenStmt.get(accountId, windowId);
    if (open) {
      const sameReset = Math.abs(open.resets_at_ms - resetsAtMs) <= jitterMs;
      const newer = observedAtMs > open.observed_at_ms;
      const dropped = sameReset && newer && clampedPct <= open.latest_percent - RESET_DROP_PCT;
      const earlyReset = !sameReset && newer
        && resetsAtMs > open.resets_at_ms + jitterMs
        && open.resets_at_ms > observedAtMs;
      if (sameReset && !dropped) return update(open);
      // An unstarted idle window (0% used) reports a rolling reset time (`now + duration`)
      // on every poll until the first request lands; slide it forward in place instead of
      // closing it and spawning dead 0% cycles.
      if (earlyReset && open.used_percent === 0 && !open.exhausted) {
        const pinned = resetsAtMs - durationSec * 1000;
        if (open.started_at_ms > 0 && pinned >= open.started_at_ms) {
          setStartStmt.run(0, open.snapshot_id);
        }
        return update(open);
      }
      if (dropped || earlyReset) {
        // A new reset time pins the new window's start (reset - duration); a drop under
        // the same reset time only tells us the reset came after the last reading.
        const pinned = earlyReset ? resetsAtMs - durationSec * 1000 : 0;
        startedAtMs = Math.min(observedAtMs, Math.max(open.observed_at_ms, pinned));
        closeStmt.run(startedAtMs, open.snapshot_id);
      }
    }
    if (!startedAtMs) {
      // A late or out-of-order reading of an older cycle.
      const existing = findNearStmt.get(accountId, windowId, resetsAtMs - jitterMs, resetsAtMs + jitterMs, resetsAtMs);
      if (existing) {
        // If this cycle was prematurely closed by a transient 0% API blip and is still
        // reporting live afterwards, reopen it and remove the phantom 0% row.
        if (existing.ended_at_ms > 0 && observedAtMs > existing.ended_at_ms) {
          reopenStmt.run(existing.snapshot_id);
          deletePhantomByStartStmt.run(accountId, windowId, existing.snapshot_id, existing.ended_at_ms);
          if (open && open.snapshot_id !== existing.snapshot_id
            && open.used_percent === 0 && !open.exhausted
            && open.observed_at_ms <= observedAtMs
            && open.resets_at_ms > existing.resets_at_ms + jitterMs) {
            deleteByIdStmt.run(open.snapshot_id);
          }
        }
        return update(existing);
      }
    }

    const bucket = Math.round(resetsAtMs / (windowKind === "7d" ? 3600_000 : 300_000));
    const snapshotId = `${accountId}:${windowId}:${bucket}${startedAtMs ? `:s${startedAtMs}` : ""}`;
    insertStmt.run(
      snapshotId,
      accountId,
      harness,
      poolId,
      windowKind,
      windowId,
      durationSec,
      resetsAtMs,
      observedAtMs,
      clampedPct,
      clampedPct,
      exhausted,
      plan,
      source,
      machineId,
      startedAtMs,
    );
    return { recorded: true, updated: false, snapshotId, reset: startedAtMs > 0 };
  }

  function setManualExhausted({ accountId, harness, poolId = "default", windowKind = "7d", resetsAtMs, exhausted = true, machineId = "", updatedMs = Date.now() } = {}) {
    const acc = String(accountId || "").trim();
    const h = String(harness || "").trim();
    const pool = String(poolId || "default").trim() || "default";
    const kind = windowKind === "5h" ? "5h" : "7d";
    const endMs = nonNegInt(resetsAtMs);
    if (!acc || !h || endMs <= 0) return { changed: false };
    const jitterMs = kind === "7d" ? 30 * 60 * 1000 : 5 * 60 * 1000;
    const key = manualQuotaMarkKey(acc, pool, kind, endMs);
    const tsUpdatedMs = nonNegInt(updatedMs) || Date.now();

    const nearMarks = db.prepare(`
      SELECT mark_key, updated_ms
      FROM manual_quota_marks
      WHERE mark_key = ?
         OR (account_id = ? AND pool_id = ? AND window_kind = ? AND resets_at_ms BETWEEN ? AND ?)
    `).all(key, acc, pool, kind, endMs - jitterMs, endMs + jitterMs);
    // Ensure a local manual toggle always advances past any previous timestamp.
    const maxPrev = nearMarks.reduce((m, r) => Math.max(m, Number(r.updated_ms) || 0), 0);
    const finalUpdatedMs = Math.max(tsUpdatedMs, maxPrev + 1);
    for (const r of nearMarks) {
      if (r.mark_key !== key) {
        db.prepare("DELETE FROM manual_quota_marks WHERE mark_key = ?").run(r.mark_key);
      }
    }
    db.prepare(`
      INSERT INTO manual_quota_marks (
        mark_key, account_id, harness, pool_id, window_kind, resets_at_ms, exhausted, updated_ms, machine_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(mark_key) DO UPDATE SET
        harness = excluded.harness,
        resets_at_ms = excluded.resets_at_ms,
        exhausted = excluded.exhausted,
        updated_ms = excluded.updated_ms,
        machine_id = excluded.machine_id
    `).run(key, acc, h, pool, kind, endMs, exhausted ? 1 : 0, finalUpdatedMs, String(machineId || "").trim());

    if (!exhausted) {
      const info = deleteManualStmt.run(acc, pool, kind, endMs - jitterMs, endMs + jitterMs);
      return { changed: Number(info.changes) > 0, exhausted: false, markKey: key };
    }
    deleteManualStmt.run(acc, pool, kind, endMs - jitterMs, endMs + jitterMs);
    const windowId = `manual:${pool}:${kind}`;
    const bucket = quotaResetBucket(kind, endMs);
    const snapshotId = `${acc}:${windowId}:${bucket}`;
    insertStmt.run(
      snapshotId,
      acc,
      h,
      pool,
      kind,
      windowId,
      kind === "7d" ? 7 * 86400 : 5 * 3600,
      endMs,
      endMs,
      100,
      100,
      1,
      "",
      "manual",
      String(machineId || "").trim(),
      0,
    );
    return { changed: true, exhausted: true, snapshotId, markKey: key };
  }

  return { record, setManualExhausted };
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
