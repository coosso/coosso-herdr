// Model pricing table, vendor classification, and USD cost calculation.
// Works completely standalone with built-in rates, and optionally imports
// updated rates read-only from ~/.cc-switch/cc-switch.db when present.
import { access } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

// Vendor detection aligned with shared/chart.js vendor color families.
const PROVIDER_PATTERNS = [
  [/claude|opus|sonnet|haiku|fable|mythos/i, "anthropic"],
  [/gpt|codex|^o[1-9](?:[-.]|$)|chatgpt/i, "openai"],
  [/gemini|gemma/i, "google"],
  [/deepseek/i, "deepseek"],
  [/\bglm\b|glm[-_.]?\d|chatglm/i, "zhipu"],
  [/qwen|qwq/i, "qwen"],
  [/kimi|moonshot/i, "moonshot"],
  [/minimax/i, "minimax"],
  [/grok/i, "xai"],
  [/llama/i, "meta"],
  [/mistral|mixtral|codestral|devstral|pixtral/i, "mistral"],
  [/ollama/i, "ollama"],
];

export function providerOf(model, harness = "") {
  const raw = String(model ?? "").trim();
  const base = raw.includes("/") ? raw.split("/").at(-1) : raw;
  for (const candidate of [base, raw]) {
    if (!candidate) continue;
    const hit = PROVIDER_PATTERNS.find(([re]) => re.test(candidate));
    if (hit) return hit[1];
  }
  const h = String(harness ?? "").trim().toLowerCase();
  if (h === "claude") return "anthropic";
  if (h === "codex") return "openai";
  if (h === "antigravity" || h === "agy") return "google";
  if (h === "dsh") return "deepseek";
  return h || "unknown";
}

// Built-in fallback rates (USD per 1M tokens: [input, output, cacheRead, cacheWrite]).
// Used when a machine has no CC Switch installed or for models not yet in model_pricing.
export const BUILTIN_PRICING = Object.freeze({
  // Anthropic
  "claude-opus-5-5": [5, 25, 0.5, 6.25],
  "claude-opus-5": [5, 25, 0.5, 6.25],
  "claude-sonnet-5-5": [3, 15, 0.3, 3.75],
  "claude-sonnet-5": [3, 15, 0.3, 3.75],
  "claude-haiku-5": [1, 5, 0.1, 1.25],
  "claude-fable-5": [10, 50, 1.0, 12.5],
  "claude-mythos-5": [10, 50, 1.0, 12.5],
  "claude-opus-4-8": [5, 25, 0.5, 6.25],
  "claude-opus-4-7": [5, 25, 0.5, 6.25],
  "claude-opus-4-6": [5, 25, 0.5, 6.25],
  "claude-opus-4-5": [5, 25, 0.5, 6.25],
  "claude-opus-4-1": [15, 75, 1.5, 18.75],
  "claude-opus-4": [15, 75, 1.5, 18.75],
  "claude-sonnet-4-6": [3, 15, 0.3, 3.75],
  "claude-sonnet-4-5": [3, 15, 0.3, 3.75],
  "claude-sonnet-4": [3, 15, 0.3, 3.75],
  "claude-haiku-4-5": [1, 5, 0.1, 1.25],
  "claude-3-7-sonnet": [3, 15, 0.3, 3.75],
  "claude-3-5-sonnet": [3, 15, 0.3, 3.75],
  "claude-3-5-haiku": [0.8, 4, 0.08, 1.0],
  // OpenAI
  "gpt-6.2-sol": [1.5, 12, 0.15, 0],
  "gpt-6.1-sol": [1.5, 12, 0.15, 0],
  "gpt-6": [2.0, 12, 0.2, 0],
  "gpt-5.4-mini": [0.4, 1.6, 0.04, 0],
  "gpt-5.4": [2.0, 10, 0.2, 0],
  "gpt-5.3-codex": [1.75, 14, 0.175, 0],
  "gpt-5.2-codex": [1.75, 14, 0.175, 0],
  "gpt-5.2": [1.75, 14, 0.175, 0],
  "gpt-5.1-codex": [1.25, 10, 0.125, 0],
  "gpt-5.1": [1.25, 10, 0.125, 0],
  "gpt-5-codex": [1.25, 10, 0.125, 0],
  "gpt-5-mini": [0.25, 2, 0.025, 0],
  "gpt-5-nano": [0.05, 0.4, 0.005, 0],
  "gpt-5": [1.25, 10, 0.125, 0],
  "gpt-4.1": [2.0, 8.0, 0.5, 0],
  "gpt-4.1-mini": [0.4, 1.6, 0.1, 0],
  "gpt-4o": [2.5, 10, 1.25, 0],
  "gpt-4o-mini": [0.15, 0.6, 0.075, 0],
  "o3": [2.0, 8.0, 0.5, 0],
  "o4-mini": [1.1, 4.4, 0.275, 0],
  // Google Gemini
  "gemini-4-neon": [2.0, 12, 0.2, 0],
  "gemini-4-pro": [2.0, 12, 0.2, 0],
  "gemini-4-flash": [0.3, 2.5, 0.03, 0],
  "gemini-3.5-pro": [2.0, 12, 0.2, 0],
  "gemini-3-pro": [2.0, 12, 0.2, 0],
  "gemini-3-flash": [0.3, 2.5, 0.03, 0],
  "gemini-2.5-pro": [1.25, 10, 0.125, 0],
  "gemini-2.5-flash": [0.3, 2.5, 0.03, 0],
  // DeepSeek
  "deepseek-v4-pro": [0.55, 2.19, 0.07, 0],
  "deepseek-v4-flash": [0.28, 0.42, 0.028, 0],
  "deepseek-flash": [0.28, 0.42, 0.028, 0],
  "deepseek-chat": [0.28, 0.42, 0.028, 0],
  "deepseek-reasoner": [0.55, 2.19, 0.14, 0],
  // MiniMax / Zhipu / Qwen / Kimi / xAI
  "minimax-m3": [0.3, 1.2, 0.03, 0],
  "minimax-m2.7": [0.3, 1.2, 0.03, 0],
  "glm-5": [0.6, 2.2, 0.1, 0],
  "glm-4.7": [0.6, 2.2, 0.1, 0],
  "kimi-k2": [0.6, 2.5, 0.15, 0],
  "qwen3-coder": [0.3, 1.2, 0.06, 0],
  "grok-4": [3.0, 15, 0.75, 0],
});

