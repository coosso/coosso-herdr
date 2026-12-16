// Strict READ-ONLY bridge from ~/.cc-switch/cc-switch.db into Herdr's
// standalone ledger.db. Never opens cc-switch.db for writing and never imports
// echoed `sync:*` rows.
//
// Responsibilities:
// 1. Read-only sync of CC Switch's model_pricing rate card into ledger.db.
// 2. One-time migration of CC Switch's sealed historical usage_daily_rollups
//    with explicit per-harness rollup_cutoffs (zero overlap with events).
// 3. Incremental read-only backfill of proxy_request_logs (capturing pruned
//    transcripts, pure proxy calls, copilot/dsh/etc., and enriching native
//    events with CC Switch's exact computed USD cost via cross-source dedup).
import { createHash } from "node:crypto";
import { access, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadAccountResolver } from "./account-resolver.mjs";
import { loadPricingIndex, providerOf, syncPricingFromCcSwitch } from "./pricing.mjs";
import {
  createEventWriter,
  createRollupWriter,
  getCursor,
  getMeta,
  getRollupCutoffs,
  setCursor,
  setMeta,
  setRollupCutoff,
  utcDay,
} from "./schema.mjs";

const CCSWITCH_REL = [".cc-switch", "cc-switch.db"];
const HARNESS_MAP = { agy: "antigravity" };
const BRIDGE_VERSION = 2;

const nonNegInt = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const nonNegFloat = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

export function ccSwitchDbPath(home = os.homedir()) {
  return path.join(home, ...CCSWITCH_REL);
}

export function harnessOfCcSwitch(appType) {
  const key = String(appType ?? "").trim();
  return HARNESS_MAP[key] ?? (key || "unknown");
}

// input_token_semantics === 1 (Codex): input_tokens already includes cache_read_tokens.
export function freshInputTokens(input, cacheRead, semantics) {
  const inp = nonNegInt(input);
  const cr = nonNegInt(cacheRead);
  return Number(semantics) === 1 ? Math.max(0, inp - cr) : inp;
}

/**
 * Produces a canonical event_id aligned with native ingestors where possible so
 * overlapping Claude and Antigravity records merge by primary key directly.
 */
export function canonicalCcSwitchEventId(appType, requestId) {
  const harness = harnessOfCcSwitch(appType);
  const raw = String(requestId ?? "").trim();
  if (!raw) return null;
  if (harness === "claude" && raw.startsWith("session:")) {
    const id = raw.slice("session:".length);
    if (id) return `claude:${id}`;
  }
  if (harness === "antigravity") {
    const m = /^agy:([^:]+):(\d+)$/.exec(raw);
    if (m) return `antigravity:${m[1]}:${m[2]}`;
  }
  if (harness === "dsh" && raw.startsWith("dsh:")) {
    return raw;
  }
  if (harness === "copilot" && raw.startsWith("copilot:")) {
    return raw;
  }
  return `ccswitch:${raw}`;
}

function rollupIdFor(machineId, r) {
  const h = createHash("sha256");
  for (const part of [
    machineId,
    r.date,
    r.app_type,
    r.provider_id,
    r.model,
    r.request_model ?? "",
    r.pricing_model ?? "",
  ]) {
    h.update(String(part ?? ""));
    h.update("\u0000");
  }
  return `ccr:${h.digest("hex").slice(0, 24)}`;
}

