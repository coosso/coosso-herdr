// Fast projection from Herdr's standalone ledger.db into Insights snapshot rows.
// Dynamically re-buckets UTC timestamps into the statistics time zone (the
// helper's local zone, see time-zone.mjs), preserves per-machine separation for combined and
// single-machine views, and exposes full project/active-time metadata.
import { localDay } from "../stats/core/util.mjs";
import { listMachines } from "./schema.mjs";

const localHourKey = (ms) => {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "00" : String(d.getHours()).padStart(2, "0");
};

// Two requests in one session this close count as time spent working; a longer
// gap is the session sitting idle.
export const ACTIVE_GAP_MS = 10 * 60 * 1000;

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const usd = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

const MIN_LATENCY_MS = 100;
const MAX_LATENCY_MS = 60 * 60 * 1000;
const MAX_TTFT_MS = 10 * 60 * 1000;
const SPEED_MIN_OUTPUT_TOKENS = 100;
const SPEED_MIN_GENERATION_MS = 100;
const SPEED_ESTIMATE_MIN_OUTPUT_TOKENS = 200;
const SPEED_ESTIMATE_MIN_DURATION_MS = 1000;
const SPEED_MAX_TPS = 10_000;

function quantizeTimingMs(ms) {
  if (ms < 1000) return Math.max(50, Math.round(ms / 50) * 50);
  if (ms < 5000) return Math.round(ms / 100) * 100;
  if (ms < 20000) return Math.round(ms / 500) * 500;
  if (ms < 60000) return Math.round(ms / 2000) * 2000;
  return Math.round(ms / 5000) * 5000;
}

function recordRowTiming(row, output, latencyMs, firstTokenMs) {
  const hasLat = latencyMs >= MIN_LATENCY_MS && latencyMs <= MAX_LATENCY_MS;
  const hasTtft = firstTokenMs > 0 && firstTokenMs <= MAX_TTFT_MS && (!hasLat || firstTokenMs <= latencyMs);
  if (!hasLat && !hasTtft) return;
  if (!row.timing) {
    row.timing = {
      ttftSum: 0,
      ttftCount: 0,
      ttftBins: {},
      latencySum: 0,
      latencyCount: 0,
      speedOut: 0,
      speedGenMs: 0,
      speedCount: 0,
      estSpeedOut: 0,
      estSpeedMs: 0,
      estSpeedCount: 0,
    };
  }
  const tm = row.timing;
  if (hasTtft) {
    tm.ttftSum += firstTokenMs;
    tm.ttftCount += 1;
    const bin = quantizeTimingMs(firstTokenMs);
    tm.ttftBins[bin] = (tm.ttftBins[bin] || 0) + 1;
  }
  if (hasLat) {
    tm.latencySum += latencyMs;
    tm.latencyCount += 1;
    if (hasTtft) {
      const genMs = latencyMs - firstTokenMs;
      if (output >= SPEED_MIN_OUTPUT_TOKENS && genMs >= SPEED_MIN_GENERATION_MS
        && output * 1000 <= SPEED_MAX_TPS * genMs) {
        tm.speedOut += output;
        tm.speedGenMs += genMs;
        tm.speedCount += 1;
      }
    }
    if (output >= SPEED_ESTIMATE_MIN_OUTPUT_TOKENS && latencyMs >= SPEED_ESTIMATE_MIN_DURATION_MS
      && output * 1000 <= SPEED_MAX_TPS * latencyMs) {
      tm.estSpeedOut += output;
      tm.estSpeedMs += latencyMs;
      tm.estSpeedCount += 1;
    }
  }
}

function addTokens(into, tk) {
  into.input += tk.input;
  into.output += tk.output;
  into.cacheRead += tk.cacheRead;
  into.cacheWrite += tk.cacheWrite;
  into.reasoning += tk.reasoning;
  into.total += tk.total;
}

/**
 * Builds a stable map from machine_id -> label used by Insights rows.
 * Local machine maps to `null` (THIS_COMPUTER). Remote machines map to their
 * display_name, disambiguated with a short ID suffix only if two distinct
 * remote machines share an identical display name.
 */