function numRate(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** Seeds built-in pricing rows into ledger.db without overwriting CC Switch or user rates. */
export function seedBuiltinPricing(db, nowMs = Date.now()) {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO model_pricing
      (model_id, display_name, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, source, updated_ms)
    VALUES (?, ?, ?, ?, ?, ?, 'builtin', ?)
  `);
  db.exec("BEGIN IMMEDIATE;");
  try {
    for (const [modelId, rates] of Object.entries(BUILTIN_PRICING)) {
      stmt.run(modelId, modelId, rates[0], rates[1], rates[2], rates[3], nowMs);
    }
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

/**
 * Copies model_pricing rows READ-ONLY from CC Switch into ledger.db so native
 * log ingestion uses the exact same rate card when CC Switch is installed.
 */
export async function syncPricingFromCcSwitch(ledgerDb, ccSwitchDbPath, nowMs = Date.now()) {
  try {
    await access(ccSwitchDbPath);
  } catch {
    return 0;
  }
  let cc;
  try {
    cc = new DatabaseSync(ccSwitchDbPath, { readOnly: true });
    const rows = cc.prepare(`
      SELECT model_id, display_name, input_cost_per_million, output_cost_per_million,
             cache_read_cost_per_million, cache_creation_cost_per_million
      FROM model_pricing
    `).all();
    if (!rows.length) return 0;
    const upsert = ledgerDb.prepare(`
      INSERT INTO model_pricing
        (model_id, display_name, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, source, updated_ms)
      VALUES (?, ?, ?, ?, ?, ?, 'ccswitch', ?)
      ON CONFLICT(model_id) DO UPDATE SET
        display_name = excluded.display_name,
        input_per_m = excluded.input_per_m,
        output_per_m = excluded.output_per_m,
        cache_read_per_m = excluded.cache_read_per_m,
        cache_write_per_m = excluded.cache_write_per_m,
        source = 'ccswitch',
        updated_ms = CASE
          WHEN model_pricing.display_name != excluded.display_name
            OR model_pricing.input_per_m != excluded.input_per_m
            OR model_pricing.output_per_m != excluded.output_per_m
            OR model_pricing.cache_read_per_m != excluded.cache_read_per_m
            OR model_pricing.cache_write_per_m != excluded.cache_write_per_m
            OR model_pricing.source != 'ccswitch'
          THEN excluded.updated_ms
          ELSE model_pricing.updated_ms
        END
      WHERE model_pricing.source != 'user'
    `);
    ledgerDb.exec("BEGIN IMMEDIATE;");
    try {
      for (const r of rows) {
        const id = String(r.model_id ?? "").trim();
        if (!id) continue;
        upsert.run(
          id,
          String(r.display_name ?? id),
          numRate(r.input_cost_per_million),
          numRate(r.output_cost_per_million),
          numRate(r.cache_read_cost_per_million),
          numRate(r.cache_creation_cost_per_million),
          nowMs,
        );
      }
      ledgerDb.exec("COMMIT;");
    } catch (err) {
      ledgerDb.exec("ROLLBACK;");
      throw err;
    }
    return rows.length;
  } catch {
    return 0;
  } finally {
    try { cc?.close(); } catch { /* best effort */ }
  }
}

const PRICING_PRIORITY = Object.freeze({ builtin: 0, ccswitch: 1, user: 2 });

/** Lists non-builtin pricing rows (`user` and `ccswitch`) eligible for cloud sync. */
export function listSyncablePricing(ledgerDb) {
  return ledgerDb.prepare(`
    SELECT model_id, display_name, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, source, updated_ms
    FROM model_pricing
    WHERE source IN ('user', 'ccswitch')
    ORDER BY model_id ASC
  `).all();
}

/**
 * Merges synced remote pricing rows into `model_pricing` using source priority
 * (`user` > `ccswitch` > `builtin`) and `updated_ms` within the same tier.
 */
export function mergeRemotePricing(ledgerDb, remoteRows) {
  if (!Array.isArray(remoteRows) || remoteRows.length === 0) return { updated: 0 };
  const existingRows = ledgerDb.prepare(`
    SELECT model_id, display_name, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, source, updated_ms
    FROM model_pricing
  `).all();
  const byId = new Map(existingRows.map((r) => [r.model_id, r]));
  const upsert = ledgerDb.prepare(`
    INSERT INTO model_pricing
      (model_id, display_name, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, source, updated_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(model_id) DO UPDATE SET
      display_name = excluded.display_name,
      input_per_m = excluded.input_per_m,
      output_per_m = excluded.output_per_m,
      cache_read_per_m = excluded.cache_read_per_m,
      cache_write_per_m = excluded.cache_write_per_m,
      source = excluded.source,
      updated_ms = excluded.updated_ms
  `);
  let updated = 0;
  ledgerDb.exec("BEGIN IMMEDIATE;");
  try {
    for (const raw of remoteRows) {
      const id = String(raw?.id ?? raw?.model_id ?? "").trim();
      const src = raw?.src ?? raw?.source;
      if (!id || (src !== "user" && src !== "ccswitch")) continue;
      const name = String(raw?.name ?? raw?.display_name ?? id);
      const inp = numRate(raw?.in ?? raw?.input_per_m);
      const out = numRate(raw?.out ?? raw?.output_per_m);
      const cr = numRate(raw?.cr ?? raw?.cache_read_per_m);
      const cw = numRate(raw?.cw ?? raw?.cache_write_per_m);
      const upd = Number.isFinite(Number(raw?.upd ?? raw?.updated_ms)) && Number(raw?.upd ?? raw?.updated_ms) > 0
        ? Math.floor(Number(raw?.upd ?? raw?.updated_ms))
        : 0;
      const local = byId.get(id);
      if (local) {
        const localPrio = PRICING_PRIORITY[local.source] ?? 0;
        const remotePrio = PRICING_PRIORITY[src] ?? 0;
        if (remotePrio < localPrio) continue;
        if (remotePrio === localPrio) {
          const sameRates = local.display_name === name
            && Number(local.input_per_m) === inp
            && Number(local.output_per_m) === out
            && Number(local.cache_read_per_m) === cr
            && Number(local.cache_write_per_m) === cw;
          if (sameRates || upd <= (Number(local.updated_ms) || 0)) continue;
        }
      }
      upsert.run(id, name, inp, out, cr, cw, src, upd);
      byId.set(id, {
        model_id: id,
        display_name: name,
        input_per_m: inp,
        output_per_m: out,
        cache_read_per_m: cr,
        cache_write_per_m: cw,
        source: src,
        updated_ms: upd,
      });
      updated += 1;
    }
    ledgerDb.exec("COMMIT;");
  } catch (err) {
    ledgerDb.exec("ROLLBACK;");
    throw err;
  }
  return { updated };
}

function normalizeModelId(model) {
  return String(model ?? "")
    .trim()
    .toLowerCase()
    .replace(/^[^/]+\//, "")
    .replace(/:\d+$/, "");
}

function candidateKeys(model) {
  const raw = String(model ?? "").trim().toLowerCase();
  const norm = normalizeModelId(raw);
  const out = [];
  const push = (v) => { if (v && !out.includes(v)) out.push(v); };
  push(raw);
  push(norm);
  // Strip trailing effort/thinking/date qualifiers: -xhigh, -high, -medium, -low, -thinking, -20260206
  const stripped = norm
    .replace(/-(?:xhigh|high|medium|low|minimal|thinking|preview|latest)$/g, "")
    .replace(/-\d{8}$/g, "")
    .replace(/-\d{4}-\d{2}-\d{2}$/g, "");
  push(stripped);
  // Normalize dot vs dash version separators (e.g. claude-opus-4.6 <-> claude-opus-4-6)
  push(stripped.replace(/(\d)\.(\d)/g, "$1-$2"));
  push(stripped.replace(/(\d)-(\d)/g, "$1.$2"));
  return out;
}

/** Loads a fast in-memory pricing lookup table from ledger.db. */
export function loadPricingIndex(ledgerDb) {
  const exact = new Map();
  const entries = [];
  const rows = ledgerDb.prepare(`
    SELECT model_id, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m
    FROM model_pricing
  `).all();
  for (const r of rows) {
    const rate = {
      input: numRate(r.input_per_m),
      output: numRate(r.output_per_m),
      cacheRead: numRate(r.cache_read_per_m),
      cacheWrite: numRate(r.cache_write_per_m),
    };
    const key = String(r.model_id ?? "").trim().toLowerCase();
    if (!key) continue;
    exact.set(key, rate);
    const norm = normalizeModelId(key);
    if (!exact.has(norm)) exact.set(norm, rate);
    entries.push([norm, rate]);
  }
  // Longest prefixes first so `gpt-5-mini` beats `gpt-5`.
  entries.sort((a, b) => b[0].length - a[0].length);
  const cache = new Map();

  function lookup(model) {
    const key = String(model ?? "").trim().toLowerCase();
    if (!key) return null;
    if (cache.has(key)) return cache.get(key);
    for (const candidate of candidateKeys(key)) {
      if (exact.has(candidate)) {
        const hit = exact.get(candidate);
        cache.set(key, hit);
        return hit;
      }
    }
    const norm = normalizeModelId(key);
    for (const [prefix, rate] of entries) {
      if (prefix.length >= 4 && (norm.startsWith(`${prefix}-`) || norm.startsWith(`${prefix}.`) || norm.startsWith(`${prefix}_`))) {
        cache.set(key, rate);
        return rate;
      }
    }
    cache.set(key, null);
    return null;
  }

  function calculateCost(model, tokens) {
    const rate = lookup(model);
    if (!rate) return 0;
    const input = Math.max(0, Number(tokens?.input) || 0);
    const output = Math.max(0, Number(tokens?.output) || 0);
    const cacheRead = Math.max(0, Number(tokens?.cacheRead) || 0);
    const cacheWrite = Math.max(0, Number(tokens?.cacheWrite) || 0);
    const usd = (
      input * rate.input
      + output * rate.output
      + cacheRead * rate.cacheRead
      + cacheWrite * rate.cacheWrite
    ) / 1_000_000;
    return Number.isFinite(usd) && usd > 0 ? Math.round(usd * 1e9) / 1e9 : 0;
  }

  return { lookup, calculateCost };
}
