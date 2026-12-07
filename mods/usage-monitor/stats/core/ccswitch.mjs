// Insights' numbers from CC Switch (~/.cc-switch/cc-switch.db) instead of its
// own transcript scan. CC Switch copies every model call as it happens (from
// its proxy and from the agents' session logs) and rolls calls older than about
// 30 days into daily totals, so it still has the calls whose transcripts Claude
// Code has since deleted. Insights' own rows only lend what CC Switch doesn't
// record: a session's project folder and its active time.
//
// Node only (runs in the presenter). Read-only: `sqlite3 -readonly`.
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { localDay } from "./util.mjs";

export const CCSWITCH_DB = [".cc-switch", "cc-switch.db"];

// CC Switch's app_type -> Insights' harness id.
const HARNESS = { agy: "antigravity" };
const harnessOf = (app) => HARNESS[app] ?? app;

// The model's maker, as Insights' own adapters name it.
const PROVIDERS = [
  [/claude|opus|sonnet|haiku|fable/i, "anthropic"],
  [/gpt|codex|^o\d/i, "openai"],
  [/gemini/i, "google"],
  [/deepseek/i, "deepseek"],
  [/glm/i, "zhipu"],
  [/minimax/i, "minimax"],
];
export function providerOf(model, app) {
  return PROVIDERS.find(([re]) => re.test(model ?? ""))?.[1] ?? app ?? "unknown";
}

// input_token_semantics 1 (Codex): input already includes the cached tokens.
export function freshInput(input, cacheRead, semantics) {
  return semantics === 1 ? Math.max(0, input - cacheRead) : input;
}

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const usd = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const clampHour = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(23, n)) : 0;
};
const localHourKey = (ms) => {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "00" : String(d.getHours()).padStart(2, "0");
};

function tokensOf(r) {
  const input = freshInput(num(r.input_tokens), num(r.cache_read_tokens), Number(r.input_token_semantics));
  const output = num(r.output_tokens);
  const cacheRead = num(r.cache_read_tokens);
  const cacheWrite = num(r.cache_creation_tokens);
  return { input, output, cacheRead, cacheWrite, reasoning: 0, total: input + output + cacheRead + cacheWrite };
}

function addTokens(into, t) {
  for (const k of Object.keys(t)) into[k] += t[k];
}

export function syncMachineOf(id) {
  const match = /^sync:([^:]+):/.exec(String(id ?? ""));
  return match ? match[1] : null;
}

/**
 * Rows in Insights' shape from CC Switch's per-call logs and daily rollups.
 * `known` (Insights' own rows) lends projects and active time per session.
 * WebDAV-synced rows carry `sync:<machine>:` in request_id / provider_id and
 * retain their remote machine name so the UI can show both combined and per-machine views.
 */
export function rowsFromCcSwitch(calls, rollups, known = [], options = {}) {
  const shiftMs = clampHour(options.dayStartHour) * 3600 * 1000;
  const project = new Map();
  const active = new Map();
  for (const r of known) {
    if (r.project && r.project !== "unknown") project.set(r.session, r.project);
    const k = `${r.session}\u0000${r.day}`;
    const a = active.get(k) ?? { activeMs: 0, longestTaskMs: 0 };
    a.activeMs += num(r.activeMs);
    a.longestTaskMs = Math.max(a.longestTaskMs, num(r.longestTaskMs));
    active.set(k, a);
  }
  const rows = new Map();
  const rowFor = (day, session, harness, provider, model, machine = null) => {
    const key = [machine ?? "", day, session, model].join("\u0000");
    if (!rows.has(key)) {
      rows.set(key, {
        day, session, harness, provider, model,
        machine: machine ?? null,
        project: machine ? "unknown" : (project.get(session) ?? "unknown"),
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
        messages: 0, cost: 0, activeMs: 0, longestTaskMs: 0,
      });
    }
    return rows.get(key);
  };
  for (const c of calls) {
    const harness = harnessOf(c.app_type);
    const model = c.pricing_model || c.model || "unknown";
    const machine = syncMachineOf(c.request_id);
    const session = `${harness}:${c.session_id || "ccswitch-proxy"}`;
    const ms = num(c.created_at) * 1000;
    const row = rowFor(localDay(ms - shiftMs), session, harness, providerOf(model, c.app_type), model, machine);
    const tk = tokensOf(c);
    const cost = usd(c.total_cost_usd);
    addTokens(row.tokens, tk);
    row.messages += 1;
    row.cost += cost;
    const hh = localHourKey(ms);
    if (!row.hourly) row.hourly = {};
    const slot = row.hourly[hh] ?? { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 }, messages: 0, cost: 0 };
    addTokens(slot.tokens, tk);
    slot.messages += 1;
    slot.cost += cost;
    row.hourly[hh] = slot;
  }
  for (const r of rollups) {
    const harness = harnessOf(r.app_type);
    const model = r.pricing_model || r.model || "unknown";
    const machine = syncMachineOf(r.provider_id);
    const session = machine ? `${harness}:ccswitch-daily-${r.date}-${machine}` : `${harness}:ccswitch-daily-${r.date}`;
    const row = rowFor(r.date, session, harness, providerOf(model, r.app_type), model, machine);
    addTokens(row.tokens, tokensOf(r));
    row.messages += num(r.request_count);
    row.cost += usd(r.total_cost_usd);
  }
  // A session's active time once per day, on its first local row, so it isn't counted per model.
  const lent = new Set();
  for (const row of rows.values()) {
    if (row.machine) continue;
    const k = `${row.session}\u0000${row.day}`;
    if (lent.has(k) || !active.has(k)) continue;
    Object.assign(row, active.get(k));
    lent.add(k);
  }
  return [...rows.values()].filter((r) => r.tokens.total > 0 || r.messages > 0 || r.cost > 0);
}