async function dbFingerprint(dbFile) {
  const info = await stat(dbFile);
  let wal = null;
  try {
    wal = await stat(`${dbFile}-wal`);
  } catch {
    // No WAL file.
  }
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${wal?.size ?? 0}:${wal?.mtimeMs ?? 0}`;
}

/**
 * One-time sealed historical migration of CC Switch's usage_daily_rollups and
 * initial pricing import. Must run BEFORE the first native scan so rollup
 * cutoffs prevent double-counting overlapping historical dates.
 */
export async function migrateCcSwitchRollupsOnce(ledgerDb, { home = os.homedir(), machineId, dbFile } = {}) {
  if (!machineId) throw new Error("migrateCcSwitchRollupsOnce requires machineId");
  const file = dbFile ?? ccSwitchDbPath(home);
  try {
    await access(file);
  } catch {
    return { available: false, migrated: false, rollupsImported: 0, pricingSynced: 0 };
  }

  const already = getMeta(ledgerDb, "ccswitch_rollups_migrated") === "1";
  const pricingSynced = await syncPricingFromCcSwitch(ledgerDb, file);
  if (already) {
    return { available: true, migrated: false, rollupsImported: 0, pricingSynced };
  }

  let cc;
  let rollupsImported = 0;
  try {
    cc = new DatabaseSync(file, { readOnly: true });
    const rollups = cc.prepare(`
      SELECT date, app_type, provider_id, model, request_model, pricing_model,
             request_count, input_tokens, output_tokens, cache_read_tokens,
             cache_creation_tokens, total_cost_usd, input_token_semantics
      FROM usage_daily_rollups
      WHERE provider_id NOT LIKE 'sync:%'
    `).all();

    const writer = createRollupWriter(ledgerDb);
    const maxByHarness = new Map();
    const nowMs = Date.now();

    ledgerDb.exec("BEGIN IMMEDIATE;");
    try {
      for (const r of rollups) {
        const harness = harnessOfCcSwitch(r.app_type);
        const date = String(r.date ?? "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        const model = String(r.pricing_model || r.model || "unknown");
        const inputTokens = freshInputTokens(r.input_tokens, r.cache_read_tokens, r.input_token_semantics);
        const ok = writer.upsert({
          rollupId: rollupIdFor(machineId, r),
          machineId,
          date,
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
          source: "ccswitch",
          updatedMs: nowMs,
        });
        if (ok) {
          rollupsImported += 1;
          const prevMax = maxByHarness.get(harness);
          if (!prevMax || date > prevMax) maxByHarness.set(harness, date);
        }
      }
      for (const [harness, maxDate] of maxByHarness) {
        setRollupCutoff(ledgerDb, machineId, harness, maxDate);
      }
      setMeta(ledgerDb, "ccswitch_rollups_migrated", "1");
      ledgerDb.exec("COMMIT;");
    } catch (err) {
      ledgerDb.exec("ROLLBACK;");
      throw err;
    }
  } finally {
    try { cc?.close(); } catch { /* best effort */ }
  }

  return { available: true, migrated: true, rollupsImported, pricingSynced };
}

/**
 * Incrementally reads new proxy_request_logs from CC Switch (strictly read-only),
 * skipping echoed `sync:*` rows and dates already covered by sealed rollups.
 * Deduplicates against native events by canonical event_id and cross-source
 * content match, enriching native events with CC Switch's exact USD cost.
 */
export async function bridgeCcSwitchLogs(ledgerDb, { home = os.homedir(), machineId, dbFile, force = false, resolver = null } = {}) {
  if (!machineId) throw new Error("bridgeCcSwitchLogs requires machineId");
  const file = dbFile ?? ccSwitchDbPath(home);
  try {
    await access(file);
  } catch {
    return { available: false, skipped: true, inserted: 0, merged: 0, pricingSynced: 0 };
  }

  const fingerprint = await dbFingerprint(file);
  const cursorKey = "ccswitch:bridge";
  const prev = getCursor(ledgerDb, cursorKey);
  if (!force && prev && prev.v === BRIDGE_VERSION && prev.fingerprint === fingerprint
    && getMeta(ledgerDb, "ccswitch_rollups_migrated") === "1") {
    return { available: true, skipped: true, inserted: 0, merged: 0, pricingSynced: 0 };
  }

  const pricingSynced = await syncPricingFromCcSwitch(ledgerDb, file);
  const pricing = loadPricingIndex(ledgerDb);
  const cutoffs = getRollupCutoffs(ledgerDb, machineId);
  const writer = createEventWriter(ledgerDb);

  const lastRowId = (!force && prev?.v === BRIDGE_VERSION) ? nonNegInt(prev.lastRowId) : 0;
  // Look back 2 hours on created_at for incremental reads so late session syncs are caught.
  const lookbackSec = (!force && prev?.v === BRIDGE_VERSION && prev.maxCreatedAt)
    ? Math.max(0, nonNegInt(prev.maxCreatedAt) - 7200)
    : 0;

  let cc;
  let inserted = 0;
  let merged = 0;
  let maxRowId = lastRowId;
  let maxCreatedAt = nonNegInt(prev?.maxCreatedAt);

  try {
    cc = new DatabaseSync(file, { readOnly: true });
    const ccCols = new Set(cc.prepare("PRAGMA table_info(proxy_request_logs)").all().map((col) => col.name));
    const latExpr = ccCols.has("latency_ms") ? "latency_ms" : "0 AS latency_ms";
    const ttftExpr = ccCols.has("first_token_ms") ? "first_token_ms" : "0 AS first_token_ms";
    const rows = lastRowId > 0
      ? cc.prepare(`
          SELECT rowid, request_id, provider_id, app_type, model, pricing_model,
                 session_id, created_at, input_token_semantics, input_tokens,
                 output_tokens, cache_read_tokens, cache_creation_tokens,
                 total_cost_usd, data_source, ${latExpr}, ${ttftExpr}
          FROM proxy_request_logs
          WHERE request_id NOT LIKE 'sync:%'
            AND (rowid > ? OR created_at >= ?)
          ORDER BY rowid ASC
        `).all(lastRowId, lookbackSec)
      : cc.prepare(`
          SELECT rowid, request_id, provider_id, app_type, model, pricing_model,
                 session_id, created_at, input_token_semantics, input_tokens,
                 output_tokens, cache_read_tokens, cache_creation_tokens,
                 total_cost_usd, data_source, ${latExpr}, ${ttftExpr}
          FROM proxy_request_logs
          WHERE request_id NOT LIKE 'sync:%'
          ORDER BY rowid ASC
        `).all();

    const activeResolver = rows.length > 0 ? (resolver ?? await loadAccountResolver(home)) : null;
    const resolveAccount = (harness, sessionId, tsMs) => {
      if (!activeResolver) return "";
      if (harness === "claude") return activeResolver.resolveClaudeAccount("");
      if (harness === "codex") return activeResolver.resolveCodexAccount("");
      if (harness === "antigravity") return activeResolver.resolveAgyAccount({ conversationId: sessionId, tsMs });
      return "";
    };

    const nowMs = Date.now();
    ledgerDb.exec("BEGIN IMMEDIATE;");
    try {
      for (const c of rows) {
        const rid = nonNegInt(c.rowid);
        if (rid > maxRowId) maxRowId = rid;
        const createdSec = nonNegInt(c.created_at);
        if (createdSec > maxCreatedAt) maxCreatedAt = createdSec;
        if (createdSec <= 0) continue;

        const tsMs = createdSec * 1000;
        const harness = harnessOfCcSwitch(c.app_type);
        const cutoff = cutoffs.get(harness);
        if (cutoff && utcDay(tsMs) <= cutoff) continue;

        const model = String(c.pricing_model || c.model || "unknown");
        const inputTokens = freshInputTokens(c.input_tokens, c.cache_read_tokens, c.input_token_semantics);
        const outputTokens = nonNegInt(c.output_tokens);
        const cacheReadTokens = nonNegInt(c.cache_read_tokens);
        const cacheWriteTokens = nonNegInt(c.cache_creation_tokens);
        const ccCost = nonNegFloat(c.total_cost_usd);
        const costUsd = ccCost > 0
          ? ccCost
          : pricing.calculateCost(model, {
            input: inputTokens,
            output: outputTokens,
            cacheRead: cacheReadTokens,
            cacheWrite: cacheWriteTokens,
          });
        if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0 && costUsd === 0) continue;

        const eventId = canonicalCcSwitchEventId(c.app_type, c.request_id);
        if (!eventId) continue;

        const latencyMs = nonNegInt(c.latency_ms);
        const firstTokenMs = nonNegInt(c.first_token_ms);
        const sessionId = String(c.session_id || "ccswitch-proxy");

        const res = writer.upsert({
          eventId,
          machineId,
          tsMs,
          harness,
          provider: providerOf(model, harness),
          model,
          sessionId,
          project: "unknown",
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens: 0,
          costUsd,
          costSource: ccCost > 0 ? "ccswitch" : (costUsd > 0 ? "pricing" : "none"),
          latencyMs,
          firstTokenMs: (latencyMs === 0 || firstTokenMs <= latencyMs) ? firstTokenMs : 0,
          source: "ccswitch",
          externalRef: String(c.request_id || ""),
          accountId: resolveAccount(harness, sessionId, tsMs),
          updatedMs: nowMs,
        }, { matchCrossSource: true, matchWindowMs: 15_000 });
        if (res.inserted) inserted += 1;
        else if (res.merged) merged += 1;
      }

      setCursor(ledgerDb, cursorKey, {
        v: BRIDGE_VERSION,
        fingerprint,
        lastRowId: maxRowId,
        maxCreatedAt,
      }, nowMs);
      ledgerDb.exec("COMMIT;");
    } catch (err) {
      ledgerDb.exec("ROLLBACK;");
      throw err;
    }
  } finally {
    try { cc?.close(); } catch { /* best effort */ }
  }

  return { available: true, skipped: false, inserted, merged, pricingSynced };
}