export function buildMachineLabels(machines) {
  const nameCounts = new Map();
  for (const m of machines) {
    if (m.is_local || m.hidden) continue;
    const key = String(m.display_name || m.machine_id).toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const labels = new Map();
  for (const m of machines) {
    if (m.is_local) {
      labels.set(m.machine_id, null);
      continue;
    }
    const base = String(m.display_name || m.machine_id);
    const dup = (nameCounts.get(base.toLowerCase()) ?? 0) > 1;
    labels.set(m.machine_id, dup ? `${base} (${m.machine_id.slice(-4)})` : base);
  }
  return labels;
}

/**
 * Projects all usage_events and usage_rollups in ledger.db into Insights rows
 * with statistics-time-zone day bucketing and hourly sub-buckets.
 */
export function rowsFromLedger(db) {
  const machines = listMachines(db);
  const hiddenIds = new Set(machines.filter((m) => m.hidden).map((m) => m.machine_id));
  const labels = buildMachineLabels(machines);

  const rows = new Map();
  const rowFor = (day, session, harness, provider, model, machine, project) => {
    const key = [machine ?? "", day, session, model].join("\u0000");
    let row = rows.get(key);
    if (!row) {
      row = {
        day,
        session,
        harness,
        provider,
        model,
        machine: machine ?? null,
        project: project || "unknown",
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
        messages: 0,
        cost: 0,
        activeMs: 0,
        longestTaskMs: 0,
        firstMs: 0,
        lastMs: 0,
        busyMs: 0,
      };
      rows.set(key, row);
    } else if ((row.project === "unknown" || !row.project) && project && project !== "unknown") {
      row.project = project;
    }
    return row;
  };

  const eventCols = new Set(db.prepare("PRAGMA table_info(usage_events)").all().map((c) => c.name));
  const latExpr = eventCols.has("latency_ms") ? "latency_ms" : "0 AS latency_ms";
  const ttftExpr = eventCols.has("first_token_ms") ? "first_token_ms" : "0 AS first_token_ms";
  const eventsStmt = db.prepare(`
    SELECT machine_id, ts_ms, harness, provider, model, session_id, project,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           reasoning_tokens, cost_usd, active_ms, ${latExpr}, ${ttftExpr}
    FROM usage_events
    ORDER BY ts_ms
  `);
  const sessionLast = new Map();
  for (const ev of eventsStmt.iterate()) {
    if (hiddenIds.has(ev.machine_id)) continue;
    const machine = labels.has(ev.machine_id) ? labels.get(ev.machine_id) : ev.machine_id;
    const ms = num(ev.ts_ms);
    if (ms <= 0) continue;
    const day = localDay(ms);
    const harness = ev.harness || "unknown";
    const provider = ev.provider || "unknown";
    const model = ev.model || "unknown";
    const session = `${harness}:${ev.session_id || "default"}`;
    const row = rowFor(day, session, harness, provider, model, machine, ev.project);

    const input = num(ev.input_tokens);
    const output = num(ev.output_tokens);
    const cacheRead = num(ev.cache_read_tokens);
    const cacheWrite = num(ev.cache_write_tokens);
    const reasoning = num(ev.reasoning_tokens);
    const tk = { input, output, cacheRead, cacheWrite, reasoning, total: input + output + cacheRead + cacheWrite };
    const cost = usd(ev.cost_usd);
    const act = num(ev.active_ms);

    addTokens(row.tokens, tk);
    row.messages += 1;
    row.cost += cost;
    row.activeMs += act;
    if (act > row.longestTaskMs) row.longestTaskMs = act;
    recordRowTiming(row, output, num(ev.latency_ms), num(ev.first_token_ms));
    if (!row.firstMs || ms < row.firstMs) row.firstMs = ms;
    if (ms > row.lastMs) row.lastMs = ms;
    const sessionKey = `${ev.machine_id}\u0000${session}`;
    const previous = sessionLast.get(sessionKey);
    const busyDelta = previous !== undefined && ms - previous > 0 && ms - previous <= ACTIVE_GAP_MS ? ms - previous : 0;
    if (busyDelta > 0) row.busyMs += busyDelta;
    sessionLast.set(sessionKey, ms);

    const hh = localHourKey(ms);
    if (!row.hourly) row.hourly = {};
    let slot = row.hourly[hh];
    if (!slot) {
      slot = {
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
        messages: 0,
        cost: 0,
        busyMs: 0,
      };
      row.hourly[hh] = slot;
    }
    addTokens(slot.tokens, tk);
    slot.messages += 1;
    slot.cost += cost;
    slot.busyMs += busyDelta;
  }

  const rollupsStmt = db.prepare(`
    SELECT machine_id, date, harness, provider, model, request_count,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           reasoning_tokens, cost_usd
    FROM usage_rollups
  `);
  for (const r of rollupsStmt.iterate()) {
    if (hiddenIds.has(r.machine_id)) continue;
    const machine = labels.has(r.machine_id) ? labels.get(r.machine_id) : r.machine_id;
    const harness = r.harness || "unknown";
    const provider = r.provider || "unknown";
    const model = r.model || "unknown";
    const session = machine
      ? `${harness}:rollup-${r.date}-${machine}`
      : `${harness}:rollup-${r.date}`;
    const row = rowFor(r.date, session, harness, provider, model, machine, "unknown");

    const input = num(r.input_tokens);
    const output = num(r.output_tokens);
    const cacheRead = num(r.cache_read_tokens);
    const cacheWrite = num(r.cache_write_tokens);
    const reasoning = num(r.reasoning_tokens);
    addTokens(row.tokens, {
      input,
      output,
      cacheRead,
      cacheWrite,
      reasoning,
      total: input + output + cacheRead + cacheWrite,
    });
    row.messages += num(r.request_count);
    row.cost += usd(r.cost_usd);
  }

  return [...rows.values()].filter((r) => r.tokens.total > 0 || r.messages > 0 || r.cost > 0);
}

/** Builds a complete snapshot object from ledger.db ready for mergeSnapshots / deriveDashboard. */
export function snapshotFromLedger(db, baseSnapshot = {}, { touchTimestamps = false } = {}) {
  const rows = rowsFromLedger(db);
  const nowIso = touchTimestamps ? new Date().toISOString() : (baseSnapshot?.generatedAt ?? new Date().toISOString());
  return {
    ...baseSnapshot,
    version: 1,
    generatedAt: nowIso,
    lastScanAt: nowIso,
    lastCompletedScanAt: nowIso,
    savedAt: nowIso,
    rows,
    dataSource: "ledger",
  };
}
