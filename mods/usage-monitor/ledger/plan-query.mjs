// Fast SQLite query for Account Plan Usage Analysis (Claude Code, Codex, AGY).
import { listMachines } from "./schema.mjs";
import { recordLiveLimitStates } from "./quota-store.mjs";
import { derivePlanUsage } from "../stats/plan-usage.js";

const PLAN_HARNESSES = ["claude", "codex", "antigravity"];

function resolveEventAccountId(resolver, harness, rawAccountId, sessionId, tsMs) {
  const id = String(rawAccountId || "").trim();
  if (!resolver || id.includes(":")) return id;
  if (harness === "antigravity") return resolver.resolveAgyAccount({ conversationId: sessionId, tsMs });
  if (harness === "claude") return resolver.resolveClaudeAccount("", id || "claude");
  if (harness === "codex") return resolver.resolveCodexAccount("");
  return id;
}

function normalizeLiveLimitsAccounts(liveLimits, resolver) {
  if (!liveLimits || typeof liveLimits !== "object" || !resolver) return liveLimits;
  const out = {};
  for (const [providerId, entry] of Object.entries(liveLimits)) {
    if (!entry || typeof entry !== "object") continue;
    const cloneEntry = { ...entry };
    for (const key of ["report", "lastGood"]) {
      const rep = entry[key];
      if (!rep || rep.status !== "ok") continue;
      if (Array.isArray(rep.accounts) && rep.accounts.length > 0) continue;
      if (typeof rep.account === "string" && rep.account.trim()) continue;
      const harness = providerId === "agy" || providerId === "antigravity"
        ? "antigravity"
        : (providerId.startsWith("claude") ? "claude" : (providerId === "codex" ? "codex" : ""));
      if (!harness) continue;
      const obsRaw = Number(rep.observedAt) || 0;
      const obsMs = obsRaw > 0 ? (obsRaw < 1e12 ? obsRaw * 1000 : obsRaw) : Date.now();
      const resolved = resolver.resolveSnapshotAccount(providerId, harness, obsMs);
      if (resolved && resolved.includes(":")) {
        cloneEntry[key] = { ...rep, account: resolved };
      }
    }
    out[providerId] = cloneEntry;
  }
  return out;
}

export function loadPlanInputsFromLedger(db, { machine = "all", resolver = null } = {}) {
  const machines = listMachines(db);
  const hiddenIds = new Set(machines.filter((m) => m.hidden).map((m) => m.machine_id));
  const localMachine = machines.find((m) => m.is_local);

  let allowedMachineId = null;
  if (machine && machine !== "all") {
    if (machine === "__this_computer__") {
      allowedMachineId = localMachine?.machine_id ?? null;
    } else {
      const target = String(machine).replace(/^machine:/, "");
      const found = machines.find((m) => m.machine_id === target || m.display_name === target);
      allowedMachineId = found?.machine_id ?? null;
    }
  }

  const events = [];
  const evStmt = db.prepare(`
    SELECT machine_id, ts_ms, harness, provider, model, session_id,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           reasoning_tokens, cost_usd, active_ms, effort, account_id
    FROM usage_events
    WHERE harness IN ('claude', 'codex', 'antigravity')
    ORDER BY ts_ms ASC
  `);
  for (const r of evStmt.iterate()) {
    if (hiddenIds.has(r.machine_id)) continue;
    if (allowedMachineId && r.machine_id !== allowedMachineId) continue;
    const tsMs = Number(r.ts_ms) || 0;
    const harness = r.harness || "";
    const sessionId = r.session_id || "";
    events.push({
      tsMs,
      harness,
      provider: r.provider || "",
      model: r.model || "",
      sessionId,
      input: Number(r.input_tokens) || 0,
      output: Number(r.output_tokens) || 0,
      cacheRead: Number(r.cache_read_tokens) || 0,
      cacheWrite: Number(r.cache_write_tokens) || 0,
      reasoning: Number(r.reasoning_tokens) || 0,
      cost: Number(r.cost_usd) || 0,
      activeMs: Number(r.active_ms) || 0,
      effort: r.effort || "",
      accountId: resolveEventAccountId(resolver, harness, r.account_id, sessionId, tsMs),
    });
  }

  const snapshots = [];
  try {
    const snapStmt = db.prepare(`
      SELECT account_id, harness, pool_id, window_kind, window_id, duration_sec,
             resets_at_ms, observed_at_ms, used_percent, latest_percent, exhausted, plan, source,
             machine_id, started_at_ms, ended_at_ms
      FROM quota_snapshots
      WHERE harness IN ('claude', 'codex', 'antigravity')
      ORDER BY resets_at_ms ASC
    `);
    for (const s of snapStmt.iterate()) {
      if (s.machine_id && hiddenIds.has(s.machine_id)) continue;
      const observedAtMs = Number(s.observed_at_ms) || 0;
      const accountId = resolver
        ? resolver.resolveSnapshotAccount(s.account_id, s.harness, observedAtMs)
        : s.account_id;
      snapshots.push({
        accountId,
        harness: s.harness,
        poolId: s.pool_id || "default",
        windowKind: s.window_kind,
        windowId: s.window_id,
        durationSec: Number(s.duration_sec) || 0,
        resetsAtMs: Number(s.resets_at_ms) || 0,
        observedAtMs,
        usedPercent: Number(s.used_percent) || 0,
        latestPercent: Number(s.latest_percent ?? s.used_percent) || 0,
        exhausted: Boolean(s.exhausted),
        plan: s.plan || "",
        source: s.source || "live",
        startedAtMs: Number(s.started_at_ms) || null,
        endedAtMs: Number(s.ended_at_ms) || null,
      });
    }
  } catch {
    // Older read-only ledger without quota_snapshots yet.
  }

  return { events, snapshots, localMachineId: localMachine?.machine_id ?? "" };
}

export function derivePlanUsageFromLedger(db, {
  liveLimits = null,
  machine = "all",
  persistLive = true,
  resolver = null,
  nowMs = Date.now(),
} = {}) {
  const normalizedLive = normalizeLiveLimitsAccounts(liveLimits, resolver);
  // Record first, so the writer's reset detection decides the cycle bounds and the
  // snapshots read below already hold the live readings.
  let persisted = false;
  if (persistLive && normalizedLive && typeof normalizedLive === "object") {
    try {
      const local = listMachines(db).find((m) => m.is_local);
      recordLiveLimitStates(db, normalizedLive, local?.machine_id ?? "", resolver);
      persisted = true;
    } catch {
      // Read-only or busy DB: liveLimits are merged in memory below.
    }
  }
  const { events, snapshots } = loadPlanInputsFromLedger(db, { machine, resolver });
  return derivePlanUsage({ events, snapshots, liveLimits: persisted ? null : normalizedLive, nowMs });
}

export { PLAN_HARNESSES };