const CALLS = `select request_id, app_type, model, pricing_model, session_id, created_at, input_token_semantics,
  input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, total_cost_usd from proxy_request_logs`;
const ROLLUPS = `select date, app_type, provider_id, model, pricing_model, input_token_semantics, request_count,
  input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, total_cost_usd from usage_daily_rollups`;

function queryCli(db, sql) {
  return new Promise((resolve, reject) => {
    execFile("sqlite3", ["-readonly", "-json", db, sql], { maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(String(stderr || error.message).trim()));
      try {
        resolve(stdout.trim() ? JSON.parse(stdout) : []);
      } catch (e) {
        reject(e);
      }
    });
  });
}

let sqliteModulePromise = null;
function loadNodeSqlite() {
  if (!sqliteModulePromise) {
    sqliteModulePromise = import("node:sqlite").catch(() => null);
  }
  return sqliteModulePromise;
}

async function readCcSwitchTables(db) {
  const sqlite = await loadNodeSqlite();
  if (sqlite?.DatabaseSync) {
    const conn = new sqlite.DatabaseSync(db, { readOnly: true });
    try {
      const calls = conn.prepare(CALLS).all();
      const rollups = conn.prepare(ROLLUPS).all();
      return { calls, rollups };
    } finally {
      conn.close();
    }
  }
  const [calls, rollups] = await Promise.all([queryCli(db, CALLS), queryCli(db, ROLLUPS)]);
  return { calls, rollups };
}

export async function hasCcSwitch(home) {
  try {
    await access(path.join(home, ...CCSWITCH_DB));
    return true;
  } catch {
    return false;
  }
}

/**
 * The snapshot with its rows replaced by CC Switch's. Without a readable
 * database it keeps Insights' own rows and says why in a warning.
 */
export async function withCcSwitch(snapshot, home, options = {}) {
  const db = path.join(home, ...CCSWITCH_DB);
  try {
    await access(db);
  } catch {
    return snapshot;
  }
  try {
    const { calls, rollups } = await readCcSwitchTables(db);
    const dayStartHour = options.dayStartHour ?? snapshot?.config?.dayStartHour ?? 0;
    const rows = rowsFromCcSwitch(calls, rollups, snapshot?.rows ?? [], { dayStartHour });
    const nowIso = options.touchTimestamps ? new Date().toISOString() : null;
    return {
      ...snapshot,
      ...(nowIso ? { generatedAt: nowIso, lastScanAt: nowIso, lastCompletedScanAt: nowIso } : {}),
      rows,
      dataSource: "ccswitch",
    };
  } catch (error) {
    const warning = `CC Switch (${db}) couldn't be read, so Insights' own scan is shown: ${error.message}`;
    return { ...snapshot, warnings: [...(snapshot?.warnings ?? []), warning], warningCount: (snapshot?.warningCount ?? 0) + 1 };
  }
}
