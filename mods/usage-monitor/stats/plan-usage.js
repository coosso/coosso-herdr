// 7-Day-Anchored Subscription Plan Usage & Capacity Analytics Engine
// for Claude Code, Codex, and Antigravity (AGY).
//
// Strictly qualifies 7d cycles reaching >= 80% quota usage (or manually marked exhausted)
// for capacity calibration and estimation; separates multiple accounts per provider;
// excludes third-party API-key traffic and AGY 3P buckets.
import {
  effortRank,
  resolveEventEffort,
  stripEffortFromModel,
} from "../shared/effort.js";

export const FIVE_HOUR_MS = 5 * 3600 * 1000;
export const SEVEN_DAY_MS = 7 * 86400 * 1000;
export const MIN_ESTIMATOR_REQUESTS = 15;
export const MIN_ESTIMATOR_TOKENS = 100_000;
// Cycles below this peak are too noisy to extrapolate; above it, shrinkage toward the
// plan's calibrated budget (SHRINKAGE_PRIOR_PCT) absorbs the remaining error.
export const MIN_7D_ANALYSIS_PCT = 30;
const SHRINKAGE_PRIOR_PCT = 20;
const RECENCY_HALF_LIFE_DAYS = 45;
const MIN_BASELINE_RATE_REQUESTS = 5;

// Canonical native English thinking effort columns per provider.
// Any extra explicit effort observed on the account (e.g. Max/Ultra on Codex) is appended in rank order.
export const PROVIDER_EFFORT_LEVELS = Object.freeze({
  claude: ["low", "medium", "high", "max"],
  codex: ["low", "medium", "high", "xhigh"],
  agy: ["low", "medium", "high", "xhigh"],
});

// The 1.0× reference combo per provider: every model × effort rate is its average
// quota units per request divided by this combo's.
export const BASELINE_COMBOS = Object.freeze({
  claude: { modelRe: /opus/i, effort: "medium" },
  codex: { modelRe: /(?:^|[-_.])sol(?:$|[-_.])/i, effort: "low" },
  agy: { modelRe: /neon/i, effort: "xhigh" },
});

export const PLAN_ACCOUNTS = Object.freeze([
  { id: "claude", providerGroup: "claude", harness: "claude", name: "Claude Code", defaultPool: "default" },
  { id: "codex", providerGroup: "codex", harness: "codex", name: "Codex", defaultPool: "codex" },
  { id: "agy", providerGroup: "agy", harness: "antigravity", name: "Antigravity", defaultPool: "gemini" },
]);

const PROVIDER_GROUP_RANK = Object.freeze({ claude: 0, codex: 1, agy: 2 });
const PROVIDER_META = Object.freeze({
  claude: { harness: "claude", name: "Claude Code", defaultPool: "default" },
  codex: { harness: "codex", name: "Codex", defaultPool: "codex" },
  agy: { harness: "antigravity", name: "Antigravity", defaultPool: "gemini" },
});

const nonNeg = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

export function providerGroupOf(accountId, harness = "") {
  const id = String(accountId || "").trim().toLowerCase();
  const h = String(harness || "").trim().toLowerCase();
  if (h === "claude" || id === "claude" || id.startsWith("claude:") || id.startsWith("claude-")) return "claude";
  if (h === "codex" || id === "codex" || id.startsWith("codex:") || id.startsWith("codex-")) return "codex";
  if (h === "antigravity" || h === "agy" || id === "agy" || id.startsWith("agy:") || id.startsWith("antigravity")) return "agy";
  return h || id || "unknown";
}

export function parseAccountIdentity(accountId) {
  const s = String(accountId || "").trim();
  const colon = s.indexOf(":");
  if (colon > 0) {
    const ident = s.slice(colon + 1).trim();
    const at = ident.indexOf("@");
    const isEmail = at > 0 && ident.includes(".", at);
    return {
      accountLabel: at > 0 ? ident.slice(0, at) : ident,
      email: isEmail ? ident.toLowerCase() : "",
    };
  }
  const dash = s.indexOf("-");
  if (dash > 0 && (s.startsWith("claude-") || s.startsWith("codex-") || s.startsWith("agy-"))) {
    return { accountLabel: s.slice(dash + 1).trim(), email: "" };
  }
  return { accountLabel: "", email: "" };
}

function emptyTotals() {
  return {
    tokens: 0,
    nonCacheTokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    requests: 0,
    cost: 0,
    activeMs: 0,
    weightedUnits: 0,
  };
}

export function eventQuotaUnits(ev) {
  const cost = nonNeg(ev.cost);
  if (cost > 0) return cost;
  const inp = nonNeg(ev.input);
  const out = nonNeg(ev.output);
  const cr = nonNeg(ev.cacheRead);
  const cw = nonNeg(ev.cacheWrite);
  return ((inp * 1.5) + (out * 12) + (cr * 0.15) + (cw * 2.0)) / 1_000_000;
}

const THIRD_PARTY_VENDOR_RE = /(?:deepseek|openrouter|bedrock|vertex|azure|together|fireworks|groq|ollama|lmstudio|vllm|zhipu|chatglm|\bglm[-_.]?\d|qwen|qwq|kimi|moonshot|minimax|doubao|bytedance|volcengine|baidu|ernie|stepfun|baichuan|mistral|mixtral|codestral|devstral|llama|grok|xai|cohere|perplexity|synthetic|^unknown$)/i;
const CLAUDE_PLAN_MODEL_RE = /^(?:claude(?:[-_.\s]|$)|(?:opus|sonnet|haiku|fable|mythos)(?:[-_.\s]?\d|[-_.\s]|$))/i;
const CODEX_PLAN_MODEL_RE = /^(?:gpt[-_.]?\d|codex(?:[-_.]|$)|o[1-9](?:[-_.]|$)|chatgpt(?:[-_.]|$))/i;
const AGY_GEMINI_MODEL_RE = /^(?:gemini|gemma)(?:[-_.\s]|$)/i;

function stripAllowedVendorPrefix(model, allowedPrefix) {
  const raw = String(model || "").trim().toLowerCase();
  if (!raw) return null;
  const slash = raw.indexOf("/");
  if (slash > 0) {
    const prefix = raw.slice(0, slash);
    if (prefix !== allowedPrefix) return null;
    return raw.slice(slash + 1).trim();
  }
  return raw;
}

export function classifyEventPool(ev) {
  const harness = String(ev?.harness || "").toLowerCase();
  const provider = String(ev?.provider || "").toLowerCase();
  const rawModel = String(ev?.model || "").trim().toLowerCase();
  const rawAcc = String(ev?.accountId || "").trim();

  if (!rawModel || THIRD_PARTY_VENDOR_RE.test(rawModel) || (provider && THIRD_PARTY_VENDOR_RE.test(provider))) {
    return null;
  }

  if (harness === "claude") {
    if (provider && provider !== "anthropic") return null;
    const base = stripAllowedVendorPrefix(rawModel, "anthropic");
    if (!base || !CLAUDE_PLAN_MODEL_RE.test(base)) return null;
    const accountId = rawAcc && (rawAcc === "claude" || rawAcc.startsWith("claude:") || rawAcc.startsWith("claude-"))
      ? rawAcc
      : "claude";
    return { accountId, harness: "claude", poolId: "default" };
  }

  if (harness === "codex") {
    if (provider && provider !== "openai") return null;
    const base = stripAllowedVendorPrefix(rawModel, "openai");
    if (!base || !CODEX_PLAN_MODEL_RE.test(base)) return null;
    const accountId = rawAcc && (rawAcc === "codex" || rawAcc.startsWith("codex:") || rawAcc.startsWith("codex-"))
      ? rawAcc
      : "codex";
    return { accountId, harness: "codex", poolId: "codex" };
  }

  if (harness === "antigravity" || harness === "agy") {
    if (provider && provider !== "google") return null;
    const base = stripAllowedVendorPrefix(rawModel, "google");
    if (!base || !AGY_GEMINI_MODEL_RE.test(base)) return null;
    let accountId = "agy";
    if (rawAcc) {
      if (rawAcc === "agy" || rawAcc.startsWith("agy:") || rawAcc.startsWith("agy-")) {
        accountId = rawAcc;
      } else if (rawAcc.startsWith("antigravity:")) {
        accountId = `agy:${rawAcc.slice("antigravity:".length)}`;
      }
    }
    return { accountId, harness: "antigravity", poolId: "gemini" };
  }

  return null;
}

function addEventToBucket(bucket, ev, units) {
  const inp = nonNeg(ev.input);
  const out = nonNeg(ev.output);
  const cr = nonNeg(ev.cacheRead);
  const cw = nonNeg(ev.cacheWrite);
  const rsn = nonNeg(ev.reasoning);
  const tot = inp + out + cr + cw;
  const nonCache = inp + out;
  bucket.input += inp;
  bucket.output += out;
  bucket.cacheRead += cr;
  bucket.cacheWrite += cw;
  bucket.reasoning += rsn;
  bucket.tokens += tot;
  bucket.nonCacheTokens += nonCache;
  bucket.requests += 1;
  bucket.cost += nonNeg(ev.cost);
  bucket.activeMs += nonNeg(ev.activeMs);
  bucket.weightedUnits += units;
}

function makeCycleEntry(s, durationMs) {
  const startMs = s.startedAtMs ?? (s.resetsAtMs - durationMs);
  const endMs = s.endedAtMs ?? s.resetsAtMs;
  return {
    resetsAtMs: s.resetsAtMs,
    startedAtMs: s.startedAtMs,
    closed: s.endedAtMs !== null,
    startMs,
    endMs,
    minEndMs: s.endedAtMs,
    maxEndMs: s.endedAtMs,
    observedAtMs: s.observedAtMs,
    peakObservedAtMs: s.observedAtMs,
    peakPercent: s.peakPercent,
    latestPercent: s.latestPercent,
    exhausted: s.exhausted,
    hasManual: s.hasManual,
    plan: s.plan,
    source: s.source,
    snapshotCount: 1,
    telemetry: "measured",
  };
}

function mergeCycleTelemetry(target, s) {
  if (s.observedAtMs >= target.observedAtMs) {
    target.resetsAtMs = s.resetsAtMs;
    target.observedAtMs = s.observedAtMs;
    target.latestPercent = s.latestPercent;
  }
  if (s.peakPercent > target.peakPercent
    || (s.peakPercent === target.peakPercent && s.observedAtMs > target.peakObservedAtMs)) {
    target.peakPercent = s.peakPercent;
    target.peakObservedAtMs = s.observedAtMs;
  }
  target.exhausted = target.exhausted || s.exhausted || target.peakPercent >= 99.5;
  target.hasManual = target.hasManual || s.hasManual;
  if (s.plan && !target.plan) target.plan = s.plan;
  if (s.source === "live" || target.source === "manual") {
    target.source = s.source === "live" ? "live" : target.source;
  }
  target.snapshotCount += 1;
}

function coalesceCohort(cohortRows, durationMs, jitterMs) {
  const closedRows = cohortRows
    .filter((r) => r.endedAtMs !== null)
    .sort((a, b) => a.startMs - b.startMs || b.endedAtMs - a.endedAtMs || b.observedAtMs - a.observedAtMs);
  const openRows = cohortRows
    .filter((r) => r.endedAtMs === null)
    .sort((a, b) => a.observedAtMs - b.observedAtMs || a.startMs - b.startMs);

  const closedSegs = [];
  for (const r of closedRows) {
    const last = closedSegs.at(-1);
    if (!last) {
      closedSegs.push(makeCycleEntry(r, durationMs));
      continue;
    }
    const isAfterPrevReset = r.startedAtMs !== null && r.startedAtMs >= last.minEndMs;
    const isOrphanPostReset = last.startedAtMs === null
      && r.startedAtMs !== null
      && r.startedAtMs > last.startMs + jitterMs
      && r.observedAtMs > last.endMs;
    if (isAfterPrevReset || isOrphanPostReset) {
      const seg = makeCycleEntry(r, durationMs);
      seg.startMs = Math.max(seg.startMs, last.endMs);
      seg.startedAtMs = seg.startMs;
      seg.endMs = Math.max(seg.endMs, seg.startMs);
      seg.minEndMs = Math.min(r.endedAtMs, seg.endMs);
      seg.maxEndMs = seg.endMs;
      closedSegs.push(seg);
    } else {
      mergeCycleTelemetry(last, r);
      const keepDefaultStart = last.startedAtMs === null
        && r.startedAtMs !== null
        && r.startedAtMs > last.startMs + jitterMs;
      if (r.startedAtMs !== null && !keepDefaultStart) {
        last.startedAtMs = last.startedAtMs !== null ? Math.max(last.startedAtMs, r.startedAtMs) : r.startedAtMs;
        last.startMs = last.startedAtMs;
      }
      last.minEndMs = Math.min(last.minEndMs, r.endedAtMs);
      last.maxEndMs = Math.max(last.maxEndMs, r.endedAtMs);
      last.endMs = Math.max(last.startMs, last.maxEndMs);
    }
  }

  if (closedSegs.length === 0) {
    let single = null;
    for (const u of openRows) {
      if (!single) {
        single = makeCycleEntry(u, durationMs);
      } else {
        mergeCycleTelemetry(single, u);
        if (u.startedAtMs !== null) {
          single.startedAtMs = single.startedAtMs !== null ? Math.max(single.startedAtMs, u.startedAtMs) : u.startedAtMs;
          single.startMs = single.startedAtMs;
        } else if (single.startedAtMs === null) {
          single.startMs = single.resetsAtMs - durationMs;
        }
        single.endMs = Math.max(single.startMs, single.resetsAtMs);
      }
    }
    return single ? [single] : [];
  }

  const lastClosed = closedSegs.at(-1);
  let openTail = null;
  for (const u of openRows) {
    const afterLastReset = u.observedAtMs > lastClosed.endMs
      || (u.startedAtMs !== null && u.startedAtMs >= lastClosed.minEndMs);
    if (afterLastReset) {
      if (!openTail) {
        openTail = makeCycleEntry(u, durationMs);
        openTail.startMs = Math.max(lastClosed.endMs, u.startedAtMs ?? 0);
        openTail.startedAtMs = openTail.startMs;
        openTail.closed = false;
        openTail.endMs = Math.max(openTail.startMs, openTail.resetsAtMs);
      } else {
        mergeCycleTelemetry(openTail, u);
        if (u.startedAtMs !== null && u.startedAtMs > openTail.startMs) {
          openTail.startedAtMs = u.startedAtMs;
          openTail.startMs = u.startedAtMs;
        }
        openTail.endMs = Math.max(openTail.startMs, openTail.resetsAtMs);
      }
    } else {
      const target = closedSegs.find((seg) => u.observedAtMs >= seg.startMs && u.observedAtMs <= seg.endMs)
        ?? closedSegs.find((seg) => u.observedAtMs <= seg.endMs)
        ?? lastClosed;
      mergeCycleTelemetry(target, u);
    }
  }

  return openTail ? [...closedSegs, openTail] : closedSegs;
}

function coalesceSnapshots(snapshots, durationMs) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return [];
  const jitterMs = durationMs >= SEVEN_DAY_MS ? 30 * 60 * 1000 : 5 * 60 * 1000;

  const normalized = [];
  for (const s of snapshots) {
    if (!Number.isFinite(Number(s?.resetsAtMs)) || Number(s.resetsAtMs) <= 0) continue;
    const resetsAtMs = Math.floor(Number(s.resetsAtMs));
    const observedAtMs = Math.floor(Number(s.observedAtMs) || resetsAtMs);
    const peakPercent = Math.max(0, Math.min(100, Number(s.usedPercent) || 0));
    const latestPercent = Math.max(0, Math.min(100, Number(s.latestPercent ?? s.usedPercent) || 0));
    const exhausted = Boolean(s.exhausted) || peakPercent >= 99.5;
    const plan = String(s.plan || "");
    const source = String(s.source || "live");
    const hasManual = source === "manual";
    const startedAtMs = Number(s.startedAtMs) > 0 ? Math.floor(Number(s.startedAtMs)) : null;
    // A cycle observed live after its recorded `endedAtMs` was closed prematurely
    // (e.g., by a transient 0% API blip); ignore that invalid early end.
    const rawEndedAtMs = Number(s.endedAtMs) > 0 ? Math.floor(Number(s.endedAtMs)) : null;
    const endedAtMs = rawEndedAtMs !== null && rawEndedAtMs >= observedAtMs ? rawEndedAtMs : null;
    normalized.push({
      resetsAtMs,
      observedAtMs,
      peakPercent,
      latestPercent,
      exhausted,
      hasManual,
      plan,
      source,
      startedAtMs,
      endedAtMs,
      startMs: startedAtMs ?? (resetsAtMs - durationMs),
      endMs: endedAtMs ?? resetsAtMs,
    });
  }
  if (normalized.length === 0) return [];

  // Drop transient 0% phantom rows observed while an earlier real cycle was still
  // reporting live afterwards (e.g. a one-off `0%, reset = now + 7d` API glitch
  // during an exhausted week); otherwise it would falsely split the active cycle.
  const withoutPhantoms = normalized.filter((cand) => {
    if (cand.peakPercent > 0 || cand.exhausted || cand.hasManual) return true;
    const superseded = normalized.some((other) => other !== cand
      && (other.peakPercent > 0 || other.exhausted)
      && other.resetsAtMs < cand.resetsAtMs
      && other.startMs <= cand.observedAtMs
      && other.observedAtMs > cand.observedAtMs);
    return !superseded;
  });

  const dataRows = withoutPhantoms
    .filter((r) => !r.hasManual)
    .sort((a, b) => a.resetsAtMs - b.resetsAtMs);
  const manualRows = withoutPhantoms
    .filter((r) => r.hasManual)
    .sort((a, b) => a.resetsAtMs - b.resetsAtMs);

  // Partition readings into reset cohorts (same reset time within jitter) and
  // reconcile multi-machine observations & reset splits inside each cohort.
  const cohorts = [];
  for (const r of dataRows) {
    const last = cohorts.at(-1);
    if (last && r.resetsAtMs - last.anchor <= jitterMs) {
      last.rows.push(r);
    } else {
      cohorts.push({ anchor: r.resetsAtMs, rows: [r] });
    }
  }

  const merged = [];
  for (const cohort of cohorts) {
    merged.push(...coalesceCohort(cohort.rows, durationMs, jitterMs));
  }

  // One reset ends a cycle and starts the next, so cycles never overlap. A new window
  // starting before the previous one's reset time means that one was reset early: it
  // ends where the new one starts (reset time minus duration is exact for the new one).
  const trimOverlaps = (list) => {
    list.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    for (let i = 1; i < list.length; i += 1) {
      const prev = list[i - 1];
      if (prev.endMs > list[i].startMs) {
        prev.endMs = Math.max(prev.startMs, list[i].startMs);
        prev.closed = true;
      }
    }
  };
  trimOverlaps(merged);

  // Apply manual exhausted marks onto matching cycles (by end time), or create a
  // manual cycle if the week had no measured telemetry yet.
  let addedManual = false;
  for (const m of manualRows) {
    let best = null;
    let bestDiff = Infinity;
    for (const c of merged) {
      const diff = Math.abs(c.endMs - m.resetsAtMs);
      if (diff <= jitterMs && diff < bestDiff) {
        best = c;
        bestDiff = diff;
      }
    }
    if (best) {
      mergeCycleTelemetry(best, m);
    } else {
      merged.push(makeCycleEntry(m, durationMs));
      addedManual = true;
    }
  }
  if (addedManual) trimOverlaps(merged);

  for (const c of merged) {
    delete c.minEndMs;
    delete c.maxEndMs;
  }
  return merged;
}

function defaultWeeklyAnchorMs(nowMs) {
  const d = new Date(nowMs);
  const day = d.getUTCDay();
  const daysToNextMon = ((8 - day) % 7) || 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + daysToNextMon, 0, 0, 0);
}

function finalizeWindow(raw, events, nowMs, durationMs) {
  const actual = emptyTotals();
  const observedActual = emptyTotals();
  const sessions = new Set();
  const effortMap = new Map();
  const modelEffortMap = new Map();
  let firstEventMs = 0;
  let lastEventMs = 0;
  const obsCutoffMs = raw.telemetry === "measured" && !raw.hasManual && Number.isFinite(Number(raw.peakObservedAtMs ?? raw.observedAtMs))
    ? Number(raw.peakObservedAtMs ?? raw.observedAtMs) + 60_000
    : Infinity;

  for (const ev of events) {
    const units = ev._units;
    addEventToBucket(actual, ev, units);
    if (ev.tsMs <= obsCutoffMs) addEventToBucket(observedActual, ev, units);
    if (ev.sessionId) sessions.add(ev.sessionId);
    if (!firstEventMs || ev.tsMs < firstEventMs) firstEventMs = ev.tsMs;
    if (ev.tsMs > lastEventMs) lastEventMs = ev.tsMs;

    const eff = ev._effort;
    let eEntry = effortMap.get(eff);
    if (!eEntry) {
      eEntry = { effort: eff, ...emptyTotals() };
      effortMap.set(eff, eEntry);
    }
    addEventToBucket(eEntry, ev, units);

    const meKey = `${ev._baseModel}::${eff}`;
    let meEntry = modelEffortMap.get(meKey);
    if (!meEntry) {
      meEntry = { key: meKey, model: ev._baseModel, effort: eff, ...emptyTotals() };
      modelEffortMap.set(meKey, meEntry);
    }
    addEventToBucket(meEntry, ev, units);
  }

  actual.sessions = sessions.size;
  const isCurrent = nowMs >= raw.startMs && nowMs < raw.endMs;
  const peakPercent = raw.telemetry === "measured" ? raw.peakPercent : null;
  const exhausted = raw.telemetry === "measured" ? Boolean(raw.exhausted || peakPercent >= 99.5) : false;
  const manualExhausted = Boolean(raw.hasManual && raw.source === "manual");

  const calBase = (!exhausted && observedActual.requests > 0 && observedActual.weightedUnits > 0)
    ? observedActual
    : actual;

  let status = "unmeasured";
  if (exhausted) status = "exhausted";
  else if (isCurrent) status = "active";
  else if (raw.telemetry === "measured") status = "partial";

  const efforts = [...effortMap.values()]
    .map((e) => ({
      ...e,
      tokenShare: actual.tokens > 0 ? e.tokens / actual.tokens : 0,
      nonCacheShare: actual.nonCacheTokens > 0 ? e.nonCacheTokens / actual.nonCacheTokens : 0,
      costShare: actual.weightedUnits > 0 ? e.weightedUnits / actual.weightedUnits : 0,
    }))
    .sort((a, b) => effortRank(a.effort) - effortRank(b.effort));

  const models = [...modelEffortMap.values()]
    .map((m) => ({
      ...m,
      tokenShare: actual.tokens > 0 ? m.tokens / actual.tokens : 0,
      nonCacheShare: actual.nonCacheTokens > 0 ? m.nonCacheTokens / actual.nonCacheTokens : 0,
      costShare: actual.weightedUnits > 0 ? m.weightedUnits / actual.weightedUnits : 0,
    }))
    .sort((a, b) => b.tokens - a.tokens || b.weightedUnits - a.weightedUnits || a.key.localeCompare(b.key));

  return {
    id: `${raw.telemetry}:${raw.startMs}:${raw.endMs}`,
    startMs: raw.startMs,
    endMs: raw.endMs,
    resetsAtMs: raw.endMs,
    durationMs,
    isCurrent,
    telemetry: raw.telemetry,
    source: raw.source,
    manualExhausted,
    status,
    exhausted,
    peakPercent,
    latestPercent: raw.telemetry === "measured" ? raw.latestPercent : null,
    estimatedPercent: null,
    observedAtMs: raw.observedAtMs ?? null,
    firstEventMs,
    lastEventMs,
    plan: raw.plan || "",
    actual,
    calBase,
    efforts,
    models,
  };
}

function buildWindowsForSpan(poolEvents, poolSnapshots, windowKind, nowMs) {
  const durationMs = windowKind === "7d" ? SEVEN_DAY_MS : FIVE_HOUR_MS;
  const observed = coalesceSnapshots(
    poolSnapshots.filter((s) => s.windowKind === windowKind),
    durationMs,
  );

  const observedBuckets = observed.map(() => []);
  const unallocated = [];

  for (const ev of poolEvents) {
    let matchedIdx = -1;
    for (let i = observed.length - 1; i >= 0; i -= 1) {
      const w = observed[i];
      if (ev.tsMs >= w.startMs && ev.tsMs <= w.endMs) {
        matchedIdx = i;
        break;
      }
    }
    if (matchedIdx >= 0) observedBuckets[matchedIdx].push(ev);
    else unallocated.push(ev);
  }

  const earliestEventMs = poolEvents.length > 0 ? poolEvents[0].tsMs : Infinity;
  const windows = [];
  for (let i = 0; i < observed.length; i += 1) {
    const fin = finalizeWindow(observed[i], observedBuckets[i], nowMs, durationMs);
    if (fin.actual.requests === 0) continue;
    if (!fin.isCurrent && fin.endMs < earliestEventMs) continue;
    windows.push(fin);
  }

  if (unallocated.length > 0) {
    if (windowKind === "7d") {
      const anchorMs = observed.length > 0 ? observed[0].resetsAtMs : defaultWeeklyAnchorMs(nowMs);
      const buckets = new Map();
      for (const ev of unallocated) {
        const diff = anchorMs - ev.tsMs;
        const k = diff > 0 ? Math.floor((diff - 1) / SEVEN_DAY_MS) : -Math.ceil((-diff + 1) / SEVEN_DAY_MS);
        const endMs = anchorMs - k * SEVEN_DAY_MS;
        const startMs = endMs - SEVEN_DAY_MS;
        let b = buckets.get(endMs);
        if (!b) {
          b = { startMs, endMs, events: [] };
          buckets.set(endMs, b);
        }
        b.events.push(ev);
      }
      for (const b of buckets.values()) {
        windows.push(finalizeWindow({
          startMs: b.startMs,
          endMs: b.endMs,
          resetsAtMs: b.endMs,
          telemetry: "estimated",
          source: "activity",
          hasManual: false,
          plan: "",
        }, b.events, nowMs, durationMs));
      }
    } else {
      let i = 0;
      while (i < unallocated.length) {
        const startMs = unallocated[i].tsMs;
        let endMs = startMs + FIVE_HOUR_MS;
        for (const obs of observed) {
          if (obs.startMs > startMs && obs.startMs < endMs) {
            endMs = obs.startMs;
            break;
          }
        }
        const chunk = [];
        while (i < unallocated.length && unallocated[i].tsMs < endMs) {
          chunk.push(unallocated[i]);
          i += 1;
        }
        if (chunk.length > 0) {
          windows.push(finalizeWindow({
            startMs,
            endMs,
            resetsAtMs: endMs,
            telemetry: "estimated",
            source: "activity",
            hasManual: false,
            plan: "",
          }, chunk, nowMs, durationMs));
        }
      }
    }
  }

  windows.sort((a, b) => b.endMs - a.endMs || b.startMs - a.startMs);
  let seenCurrent = false;
  for (const w of windows) {
    if (w.isCurrent) {
      if (seenCurrent) {
        w.isCurrent = false;
        if (w.status === "active") w.status = w.telemetry === "measured" ? "partial" : "unmeasured";
      } else {
        seenCurrent = true;
      }
    }
  }
  return windows;
}

// Flags the weeks whose plan has no 5-hour window. Codex names every window of
// the plan in each reading, so a week it read without ever naming a 5-hour one
// has none (Pro). Other providers may leave an idle 5-hour window out.
function markWeeklyOnly(windows7d, snapshots) {
  const fiveHourReadings = snapshots.filter((s) => s.windowKind === "5h").map((s) => Number(s.observedAtMs));
  for (const w of windows7d) {
    w.weeklyOnly = w.telemetry === "measured" && w.source !== "manual"
      && !fiveHourReadings.some((at) => at >= w.startMs && at <= w.endMs);
  }
}

function weightedMedian(pairs) {
  if (!pairs.length) return 0;
  if (pairs.length <= 2) {
    let sumV = 0;
    let sumW = 0;
    for (const [v, w] of pairs) {
      sumV += v * w;
      sumW += w;
    }
    return sumW > 0 ? sumV / sumW : pairs[0][0];
  }
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  const totalW = sorted.reduce((s, [, w]) => s + w, 0);
  if (totalW <= 0) return sorted[Math.floor(sorted.length / 2)][0];
  const half = totalW / 2;
  let acc = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    acc += sorted[i][1];
    if (acc >= half) return sorted[i][0];
  }
  return sorted.at(-1)[0];
}

function emptyCalibration(measuredCount = 0, exhaustedCount = 0) {
  return {
    calibrated: false,
    sampleCount: 0,
    measuredCount,
    exhaustedCount,
    fullUnits: null,
    fullTokens: null,
    fullNonCache: null,
  };
}

function calibrateSpanBudget(windows, nowMs = Date.now(), { minPercent = 5 } = {}) {
  const measured = windows.filter((w) => {
    const base = w.calBase ?? w.actual;
    return w.telemetry === "measured" && base.requests > 0 && base.weightedUnits > 0;
  });
  const samples = measured.filter((w) => w.exhausted || (w.peakPercent !== null && w.peakPercent >= minPercent));
  const measuredAll = windows.filter((w) => w.telemetry === "measured" && w.actual.requests > 0);
  const exhaustedCount = measuredAll.filter((w) => w.exhausted).length;

  if (samples.length === 0) return emptyCalibration(measuredAll.length, exhaustedCount);

  const unitPairs = [];
  const tokenPairs = [];
  const nonCachePairs = [];

  for (const w of samples) {
    const base = w.calBase ?? w.actual;
    const pct = w.exhausted ? 100 : Math.max(1, w.peakPercent);
    const scale = 100 / pct;
    const ageDays = Math.max(0, (nowMs - (w.endMs || nowMs)) / 86_400_000);
    const recency = Math.exp((-Math.LN2 * ageDays) / RECENCY_HALF_LIFE_DAYS);
    const weight = pct * (w.exhausted ? 1.5 : 1.0) * Math.max(0.25, recency);
    unitPairs.push([base.weightedUnits * scale, weight]);
    tokenPairs.push([base.tokens * scale, weight]);
    nonCachePairs.push([base.nonCacheTokens * scale, weight]);
  }

  const fullUnits = weightedMedian(unitPairs);
  return {
    calibrated: fullUnits > 0,
    sampleCount: samples.length,
    measuredCount: measuredAll.length,
    exhaustedCount,
    fullUnits,
    fullTokens: Math.round(weightedMedian(tokenPairs)),
    fullNonCache: Math.round(weightedMedian(nonCachePairs)),
  };
}

function applyCycleEstimates(windows, cal, { requireMinPercent = 0 } = {}) {
  for (const w of windows) {
    const actTok = w.actual.tokens;
    const actNC = w.actual.nonCacheTokens;
    const actUnits = w.actual.weightedUnits;
    const meetsThreshold = w.exhausted || (w.peakPercent !== null && w.peakPercent >= requireMinPercent);

    if (w.exhausted) {
      w.estimatedFull = {
        tokens: actTok,
        nonCacheTokens: actNC,
        cost: w.actual.cost,
        units: actUnits,
        exact: true,
      };
    } else if (w.telemetry === "measured" && w.peakPercent !== null && w.peakPercent > 0 && actUnits > 0 && meetsThreshold) {
      const base = w.calBase ?? w.actual;
      const rawUnits = base.weightedUnits > 0 ? base.weightedUnits / (w.peakPercent / 100) : 0;
      const alpha = w.peakPercent / (w.peakPercent + SHRINKAGE_PRIOR_PCT);
      const priorUnits = cal.calibrated ? cal.fullUnits : rawUnits;
      const blendedUnits = Math.max(actUnits, alpha * rawUnits + (1 - alpha) * priorUnits);
      const tokPerUnit = actTok / actUnits;
      const ncPerUnit = actNC / actUnits;
      w.estimatedFull = {
        tokens: Math.max(actTok, Math.round(blendedUnits * tokPerUnit)),
        nonCacheTokens: Math.max(actNC, Math.round(blendedUnits * ncPerUnit)),
        cost: Math.max(w.actual.cost, blendedUnits),
        units: blendedUnits,
        exact: false,
      };
    } else if ((cal.calibrated || cal.roughUnits > 0) && actUnits > 0) {
      const budget = cal.calibrated ? cal.fullUnits : cal.roughUnits;
      const estPct = Math.min(100, (actUnits / budget) * 100);
      w.estimatedPercent = estPct;
      const isLikelyFull = cal.calibrated && estPct >= 98;
      const targetUnits = isLikelyFull ? actUnits : Math.max(actUnits, budget);
      const tokPerUnit = actTok / actUnits;
      const ncPerUnit = actNC / actUnits;
      w.estimatedFull = {
        tokens: isLikelyFull ? actTok : Math.max(actTok, Math.round(targetUnits * tokPerUnit)),
        nonCacheTokens: isLikelyFull ? actNC : Math.max(actNC, Math.round(targetUnits * ncPerUnit)),
        cost: isLikelyFull ? w.actual.cost : Math.max(w.actual.cost, targetUnits),
        units: targetUnits,
        exact: isLikelyFull,
        rough: !cal.calibrated,
      };
    } else {
      w.estimatedFull = null;
    }
  }
}

// A plan lasts until a reading names another; weeks before the first reading are
// taken to be on the first plan named. `windows` are newest first.
function fillPlans(windows) {
  let plan = "";
  for (const w of windows.toReversed()) {
    w.plan = w.plan || plan;
    plan = w.plan;
  }
  for (const w of windows) {
    w.plan = w.plan || plan;
    plan = w.plan;
  }
}

// What a full week holds going by these weeks' percentages, however low.
function roughBudget(windows) {
  let units = 0;
  let percent = 0;
  for (const w of windows) {
    const used = (w.calBase ?? w.actual).weightedUnits;
    if (w.telemetry !== "measured" || !(w.peakPercent > 0) || !(used > 0)) continue;
    units += used;
    percent += w.peakPercent;
  }
  return percent > 0 ? units / (percent / 100) : 0;
}

/**
 * Calibrates each plan on its own weeks, as a quota belongs to a plan, and
 * estimates every week from its plan's: `planFull` is the plan's calibrated full
 * week. Right after a plan change there is none, the old plan's says nothing about
 * the new one, and on a larger plan 30% can take weeks to reach, so the new plan's
 * readings so far give a rough one. Returns the newest week's calibration.
 */
function calibrateWeeks(windows7d, nowMs) {
  fillPlans(windows7d);
  const plans = Map.groupBy(windows7d, (w) => w.plan);
  const cals = new Map();
  for (const [plan, weeks] of plans) {
    cals.set(plan, calibrateSpanBudget(weeks, nowMs, { minPercent: MIN_7D_ANALYSIS_PCT }));
  }
  const changedPlan = [...cals.values()].some((cal) => cal.calibrated);
  for (const [plan, weeks] of plans) {
    const cal = cals.get(plan);
    if (!cal.calibrated && changedPlan) cal.roughUnits = roughBudget(weeks);
    applyCycleEstimates(weeks, cal, { requireMinPercent: MIN_7D_ANALYSIS_PCT });
    const planFull = cal.calibrated
      ? { units: cal.fullUnits, tokens: cal.fullTokens, nonCacheTokens: cal.fullNonCache }
      : null;
    for (const w of weeks) w.planFull = planFull;
  }
  return cals.get(windows7d[0]?.plan) ?? emptyCalibration();
}

function buildPoolModelEfforts(poolEvents, cal5h, cal7d) {
  const byKey = new Map();
  let totalTokens = 0;
  let totalNonCache = 0;
  let totalWeightedUnits = 0;

  for (const ev of poolEvents) {
    const units = ev._units;
    totalTokens += ev._tokens;
    totalNonCache += ev.input + ev.output;
    totalWeightedUnits += units;

    const key = `${ev._baseModel}::${ev._effort}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = { key, model: ev._baseModel, effort: ev._effort, ...emptyTotals() };
      byKey.set(key, entry);
    }
    addEventToBucket(entry, ev, units);
  }

  const poolTokensPerUnit = totalWeightedUnits > 0 ? totalTokens / totalWeightedUnits : 0;
  const poolNonCachePerUnit = totalWeightedUnits > 0 ? totalNonCache / totalWeightedUnits : 0;

  const map = new Map();
  for (const entry of byKey.values()) {
    const eligible = entry.effort !== "unspecified"
      && entry.requests >= MIN_ESTIMATOR_REQUESTS
      && entry.tokens >= MIN_ESTIMATOR_TOKENS;
    const tpu = entry.weightedUnits > 0 ? entry.tokens / entry.weightedUnits : 0;
    const npu = entry.weightedUnits > 0 ? entry.nonCacheTokens / entry.weightedUnits : 0;
    const reqs = Math.max(1, entry.requests);
    const totalIn = entry.input + entry.cacheRead + entry.cacheWrite;
    map.set(entry.key, {
      key: entry.key,
      model: entry.model,
      effort: entry.effort,
      requests: entry.requests,
      tokens: entry.tokens,
      nonCacheTokens: entry.nonCacheTokens,
      weightedUnits: entry.weightedUnits,
      eligible,
      tokensPerUnit: tpu,
      nonCachePerUnit: npu,
      avgInputPerReq: Math.round(totalIn / reqs),
      avgOutputPerReq: Math.round(entry.output / reqs),
      cacheHitRate: totalIn > 0 ? entry.cacheRead / totalIn : 0,
      valueRatio: poolTokensPerUnit > 0 ? tpu / poolTokensPerUnit : 1,
      valueRatioNonCache: poolNonCachePerUnit > 0 ? npu / poolNonCachePerUnit : 1,
    });
  }
  return { map, poolTokensPerUnit, poolNonCachePerUnit };
}

// The most-used model matching the provider's baseline combo, or null when it has too
// few requests to be a stable reference.
export function baselineStatsFrom(events, providerGroup) {
  const spec = BASELINE_COMBOS[providerGroup];
  if (!spec || !events?.length) return null;
  const byModel = new Map();
  for (const ev of events) {
    if (ev._effort !== spec.effort || !spec.modelRe.test(ev._baseModel)) continue;
    let b = byModel.get(ev._baseModel);
    if (!b) {
      b = { model: ev._baseModel, effort: spec.effort, ...emptyTotals() };
      byModel.set(ev._baseModel, b);
    }
    addEventToBucket(b, ev, ev._units);
  }
  const best = [...byModel.values()].sort((a, b) => b.requests - a.requests)[0];
  if (!best || best.requests < MIN_ESTIMATOR_REQUESTS || best.weightedUnits <= 0) return null;
  const reqs = Math.max(1, best.requests);
  const totalIn = best.input + best.cacheRead + best.cacheWrite;
  return {
    model: best.model,
    effort: best.effort,
    requests: best.requests,
    unitsPerReq: best.weightedUnits / best.requests,
    tokensPerUnit: best.tokens / best.weightedUnits,
    nonCachePerUnit: best.nonCacheTokens / best.weightedUnits,
    avgInputPerReq: Math.round(totalIn / reqs),
    avgOutputPerReq: Math.round(best.output / reqs),
    cacheHitRate: totalIn > 0 ? best.cacheRead / totalIn : 0,
  };
}

const unitsPerReq = (b) => (b && b.requests > 0 && b.weightedUnits > 0 ? b.weightedUnits / b.requests : null);

function applyBaselineRates(w7, baseline, accountModelData, budget7dUnits, budget5hUnits) {
  if (!baseline) {
    w7.baseline = null;
    w7.mixRate = null;
    for (const m of w7.models ?? []) m.baselineRate = null;
    return;
  }
  const ref = baseline.unitsPerReq;
  const mixUpr = unitsPerReq(w7.actual);
  w7.mixRate = mixUpr !== null ? mixUpr / ref : null;
  const scale = (budget, perUnit) => (budget && budget > 0 ? Math.round(budget * perUnit) : null);
  w7.baseline = {
    model: baseline.model,
    effort: baseline.effort,
    source: baseline.source,
    requests: baseline.requests,
    est7dTokens: scale(budget7dUnits, baseline.tokensPerUnit),
    est7dNonCache: scale(budget7dUnits, baseline.nonCachePerUnit),
    est7dRequests: scale(budget7dUnits, 1 / ref),
    est5hTokens: scale(budget5hUnits, baseline.tokensPerUnit),
    est5hNonCache: scale(budget5hUnits, baseline.nonCachePerUnit),
  };
  for (const m of w7.models ?? []) {
    // Account-wide history is steadier than one week; fall back to the week alone.
    const row = accountModelData.map.get(m.key);
    const upr = row && row.requests >= MIN_BASELINE_RATE_REQUESTS
      ? row.weightedUnits / row.requests
      : (m.requests >= MIN_BASELINE_RATE_REQUESTS ? unitsPerReq(m) : null);
    m.baselineRate = upr !== null ? upr / ref : null;
  }
}

function enrich7dWindow(w7, windows5hAll, poolCal5h, poolModelData, baseline = null, accountModelData = poolModelData) {
  const cal5h = w7.weeklyOnly ? emptyCalibration() : poolCal5h;
  let cycleCount = 0;
  let exhaustedCount = 0;
  let peakTokens = 0;
  let peakNonCache = 0;
  let sumTokens = 0;
  let sumNonCache = 0;
  const contained5h = [];

  for (const w5 of windows5hAll) {
    const anchor = w5.firstEventMs || w5.startMs;
    if (anchor >= w7.startMs && anchor <= w7.endMs) {
      cycleCount += 1;
      if (w5.exhausted) exhaustedCount += 1;
      if (w5.actual.tokens > peakTokens) peakTokens = w5.actual.tokens;
      if (w5.actual.nonCacheTokens > peakNonCache) peakNonCache = w5.actual.nonCacheTokens;
      sumTokens += w5.actual.tokens;
      sumNonCache += w5.actual.nonCacheTokens;
      contained5h.push({
        startMs: w5.startMs,
        endMs: w5.endMs,
        tokens: w5.actual.tokens,
        nonCacheTokens: w5.actual.nonCacheTokens,
        requests: w5.actual.requests,
        peakPercent: w5.peakPercent,
        exhausted: w5.exhausted,
        estimatedFullTokens: w5.estimatedFull?.tokens ?? null,
        estimatedFullNonCache: w5.estimatedFull?.nonCacheTokens ?? null,
      });
    }
  }
  contained5h.sort((a, b) => a.startMs - b.startMs);

  let derivedFullTokens = null;
  let derivedFullNonCache = null;
  if (cal5h.calibrated && cal5h.fullUnits > 0 && w7.actual.weightedUnits > 0) {
    const factor = cal5h.fullUnits / w7.actual.weightedUnits;
    derivedFullTokens = Math.round(w7.actual.tokens * factor);
    derivedFullNonCache = Math.round(w7.actual.nonCacheTokens * factor);
  } else if (cal5h.calibrated) {
    derivedFullTokens = cal5h.fullTokens;
    derivedFullNonCache = cal5h.fullNonCache;
  }

  w7.fiveHourStats = {
    cycleCount,
    exhaustedCount,
    peakTokens,
    peakNonCache,
    avgTokens: cycleCount > 0 ? Math.round(sumTokens / cycleCount) : 0,
    avgNonCache: cycleCount > 0 ? Math.round(sumNonCache / cycleCount) : 0,
    derivedFullTokens,
    derivedFullNonCache,
    windows: contained5h.slice(-20),
  };

  // Concept #2: Primary Model × Effort Benchmark calibrated on this 7d's observed IO/cache.
  const budget7dUnits = w7.estimatedFull?.units ?? w7.planFull?.units ?? null;
  const budget5hUnits = cal5h.calibrated ? cal5h.fullUnits : null;

  const winModels = (w7.models ?? []).filter((m) => m.tokens > 0 && m.weightedUnits > 0);
  const explicitModels = winModels.filter((m) => m.effort !== "unspecified");
  const robustExplicit = explicitModels.filter((m) => m.requests >= 3);
  const primaryPool = robustExplicit.length > 0
    ? robustExplicit
    : (explicitModels.length > 0 ? explicitModels : winModels);
  const primary = [...primaryPool].sort(
    (a, b) => b.tokens - a.tokens || b.weightedUnits - a.weightedUnits || b.requests - a.requests,
  )[0] ?? null;

  if (primary) {
    const reqs = Math.max(1, primary.requests);
    const factor7d = (budget7dUnits && budget7dUnits > 0) ? (budget7dUnits / primary.weightedUnits) : null;
    const factor5h = (budget5hUnits && budget5hUnits > 0) ? (budget5hUnits / primary.weightedUnits) : null;
    const totalIn = primary.input + primary.cacheRead + primary.cacheWrite;
    w7.primaryBenchmark = {
      model: primary.model,
      effort: primary.effort,
      requests: primary.requests,
      tokens: primary.tokens,
      nonCacheTokens: primary.nonCacheTokens,
      tokenShare: primary.tokenShare ?? 0,
      avgInputPerReq: Math.round(totalIn / reqs),
      avgUncachedInputPerReq: Math.round(primary.input / reqs),
      avgOutputPerReq: Math.round(primary.output / reqs),
      avgCacheReadPerReq: Math.round(primary.cacheRead / reqs),
      avgCacheWritePerReq: Math.round(primary.cacheWrite / reqs),
      cacheHitRate: totalIn > 0 ? primary.cacheRead / totalIn : 0,
      reasoningRatio: primary.output > 0 ? primary.reasoning / primary.output : 0,
      est7dTokens: factor7d !== null ? Math.round(primary.tokens * factor7d) : null,
      est7dNonCache: factor7d !== null ? Math.round(primary.nonCacheTokens * factor7d) : null,
      est7dRequests: factor7d !== null ? Math.max(1, Math.round(primary.requests * factor7d)) : null,
      est5hTokens: factor5h !== null ? Math.round(primary.tokens * factor5h) : null,
      est5hNonCache: factor5h !== null ? Math.round(primary.nonCacheTokens * factor5h) : null,
      est5hRequests: factor5h !== null ? Math.max(1, Math.round(primary.requests * factor5h)) : null,
    };
  } else {
    w7.primaryBenchmark = null;
  }

  // Inline single-use 7d/5h estimates & relative value efficiency on each (model, effort).
  const refTokensPerUnit = w7.actual.weightedUnits > 0
    ? (w7.actual.tokens / w7.actual.weightedUnits)
    : poolModelData.poolTokensPerUnit;
  const refNonCachePerUnit = w7.actual.weightedUnits > 0
    ? (w7.actual.nonCacheTokens / w7.actual.weightedUnits)
    : poolModelData.poolNonCachePerUnit;

  for (const m of w7.models ?? []) {
    const winEligible = m.effort !== "unspecified"
      && m.requests >= MIN_ESTIMATOR_REQUESTS
      && m.tokens >= MIN_ESTIMATOR_TOKENS
      && m.weightedUnits > 0;
    const poolRow = poolModelData.map.get(m.key);
    const poolEligible = Boolean(poolRow?.eligible && poolRow.weightedUnits > 0);

    if (winEligible) {
      const f7 = budget7dUnits && budget7dUnits > 0 ? budget7dUnits / m.weightedUnits : null;
      const f5 = budget5hUnits && budget5hUnits > 0 ? budget5hUnits / m.weightedUnits : null;
      const tpu = m.tokens / m.weightedUnits;
      const npu = m.nonCacheTokens / m.weightedUnits;
      m.eligible = true;
      m.estimateSource = "window";
      m.est7d = f7 !== null ? {
        tokens: Math.round(m.tokens * f7),
        nonCacheTokens: Math.round(m.nonCacheTokens * f7),
        requests: Math.max(1, Math.round(m.requests * f7)),
      } : null;
      m.est5h = f5 !== null ? {
        tokens: Math.round(m.tokens * f5),
        nonCacheTokens: Math.round(m.nonCacheTokens * f5),
        requests: Math.max(1, Math.round(m.requests * f5)),
      } : null;
      m.valueRatio = refTokensPerUnit > 0 ? tpu / refTokensPerUnit : 1;
      m.valueRatioNonCache = refNonCachePerUnit > 0 ? npu / refNonCachePerUnit : 1;
    } else if (poolEligible) {
      const f7 = budget7dUnits && budget7dUnits > 0 ? budget7dUnits / poolRow.weightedUnits : null;
      const f5 = budget5hUnits && budget5hUnits > 0 ? budget5hUnits / poolRow.weightedUnits : null;
      m.eligible = true;
      m.estimateSource = "account";
      m.est7d = f7 !== null ? {
        tokens: Math.round(poolRow.tokens * f7),
        nonCacheTokens: Math.round(poolRow.nonCacheTokens * f7),
        requests: Math.max(1, Math.round(poolRow.requests * f7)),
      } : null;
      m.est5h = f5 !== null ? {
        tokens: Math.round(poolRow.tokens * f5),
        nonCacheTokens: Math.round(poolRow.nonCacheTokens * f5),
        requests: Math.max(1, Math.round(poolRow.requests * f5)),
      } : null;
      m.valueRatio = refTokensPerUnit > 0 ? poolRow.tokensPerUnit / refTokensPerUnit : poolRow.valueRatio;
      m.valueRatioNonCache = refNonCachePerUnit > 0 ? poolRow.nonCachePerUnit / refNonCachePerUnit : poolRow.valueRatioNonCache;
    } else {
      m.eligible = false;
      m.estimateSource = "none";
      m.est7d = null;
      m.est5h = null;
      m.valueRatio = null;
      m.valueRatioNonCache = null;
    }
  }

  applyBaselineRates(w7, baseline, accountModelData, budget7dUnits, budget5hUnits);

  // Build deduplicated selectable benchmark options for this 7d cycle:
  // 1) Cycle's most-used explicit combo (marked `isPrimary`, default selected)
  // 2) Other eligible combos used in this cycle
  // 3) Account-wide qualified combos (so early-week cycles can still compare all known combos)
  // 4) Provider 1.0× baseline combo (if not already present)
  const baselineKey = baseline ? `${baseline.model}::${baseline.effort}` : null;
  const primaryKey = w7.primaryBenchmark ? `${w7.primaryBenchmark.model}::${w7.primaryBenchmark.effort}` : null;
  const refUpr = baseline?.unitsPerReq ?? null;
  const benchMap = new Map();
  const winModelByKey = new Map((w7.models ?? []).map((m) => [m.key, m]));

  const pushBench = (item) => {
    if (!item || !item.key || benchMap.has(item.key)) return;
    benchMap.set(item.key, item);
  };

  if (w7.primaryBenchmark && primaryKey) {
    const mRow = winModelByKey.get(primaryKey);
    const accRow = accountModelData.map.get(primaryKey);
    pushBench({
      key: primaryKey,
      model: w7.primaryBenchmark.model,
      effort: w7.primaryBenchmark.effort,
      isPrimary: true,
      isBaseline: primaryKey === baselineKey,
      source: "window",
      cycleTokens: w7.primaryBenchmark.tokens,
      cycleRequests: w7.primaryBenchmark.requests,
      accountRequests: accRow?.requests ?? w7.primaryBenchmark.requests,
      est7dTokens: w7.primaryBenchmark.est7dTokens,
      est7dNonCache: w7.primaryBenchmark.est7dNonCache,
      est7dRequests: w7.primaryBenchmark.est7dRequests,
      est5hTokens: w7.primaryBenchmark.est5hTokens,
      est5hNonCache: w7.primaryBenchmark.est5hNonCache,
      est5hRequests: w7.primaryBenchmark.est5hRequests,
      baselineRate: primaryKey === baselineKey ? 1 : (mRow?.baselineRate ?? null),
      avgInputPerReq: w7.primaryBenchmark.avgInputPerReq,
      avgOutputPerReq: w7.primaryBenchmark.avgOutputPerReq,
      cacheHitRate: w7.primaryBenchmark.cacheHitRate,
    });
  }

  for (const m of [...(w7.models ?? [])].sort((a, b) => b.tokens - a.tokens || b.requests - a.requests)) {
    if (!m || m.effort === "unspecified" || benchMap.has(m.key)) continue;
    if (!m.eligible && !Number.isFinite(m.baselineRate)) continue;
    const accRow = accountModelData.map.get(m.key);
    const useWinProfile = m.estimateSource === "window" || !accRow;
    const reqs = Math.max(1, m.requests);
    const totalIn = m.input + m.cacheRead + m.cacheWrite;
    pushBench({
      key: m.key,
      model: m.model,
      effort: m.effort,
      isPrimary: false,
      isBaseline: m.key === baselineKey,
      source: m.estimateSource === "window" ? "window" : "account",
      cycleTokens: m.tokens,
      cycleRequests: m.requests,
      accountRequests: accRow?.requests ?? m.requests,
      est7dTokens: m.est7d?.tokens ?? null,
      est7dNonCache: m.est7d?.nonCacheTokens ?? null,
      est7dRequests: m.est7d?.requests ?? null,
      est5hTokens: m.est5h?.tokens ?? null,
      est5hNonCache: m.est5h?.nonCacheTokens ?? null,
      est5hRequests: m.est5h?.requests ?? null,
      baselineRate: m.key === baselineKey ? 1 : (Number.isFinite(m.baselineRate) ? m.baselineRate : null),
      avgInputPerReq: useWinProfile ? Math.round(totalIn / reqs) : accRow.avgInputPerReq,
      avgOutputPerReq: useWinProfile ? Math.round(m.output / reqs) : accRow.avgOutputPerReq,
      cacheHitRate: useWinProfile ? (totalIn > 0 ? m.cacheRead / totalIn : 0) : accRow.cacheHitRate,
    });
  }

  const accRows = [...accountModelData.map.values()]
    .filter((r) => r.eligible && r.effort !== "unspecified" && r.weightedUnits > 0 && !benchMap.has(r.key))
    .sort((a, b) => b.requests - a.requests || b.tokens - a.tokens);

  // Reserve a slot for the provider 1.0× baseline so it is never truncated out of the top 8.
  const maxBench = 8;
  const needBaselineSlot = Boolean(w7.baseline && baseline && baselineKey && !benchMap.has(baselineKey));
  const accLimit = needBaselineSlot ? maxBench - 1 : maxBench;

  for (const r of accRows) {
    if (benchMap.size >= accLimit) break;
    const f7 = budget7dUnits && budget7dUnits > 0 ? budget7dUnits / r.weightedUnits : null;
    const f5 = budget5hUnits && budget5hUnits > 0 ? budget5hUnits / r.weightedUnits : null;
    const upr = r.requests >= MIN_BASELINE_RATE_REQUESTS ? r.weightedUnits / r.requests : null;
    pushBench({
      key: r.key,
      model: r.model,
      effort: r.effort,
      isPrimary: false,
      isBaseline: r.key === baselineKey,
      source: "account",
      cycleTokens: 0,
      cycleRequests: 0,
      accountRequests: r.requests,
      est7dTokens: f7 !== null ? Math.round(r.tokens * f7) : null,
      est7dNonCache: f7 !== null ? Math.round(r.nonCacheTokens * f7) : null,
      est7dRequests: f7 !== null ? Math.max(1, Math.round(r.requests * f7)) : null,
      est5hTokens: f5 !== null ? Math.round(r.tokens * f5) : null,
      est5hNonCache: f5 !== null ? Math.round(r.nonCacheTokens * f5) : null,
      est5hRequests: f5 !== null ? Math.max(1, Math.round(r.requests * f5)) : null,
      baselineRate: r.key === baselineKey ? 1 : (refUpr && upr !== null ? upr / refUpr : null),
      avgInputPerReq: r.avgInputPerReq,
      avgOutputPerReq: r.avgOutputPerReq,
      cacheHitRate: r.cacheHitRate,
    });
  }

  if (w7.baseline && baseline && baselineKey && !benchMap.has(baselineKey)) {
    const f5Req = (budget5hUnits && budget5hUnits > 0 && baseline.unitsPerReq > 0)
      ? Math.max(1, Math.round(budget5hUnits / baseline.unitsPerReq))
      : null;
    pushBench({
      key: baselineKey,
      model: w7.baseline.model,
      effort: w7.baseline.effort,
      isPrimary: false,
      isBaseline: true,
      source: w7.baseline.source,
      cycleTokens: 0,
      cycleRequests: 0,
      accountRequests: w7.baseline.requests,
      est7dTokens: w7.baseline.est7dTokens,
      est7dNonCache: w7.baseline.est7dNonCache,
      est7dRequests: w7.baseline.est7dRequests,
      est5hTokens: w7.baseline.est5hTokens,
      est5hNonCache: w7.baseline.est5hNonCache,
      est5hRequests: f5Req,
      baselineRate: 1,
      avgInputPerReq: baseline.avgInputPerReq,
      avgOutputPerReq: baseline.avgOutputPerReq,
      cacheHitRate: baseline.cacheHitRate,
    });
  }

  w7.benchmarks = [...benchMap.values()].slice(0, maxBench);
}

function pushLiveWindows(out, { accountId, harness, windows, observedAtMs, plan }) {
  for (const w of windows ?? []) {
    if (!w || w.percent == null || !w.resetsAt) continue;
    const resetsRaw = Number(w.resetsAt);
    if (!Number.isFinite(resetsRaw) || resetsRaw <= 0) continue;
    const resetsAtMs = resetsRaw < 1e12 ? Math.floor(resetsRaw * 1000) : Math.floor(resetsRaw);
    const id = String(w.id || "");
    const dur = Number(w.durationSec) || 0;
    let poolId = "default";
    let windowKind = dur >= 86400 ? "7d" : "5h";
    if (harness === "claude") {
      if (id === "session") { poolId = "default"; windowKind = "5h"; }
      else if (id === "weekly_all") { poolId = "default"; windowKind = "7d"; }
      else if (id.startsWith("weekly_scoped:")) { poolId = id; windowKind = "7d"; }
    } else if (harness === "codex") {
      const colon = id.indexOf(":");
      poolId = colon > 0 ? id.slice(0, colon) : "codex";
      const slot = colon > 0 ? id.slice(colon + 1) : id;
      windowKind = (dur >= 86400 || slot === "secondary") ? "7d" : "5h";
    } else if (harness === "antigravity") {
      const dash = id.indexOf("-");
      poolId = dash > 0 ? id.slice(0, dash) : "gemini";
      if (poolId === "3p") continue;
      const span = dash > 0 ? id.slice(dash + 1) : id;
      windowKind = (dur >= 86400 || span === "weekly" || span === "7d") ? "7d" : "5h";
    }
    out.push({
      accountId,
      harness,
      poolId,
      windowKind,
      windowId: id,
      durationSec: dur || (windowKind === "7d" ? 7 * 86400 : 5 * 3600),
      resetsAtMs,
      observedAtMs,
      usedPercent: Number(w.percent),
      latestPercent: Number(w.percent),
      exhausted: Number(w.percent) >= 99.5,
      plan,
      source: "live",
    });
  }
}

function liveLimitSnapshotsFrom(liveLimits) {
  if (!liveLimits || typeof liveLimits !== "object") return [];
  const out = [];
  for (const [providerId, entry] of Object.entries(liveLimits)) {
    const rep = entry?.report?.status === "ok"
      ? entry.report
      : (entry?.lastGood?.status === "ok" ? entry.lastGood : null);
    if (!rep) continue;
    let baseAccountId = null;
    let harness = null;
    if (providerId === "claude" || providerId.startsWith("claude-")) {
      baseAccountId = providerId;
      harness = "claude";
    } else if (providerId === "codex") {
      baseAccountId = "codex";
      harness = "codex";
    } else if (providerId === "agy" || providerId === "antigravity") {
      baseAccountId = "agy";
      harness = "antigravity";
    }
    if (!baseAccountId) continue;
    const plan = typeof rep.plan === "string" ? rep.plan : "";

    if (Array.isArray(rep.accounts) && rep.accounts.length > 0) {
      for (const sub of rep.accounts) {
        if (!sub || sub.status !== "ok" || !Array.isArray(sub.windows)) continue;
        const email = String(sub.email || sub.label || "").trim().toLowerCase();
        const subAccId = email.includes("@")
          ? `${baseAccountId}:${email}`
          : (sub.id ? `${baseAccountId}:${String(sub.id).replace(/^email:/i, "")}` : baseAccountId);
        const obsRaw = Number(sub.observedAt ?? rep.observedAt) || 0;
        const observedAtMs = obsRaw > 0 ? (obsRaw < 1e12 ? obsRaw * 1000 : obsRaw) : Date.now();
        pushLiveWindows(out, { accountId: subAccId, harness, windows: sub.windows, observedAtMs, plan });
      }
      continue;
    }

    if (!Array.isArray(rep.windows)) continue;
    let accountId = baseAccountId;
    const repAccount = typeof rep.account === "string" ? rep.account.trim().toLowerCase() : "";
    if (repAccount && !accountId.includes(":")) {
      accountId = repAccount.includes(":") ? repAccount : `${accountId}:${repAccount}`;
    }
    const obsRaw = Number(rep.observedAt) || 0;
    const observedAtMs = obsRaw > 0 ? (obsRaw < 1e12 ? obsRaw * 1000 : obsRaw) : Date.now();
    pushLiveWindows(out, { accountId, harness, windows: rep.windows, observedAtMs, plan });
  }
  return out;
}

function buildModelEffortMatrix(accountModelData, providerGroup, cal7d, cal5h, baseline) {
  const canonical = PROVIDER_EFFORT_LEVELS[providerGroup] ?? ["low", "medium", "high"];
  const effortSet = new Set(canonical);
  const byModel = new Map();
  const baselineKey = baseline ? `${baseline.model}::${baseline.effort}` : null;
  const refUpr = baseline?.unitsPerReq ?? null;

  let mostUsedKey = null;
  let mostUsedTokens = -1;

  for (const row of accountModelData?.map?.values() ?? []) {
    if (!row || !row.model || row.effort === "unspecified") continue;
    let mEntry = byModel.get(row.model);
    if (!mEntry) {
      mEntry = { model: row.model, totalTokens: 0, totalRequests: 0, hasQualifiedCell: false, byEffort: new Map() };
      byModel.set(row.model, mEntry);
    }
    mEntry.totalTokens += row.tokens;
    mEntry.totalRequests += row.requests;
    mEntry.byEffort.set(row.effort, row);
    if (row.requests >= MIN_BASELINE_RATE_REQUESTS && row.weightedUnits > 0) {
      mEntry.hasQualifiedCell = true;
      effortSet.add(row.effort);
      if (row.tokens > mostUsedTokens) {
        mostUsedTokens = row.tokens;
        mostUsedKey = row.key;
      }
    }
  }

  const effortColumns = [...effortSet].sort((a, b) => effortRank(a) - effortRank(b));
  const budget7dUnits = cal7d?.calibrated && cal7d.fullUnits > 0 ? cal7d.fullUnits : null;
  const budget5hUnits = cal5h?.calibrated && cal5h.fullUnits > 0 ? cal5h.fullUnits : null;

  const allModels = [...byModel.values()].sort(
    (a, b) => b.totalTokens - a.totalTokens || b.totalRequests - a.totalRequests || a.model.localeCompare(b.model),
  );
  const qualifiedModels = allModels.filter((m) => m.hasQualifiedCell);
  const keptModels = qualifiedModels.length > 0 ? qualifiedModels : allModels;

  const models = keptModels.map((m) => {
    const cells = effortColumns.map((effort) => {
      const key = `${m.model}::${effort}`;
      const row = m.byEffort.get(effort) ?? null;
      const hasData = Boolean(row && row.requests >= MIN_BASELINE_RATE_REQUESTS && row.weightedUnits > 0);
      if (!hasData) {
        return {
          key,
          effort,
          hasData: false,
          requests: row?.requests ?? 0,
          tokens: row?.tokens ?? 0,
          nonCacheTokens: row?.nonCacheTokens ?? 0,
          est7dTokens: null,
          est7dNonCache: null,
          est5hTokens: null,
          est5hNonCache: null,
          baselineRate: null,
          avgInputPerReq: 0,
          avgOutputPerReq: 0,
          cacheHitRate: 0,
          isBaseline: key === baselineKey,
          isMostUsed: false,
        };
      }
      const upr = row.weightedUnits / row.requests;
      const baselineRate = key === baselineKey ? 1 : (refUpr ? upr / refUpr : null);
      return {
        key,
        effort,
        hasData: true,
        requests: row.requests,
        tokens: row.tokens,
        nonCacheTokens: row.nonCacheTokens,
        est7dTokens: budget7dUnits !== null ? Math.round(budget7dUnits * row.tokensPerUnit) : null,
        est7dNonCache: budget7dUnits !== null ? Math.round(budget7dUnits * row.nonCachePerUnit) : null,
        est5hTokens: budget5hUnits !== null ? Math.round(budget5hUnits * row.tokensPerUnit) : null,
        est5hNonCache: budget5hUnits !== null ? Math.round(budget5hUnits * row.nonCachePerUnit) : null,
        baselineRate,
        avgInputPerReq: row.avgInputPerReq,
        avgOutputPerReq: row.avgOutputPerReq,
        cacheHitRate: row.cacheHitRate,
        isBaseline: key === baselineKey,
        isMostUsed: key === mostUsedKey,
      };
    });
    return {
      model: m.model,
      totalTokens: m.totalTokens,
      totalRequests: m.totalRequests,
      cells,
    };
  });

  return { effortColumns, models };
}

function buildAggregateView(mode, cycles, {
  scaleTokens,
  scaleNonCache,
  totalCycles,
  cal5h,
  cal7d,
  baseline,
  refFull = null,
}) {
  if (!Array.isArray(cycles) || cycles.length === 0) return null;
  const n = cycles.length;
  let startMs = Infinity;
  let endMs = 0;

  let sumTokens = 0;
  let sumNonCache = 0;
  let sumInput = 0;
  let sumOutput = 0;
  let sumCacheRead = 0;
  let sumCacheWrite = 0;
  let sumReasoning = 0;
  let sumCost = 0;
  let sumRequests = 0;
  let sumWeightedUnits = 0;

  let sumFhCycles = 0;
  let sumFhExhausted = 0;
  let sumFhPeakTok = 0;
  let sumFhPeakNC = 0;
  let sumFhWinTok = 0;
  let sumFhWinNC = 0;
  let maxFhPeakTok = 0;
  let maxFhPeakNC = 0;
  let sumPct = 0;
  let pctCount = 0;

  const modelMap = new Map();
  const effortMap = new Map();

  for (const w of cycles) {
    if (w.startMs < startMs) startMs = w.startMs;
    if (w.endMs > endMs) endMs = w.endMs;
    const sc = scaleTokens(w);
    const scNC = scaleNonCache(w, sc);

    sumTokens += (w.actual.tokens ?? 0) * sc;
    sumNonCache += (w.actual.nonCacheTokens ?? 0) * scNC;
    sumInput += (w.actual.input ?? 0) * scNC;
    sumOutput += (w.actual.output ?? 0) * scNC;
    sumCacheRead += (w.actual.cacheRead ?? 0) * sc;
    sumCacheWrite += (w.actual.cacheWrite ?? 0) * sc;
    sumReasoning += (w.actual.reasoning ?? 0) * scNC;
    sumCost += (w.actual.cost ?? 0) * sc;
    sumRequests += (w.actual.requests ?? 0) * sc;
    sumWeightedUnits += (w.actual.weightedUnits ?? 0) * sc;

    const fh = w.fiveHourStats ?? {};
    const fhCnt = fh.cycleCount ?? 0;
    sumFhCycles += fhCnt;
    sumFhExhausted += fh.exhaustedCount ?? 0;
    sumFhPeakTok += fh.peakTokens ?? 0;
    sumFhPeakNC += fh.peakNonCache ?? 0;
    sumFhWinTok += (fh.avgTokens ?? 0) * fhCnt;
    sumFhWinNC += (fh.avgNonCache ?? 0) * fhCnt;
    if ((fh.peakTokens ?? 0) > maxFhPeakTok) maxFhPeakTok = fh.peakTokens ?? 0;
    if ((fh.peakNonCache ?? 0) > maxFhPeakNC) maxFhPeakNC = fh.peakNonCache ?? 0;

    if (w.exhausted) {
      sumPct += 100;
      pctCount += 1;
    } else if (w.peakPercent !== null && Number.isFinite(w.peakPercent)) {
      sumPct += w.peakPercent;
      pctCount += 1;
    }

    for (const m of w.models ?? []) {
      const key = m.key || `${m.model}::${m.effort}`;
      let entry = modelMap.get(key);
      if (!entry) {
        entry = {
          key,
          model: m.model,
          effort: m.effort,
          tokens: 0,
          nonCacheTokens: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          cost: 0,
          requests: 0,
          weightedUnits: 0,
        };
        modelMap.set(key, entry);
      }
      entry.tokens += (m.tokens ?? 0) * sc;
      entry.nonCacheTokens += (m.nonCacheTokens ?? 0) * scNC;
      entry.input += (m.input ?? 0) * scNC;
      entry.output += (m.output ?? 0) * scNC;
      entry.cacheRead += (m.cacheRead ?? 0) * sc;
      entry.cacheWrite += (m.cacheWrite ?? 0) * sc;
      entry.reasoning += (m.reasoning ?? 0) * scNC;
      entry.cost += (m.cost ?? 0) * sc;
      entry.requests += (m.requests ?? 0) * sc;
      entry.weightedUnits += (m.weightedUnits ?? 0) * sc;

      let eff = effortMap.get(m.effort);
      if (!eff) {
        eff = { effort: m.effort, tokens: 0, nonCacheTokens: 0, requests: 0 };
        effortMap.set(m.effort, eff);
      }
      eff.tokens += (m.tokens ?? 0) * sc;
      eff.nonCacheTokens += (m.nonCacheTokens ?? 0) * scNC;
      eff.requests += (m.requests ?? 0) * sc;
    }
  }

  const avgTok = Math.round(sumTokens / n);
  const avgNC = Math.round(sumNonCache / n);
  const avgUnits = sumWeightedUnits / n;
  const avgReqs = Math.max(0, Math.round(sumRequests / n));

  const actual = {
    tokens: avgTok,
    nonCacheTokens: avgNC,
    input: Math.round(sumInput / n),
    output: Math.round(sumOutput / n),
    cacheRead: Math.round(sumCacheRead / n),
    cacheWrite: Math.round(sumCacheWrite / n),
    reasoning: Math.round(sumReasoning / n),
    cost: sumCost / n,
    requests: avgReqs,
    weightedUnits: avgUnits,
  };

  const models = [...modelMap.values()]
    .map((m) => ({
      key: m.key,
      model: m.model,
      effort: m.effort,
      tokens: Math.round(m.tokens / n),
      nonCacheTokens: Math.round(m.nonCacheTokens / n),
      input: Math.round(m.input / n),
      output: Math.round(m.output / n),
      cacheRead: Math.round(m.cacheRead / n),
      cacheWrite: Math.round(m.cacheWrite / n),
      reasoning: Math.round(m.reasoning / n),
      cost: m.cost / n,
      requests: Math.max(1, Math.round(m.requests / n)),
      weightedUnits: m.weightedUnits / n,
      tokenShare: avgTok > 0 ? (m.tokens / n) / avgTok : 0,
    }))
    .filter((m) => m.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || b.requests - a.requests);

  const efforts = [...effortMap.values()]
    .map((e) => ({
      effort: e.effort,
      tokens: Math.round(e.tokens / n),
      nonCacheTokens: Math.round(e.nonCacheTokens / n),
      requests: Math.max(1, Math.round(e.requests / n)),
      tokenShare: avgTok > 0 ? (e.tokens / n) / avgTok : 0,
    }))
    .filter((e) => e.tokens > 0)
    .sort((a, b) => effortRank(a.effort) - effortRank(b.effort));

  let derivedFullTokens = null;
  let derivedFullNonCache = null;
  if (cal5h?.calibrated && cal5h.fullUnits > 0 && avgUnits > 0) {
    const f5 = cal5h.fullUnits / avgUnits;
    derivedFullTokens = Math.round(avgTok * f5);
    derivedFullNonCache = Math.round(avgNC * f5);
  } else if (cal5h?.calibrated) {
    derivedFullTokens = cal5h.fullTokens;
    derivedFullNonCache = cal5h.fullNonCache;
  }

  const estimatedFull = mode === "avg_full"
    ? { tokens: avgTok, nonCacheTokens: avgNC, cost: actual.cost, units: avgUnits, exact: true }
    : (refFull
      ? { tokens: refFull.actual.tokens, nonCacheTokens: refFull.actual.nonCacheTokens, cost: refFull.actual.cost, units: refFull.actual.weightedUnits, exact: false }
      : (cal7d?.calibrated ? { tokens: cal7d.fullTokens, nonCacheTokens: cal7d.fullNonCache, cost: cal7d.fullUnits, units: cal7d.fullUnits, exact: false } : null));

  const budget7dUnits = mode === "avg_full"
    ? (avgUnits > 0 ? avgUnits : (cal7d?.calibrated ? cal7d.fullUnits : null))
    : (estimatedFull?.units ?? (cal7d?.calibrated ? cal7d.fullUnits : null));
  const budget5hUnits = cal5h?.calibrated && cal5h.fullUnits > 0 ? cal5h.fullUnits : null;

  const explicitModels = models.filter((m) => m.effort !== "unspecified" && m.weightedUnits > 0);
  const primary = (explicitModels.length > 0 ? explicitModels : models.filter((m) => m.weightedUnits > 0))[0] ?? null;
  let primaryBenchmark = null;
  if (primary && primary.weightedUnits > 0) {
    const f7 = budget7dUnits && budget7dUnits > 0 ? budget7dUnits / primary.weightedUnits : null;
    const f5 = budget5hUnits && budget5hUnits > 0 ? budget5hUnits / primary.weightedUnits : null;
    const totalIn = primary.input + primary.cacheRead + primary.cacheWrite;
    primaryBenchmark = {
      model: primary.model,
      effort: primary.effort,
      requests: primary.requests,
      tokens: primary.tokens,
      nonCacheTokens: primary.nonCacheTokens,
      tokenShare: primary.tokenShare,
      cacheHitRate: totalIn > 0 ? primary.cacheRead / totalIn : 0,
      est7dTokens: f7 !== null ? Math.round(primary.tokens * f7) : null,
      est7dNonCache: f7 !== null ? Math.round(primary.nonCacheTokens * f7) : null,
      est5hTokens: f5 !== null ? Math.round(primary.tokens * f5) : null,
      est5hNonCache: f5 !== null ? Math.round(primary.nonCacheTokens * f5) : null,
    };
  }

  const mixRate = baseline?.unitsPerReq > 0 && avgReqs > 0 && avgUnits > 0
    ? (avgUnits / avgReqs) / baseline.unitsPerReq
    : null;

  // Across plans an average of tokens has no one quota to compare with: average
  // each cycle's share of its own plan's instead.
  const shares = new Set(cycles.map((w) => w.plan)).size > 1
    ? cycles.filter((w) => w.estimatedFull?.tokens > 0).map((w) => Math.min(1, w.actual.tokens / w.estimatedFull.tokens))
    : [];
  let peakPercent = pctCount > 0 ? Math.round(sumPct / pctCount) : null;
  if (mode === "avg_full") peakPercent = 100;
  else if (shares.length > 0) peakPercent = Math.round((shares.reduce((sum, v) => sum + v, 0) / shares.length) * 100);
  else if (estimatedFull?.tokens > 0) peakPercent = Math.min(100, Math.round((avgTok / estimatedFull.tokens) * 100));

  return {
    mode,
    sourceKind: "aggregate",
    sampleCount: n,
    totalCycles,
    startMs: Number.isFinite(startMs) ? startMs : 0,
    endMs,
    peakPercent,
    exhausted: mode === "avg_full",
    manualExhausted: false,
    actual,
    estimatedFull,
    primaryBenchmark,
    baseline: baseline ? { model: baseline.model, effort: baseline.effort, source: baseline.source, requests: baseline.requests } : null,
    mixRate,
    fiveHourStats: {
      cycleCount: Math.round((sumFhCycles / n) * 10) / 10,
      exhaustedCount: Math.round((sumFhExhausted / n) * 10) / 10,
      peakTokens: Math.round(sumFhPeakTok / n),
      peakNonCache: Math.round(sumFhPeakNC / n),
      avgTokens: sumFhCycles > 0 ? Math.round(sumFhWinTok / sumFhCycles) : 0,
      avgNonCache: sumFhCycles > 0 ? Math.round(sumFhWinNC / sumFhCycles) : 0,
      maxPeakTokens: maxFhPeakTok,
      maxPeakNonCache: maxFhPeakNC,
      derivedFullTokens,
      derivedFullNonCache,
      windows: cycles
        .slice()
        .sort((a, b) => a.startMs - b.startMs)
        .map((w) => ({
          startMs: w.startMs,
          endMs: w.endMs,
          tokens: mode === "avg_full" ? (w.estimatedFull?.tokens ?? w.actual.tokens) : w.actual.tokens,
          nonCacheTokens: mode === "avg_full" ? (w.estimatedFull?.nonCacheTokens ?? w.actual.nonCacheTokens) : w.actual.nonCacheTokens,
          exhausted: Boolean(w.exhausted),
          peakPercent: w.peakPercent,
        })),
    },
    models,
    efforts,
  };
}

/**
 * All-time cycle figures for one pool, taken over every 7d window rather than
 * the visible slice: lifetime tokens, cycle count, and the busiest cycle.
 */
function poolCycleStats(poolEvents, windows7dAll) {
  let tokens = 0;
  let nonCacheTokens = 0;
  for (const ev of poolEvents) {
    tokens += ev._tokens;
    nonCacheTokens += (ev.input ?? 0) + (ev.output ?? 0);
  }
  let peakTokens = 0;
  let peakNonCacheTokens = 0;
  let sinceMs = null;
  for (const w of windows7dAll) {
    peakTokens = Math.max(peakTokens, w.actual?.tokens ?? 0);
    peakNonCacheTokens = Math.max(peakNonCacheTokens, w.actual?.nonCacheTokens ?? 0);
    if (Number.isFinite(w.startMs) && (sinceMs == null || w.startMs < sinceMs)) sinceMs = w.startMs;
  }
  return {
    cycles: windows7dAll.length,
    tokens,
    nonCacheTokens,
    peakTokens,
    peakNonCacheTokens,
    sinceMs,
  };
}

function buildSummaryViews(windows7dAll, windows5hAll, cal5h, cal7d, poolModelData, baseline, accountModelData) {
  if (!Array.isArray(windows7dAll) || windows7dAll.length === 0) {
    return { peakFull: null, avgFull: null, avgActual: null };
  }
  for (const w of windows7dAll) {
    if (!w.fiveHourStats) {
      enrich7dWindow(w, windows5hAll, cal5h, poolModelData, baseline, accountModelData);
    }
  }

  const pickMax = (list) => [...list].sort(
    (a, b) => (b.actual.tokens - a.actual.tokens) || ((b.peakPercent ?? -1) - (a.peakPercent ?? -1)) || (b.endMs - a.endMs),
  )[0] ?? null;

  const exhausted = windows7dAll.filter((w) => w.exhausted && w.actual.tokens > 0);
  const nearFull = windows7dAll.filter((w) => w.peakPercent !== null && w.peakPercent >= 80 && w.actual.tokens > 0);
  const qualified = windows7dAll.filter((w) => w.qualified && w.actual.tokens > 0);
  const nonEmpty = windows7dAll.filter((w) => w.actual.tokens > 0);

  let peakKind = "max_observed";
  let peakChosen = null;
  if (exhausted.length > 0) {
    peakKind = "exhausted";
    peakChosen = pickMax(exhausted);
  } else if (nearFull.length > 0) {
    peakKind = "near_full";
    peakChosen = pickMax(nearFull);
  } else if (qualified.length > 0) {
    peakKind = "qualified";
    peakChosen = pickMax(qualified);
  } else {
    peakChosen = pickMax(nonEmpty) ?? windows7dAll[0];
  }

  const peakFull = peakChosen ? {
    mode: "peak_full",
    sourceKind: peakKind,
    sampleCount: 1,
    totalCycles: windows7dAll.length,
    startMs: peakChosen.startMs,
    endMs: peakChosen.endMs,
    peakPercent: peakChosen.exhausted ? 100 : peakChosen.peakPercent,
    exhausted: Boolean(peakChosen.exhausted),
    manualExhausted: Boolean(peakChosen.manualExhausted),
    actual: peakChosen.actual,
    estimatedFull: peakChosen.estimatedFull ?? null,
    primaryBenchmark: peakChosen.primaryBenchmark ?? null,
    baseline: peakChosen.baseline ?? null,
    mixRate: peakChosen.mixRate ?? null,
    fiveHourStats: peakChosen.fiveHourStats ?? {},
    models: peakChosen.models ?? [],
    efforts: peakChosen.efforts ?? [],
  } : null;

  // Avg Full: prefer >=2 qualified (>=30%) cycles when available; otherwise average across all
  // substantive cycles (>=5% of peak actual volume) that carry a calibrated full-cycle estimate,
  // avoiding distortion from tiny 1-session bootstrap weeks.
  const withEst = windows7dAll.filter((w) => w.actual.tokens > 0 && w.estimatedFull?.tokens > 0);
  const maxActual = Math.max(0, ...windows7dAll.map((w) => w.actual.tokens ?? 0));
  const qualEst = withEst.filter((w) => w.qualified);
  const substEst = withEst.filter((w) => w.actual.tokens >= maxActual * 0.05);
  const avgFullPool = qualEst.length >= 2
    ? qualEst
    : (substEst.length > 0 ? substEst : (withEst.length > 0 ? withEst : nonEmpty));

  const avgFull = buildAggregateView("avg_full", avgFullPool, {
    scaleTokens: (w) => (w.actual.tokens > 0 && w.estimatedFull?.tokens > 0 ? w.estimatedFull.tokens / w.actual.tokens : 1),
    scaleNonCache: (w, sc) => (w.actual.nonCacheTokens > 0 && w.estimatedFull?.nonCacheTokens > 0 ? w.estimatedFull.nonCacheTokens / w.actual.nonCacheTokens : sc),
    totalCycles: windows7dAll.length,
    cal5h,
    cal7d,
    baseline,
  });

  const avgActualPool = nonEmpty.length > 0 ? nonEmpty : windows7dAll;
  const avgActual = buildAggregateView("avg_actual", avgActualPool, {
    scaleTokens: () => 1,
    scaleNonCache: () => 1,
    totalCycles: windows7dAll.length,
    cal5h,
    cal7d,
    baseline,
    refFull: avgFull,
  });

  return { peakFull, avgFull, avgActual };
}

function pickPeakFullCycle(windows7dAll, windows5hAll, cal5h, poolModelData, baseline, accountModelData) {
  if (!Array.isArray(windows7dAll) || windows7dAll.length === 0) return null;
  const pickMax = (list) => [...list].sort(
    (a, b) => (b.actual.tokens - a.actual.tokens) || ((b.peakPercent ?? -1) - (a.peakPercent ?? -1)) || (b.endMs - a.endMs),
  )[0] ?? null;

  const exhausted = windows7dAll.filter((w) => w.exhausted && w.actual.tokens > 0);
  const nearFull = windows7dAll.filter((w) => w.peakPercent !== null && w.peakPercent >= 80 && w.actual.tokens > 0);
  const qualified = windows7dAll.filter((w) => w.qualified && w.actual.tokens > 0);
  const nonEmpty = windows7dAll.filter((w) => w.actual.tokens > 0);

  let kind = "max_observed";
  let chosen = null;
  if (exhausted.length > 0) {
    kind = "exhausted";
    chosen = pickMax(exhausted);
  } else if (nearFull.length > 0) {
    kind = "near_full";
    chosen = pickMax(nearFull);
  } else if (qualified.length > 0) {
    kind = "qualified";
    chosen = pickMax(qualified);
  } else {
    chosen = pickMax(nonEmpty) ?? windows7dAll[0];
  }
  if (!chosen) return null;

  if (!chosen.fiveHourStats) {
    enrich7dWindow(chosen, windows5hAll, cal5h, poolModelData, baseline, accountModelData);
  }
  const fh = chosen.fiveHourStats ?? {};
  return {
    kind,
    startMs: chosen.startMs,
    endMs: chosen.endMs,
    peakPercent: chosen.exhausted ? 100 : chosen.peakPercent,
    exhausted: Boolean(chosen.exhausted),
    manualExhausted: Boolean(chosen.manualExhausted),
    actual: chosen.actual,
    efforts: chosen.efforts ?? [],
    estimatedFull: chosen.estimatedFull ?? null,
    mixRate: chosen.mixRate ?? null,
    fiveHourStats: {
      cycleCount: fh.cycleCount ?? 0,
      exhaustedCount: fh.exhaustedCount ?? 0,
      peakTokens: fh.peakTokens ?? 0,
      peakNonCache: fh.peakNonCache ?? 0,
      derivedFullTokens: fh.derivedFullTokens ?? null,
      derivedFullNonCache: fh.derivedFullNonCache ?? null,
    },
  };
}

export const PLAN_SUMMARY_TABS = Object.freeze(["current", "avg_actual", "peak_full"]);

// Resolves the active Plan Usage view and the 3 equal-level summary cards
// (Current usage / Avg usage / Peak full). Selecting a week in the top 7d
// chart drives the Current card directly; avgFull is no longer a tab.
export function resolvePlanViewState(pool, { summaryTab = "current", selected7dIndex = null } = {}) {
  const windows7d = pool?.windows7d ?? [];
  const defaultCurrentIdx = windows7d.length > 0
    ? Math.max(0, windows7d.findIndex((w) => w.isCurrent))
    : null;
  const safeSelectedIdx = Number.isInteger(selected7dIndex) && selected7dIndex >= 0 && selected7dIndex < windows7d.length
    ? selected7dIndex
    : null;
  const currentIdx = safeSelectedIdx ?? defaultCurrentIdx;
  const currentWin = currentIdx !== null ? (windows7d[currentIdx] ?? null) : null;
  const currentView = currentWin
    ? { ...currentWin, mode: "current", sampleCount: 1, totalCycles: windows7d.length }
    : null;

  const summaryViews = pool?.summaryViews ?? {};
  const peakView = summaryViews.peakFull ?? windows7d[0] ?? null;
  const avgActualView = summaryViews.avgActual ?? peakView;
  const effectiveTab = summaryTab === "avg_actual" || summaryTab === "peak_full" ? summaryTab : "current";
  const activeView = effectiveTab === "avg_actual"
    ? avgActualView
    : (effectiveTab === "peak_full" ? peakView : currentView);

  return {
    tabs: PLAN_SUMMARY_TABS,
    effectiveTab,
    defaultCurrentIdx,
    selected7dIndex: safeSelectedIdx,
    currentIdx,
    isCustomCycle: safeSelectedIdx !== null && safeSelectedIdx !== defaultCurrentIdx,
    highlightedBarIdx: effectiveTab === "current" || safeSelectedIdx !== null ? currentIdx : null,
    views: {
      current: currentView,
      avg_actual: avgActualView,
      peak_full: peakView,
    },
    activeView,
  };
}

export function derivePlanUsage({
  events = [],
  snapshots = [],
  liveLimits = null,
  nowMs = Date.now(),
  max7dWindows = 16,
} = {}) {
  const eventsByAccountPool = new Map();
  const discoveredAccounts = new Map();

  const ensureAccountMeta = (accountId, harness, poolId) => {
    let meta = discoveredAccounts.get(accountId);
    if (!meta) {
      const group = providerGroupOf(accountId, harness);
      const base = PROVIDER_META[group];
      const ident = parseAccountIdentity(accountId);
      meta = {
        id: accountId,
        providerGroup: group,
        harness: base?.harness ?? harness,
        name: base?.name ?? accountId,
        accountLabel: ident.accountLabel,
        email: ident.email,
        defaultPool: base?.defaultPool ?? poolId,
        pools: new Set([base?.defaultPool ?? poolId]),
        plan: "",
        planReadAtMs: 0,
      };
      discoveredAccounts.set(accountId, meta);
    }
    if (poolId) meta.pools.add(poolId);
    return meta;
  };

  for (const raw of events ?? []) {
    const tsMs = Math.floor(Number(raw?.tsMs) || 0);
    if (tsMs <= 0) continue;
    const cls = classifyEventPool(raw);
    if (!cls) continue;
    const inp = nonNeg(raw.input);
    const out = nonNeg(raw.output);
    const cr = nonNeg(raw.cacheRead);
    const cw = nonNeg(raw.cacheWrite);
    const tot = inp + out + cr + cw;
    if (tot <= 0) continue;

    const effort = resolveEventEffort(raw.effort, raw.model) || "unspecified";
    const baseModel = stripEffortFromModel(raw.model);
    const ev = {
      tsMs,
      harness: cls.harness,
      provider: String(raw.provider || "unknown"),
      model: String(raw.model || "unknown"),
      sessionId: String(raw.sessionId || ""),
      input: inp,
      output: out,
      cacheRead: cr,
      cacheWrite: cw,
      reasoning: nonNeg(raw.reasoning),
      cost: nonNeg(raw.cost),
      activeMs: nonNeg(raw.activeMs),
      _accountId: cls.accountId,
      _poolId: cls.poolId,
      _effort: effort,
      _baseModel: baseModel,
      _tokens: tot,
      _units: eventQuotaUnits(raw),
    };
    ensureAccountMeta(cls.accountId, cls.harness, cls.poolId);
    const apKey = `${cls.accountId}::${cls.poolId}`;
    let list = eventsByAccountPool.get(apKey);
    if (!list) {
      list = [];
      eventsByAccountPool.set(apKey, list);
    }
    list.push(ev);
  }

  const eventsByGroup = new Map();
  for (const [apKey, list] of eventsByAccountPool) {
    list.sort((a, b) => a.tsMs - b.tsMs);
    const group = discoveredAccounts.get(apKey.slice(0, apKey.lastIndexOf("::")))?.providerGroup;
    if (!group) continue;
    if (!eventsByGroup.has(group)) eventsByGroup.set(group, []);
    eventsByGroup.get(group).push(...list);
  }
  // Provider-wide fallback for accounts that rarely use the baseline combo themselves.
  const groupBaselines = new Map();
  for (const [group, list] of eventsByGroup) {
    const b = baselineStatsFrom(list, group);
    if (b) groupBaselines.set(group, { ...b, source: "provider" });
  }

  const allSnapshots = [...(snapshots ?? []), ...liveLimitSnapshotsFrom(liveLimits)];
  const snapsByAccountPool = new Map();
  for (const s of allSnapshots) {
    const accountId = String(s?.accountId || "").trim();
    const poolId = String(s?.poolId || "default").trim() || "default";
    if (!accountId || poolId.startsWith("weekly_scoped:")) continue;
    if ((s.harness === "antigravity" || accountId.startsWith("agy")) && poolId === "3p") continue;
    const meta = ensureAccountMeta(accountId, String(s.harness || accountId), poolId);
    // The newest reading names the plan, so an upgrade shows at once.
    const readAtMs = Number(s.observedAtMs) || 0;
    if (s.plan && readAtMs >= meta.planReadAtMs) {
      meta.plan = String(s.plan);
      meta.planReadAtMs = readAtMs;
    }
    const apKey = `${accountId}::${poolId}`;
    let list = snapsByAccountPool.get(apKey);
    if (!list) {
      list = [];
      snapsByAccountPool.set(apKey, list);
    }
    list.push(s);
  }

  const presentGroups = new Set([...discoveredAccounts.values()].map((m) => m.providerGroup));
  for (const base of PLAN_ACCOUNTS) {
    if (!presentGroups.has(base.providerGroup)) {
      ensureAccountMeta(base.id, base.harness, base.defaultPool);
    }
  }

  const accounts = [];
  for (const meta of discoveredAccounts.values()) {
    const poolIds = [...meta.pools].sort((a, b) => {
      if (a === meta.defaultPool) return -1;
      if (b === meta.defaultPool) return 1;
      return a.localeCompare(b);
    });

    const pools = {};
    let accountEvents = 0;
    let accountSnapshots = 0;
    let lastEventMs = 0;
    let totalTokens = 0;

    for (const poolId of poolIds) {
      const apKey = `${meta.id}::${poolId}`;
      const poolEvents = eventsByAccountPool.get(apKey) ?? [];
      const poolSnaps = snapsByAccountPool.get(apKey) ?? [];
      accountEvents += poolEvents.length;
      accountSnapshots += poolSnaps.length;
      if (poolEvents.length > 0) {
        const last = poolEvents[poolEvents.length - 1].tsMs;
        if (last > lastEventMs) lastEventMs = last;
        for (const ev of poolEvents) totalTokens += ev._tokens;
      }

      const windows7dAll = buildWindowsForSpan(poolEvents, poolSnaps, "7d", nowMs);
      if (meta.providerGroup === "codex") markWeeklyOnly(windows7dAll, poolSnaps);
      const weeklyOnly = windows7dAll.filter((w7) => w7.weeklyOnly);
      const fiveHourEvents = weeklyOnly.length > 0
        ? poolEvents.filter((ev) => !weeklyOnly.some((w7) => ev.tsMs >= w7.startMs && ev.tsMs < w7.endMs))
        : poolEvents;
      const windows5hAll = buildWindowsForSpan(fiveHourEvents, poolSnaps, "5h", nowMs);

      for (const w7 of windows7dAll) {
        w7.qualified = Boolean(w7.telemetry === "measured" && (w7.exhausted || (w7.peakPercent !== null && w7.peakPercent >= MIN_7D_ANALYSIS_PCT)));
      }
      const qualified7d = windows7dAll.filter((w7) => w7.qualified);

      const cal7d = calibrateWeeks(windows7dAll, nowMs);
      // 5h windows calibrate on their own: an account can fill 5h windows long before
      // any 7d cycle gets far enough.
      const cal5hStrict = calibrateSpanBudget(windows5hAll, nowMs, { minPercent: 50 });
      const cal5h = cal5hStrict.calibrated
        ? cal5hStrict
        : calibrateSpanBudget(windows5hAll, nowMs, { minPercent: 5 });

      applyCycleEstimates(windows5hAll, cal5h);

      const qualifiedEvents = qualified7d.length > 0
        ? poolEvents.filter((ev) => qualified7d.some((w7) => ev.tsMs >= w7.startMs && ev.tsMs <= w7.endMs))
        : [];
      const poolModelData = buildPoolModelEfforts(qualifiedEvents, cal5h, cal7d);
      const accountModelData = buildPoolModelEfforts(poolEvents, cal5h, cal7d);
      const ownBaseline = baselineStatsFrom(poolEvents, meta.providerGroup);
      const baseline = ownBaseline
        ? { ...ownBaseline, source: "account" }
        : (groupBaselines.get(meta.providerGroup) ?? null);

      // Every cycle is shown; only qualified ones calibrate the full-cycle budget.
      const visible7d = windows7dAll.slice(0, max7dWindows);
      for (const w7 of visible7d) {
        enrich7dWindow(w7, windows5hAll, cal5h, poolModelData, baseline, accountModelData);
      }

      const cycleStats = poolCycleStats(poolEvents, windows7dAll);
      const current5h = windows5hAll.find((w) => w.isCurrent) ?? windows5hAll[0] ?? null;
      const summaryViews = buildSummaryViews(windows7dAll, windows5hAll, cal5h, cal7d, poolModelData, baseline, accountModelData);
      const peakFullCycle = pickPeakFullCycle(windows7dAll, windows5hAll, cal5h, poolModelData, baseline, accountModelData);
      const modelMatrix = buildModelEffortMatrix(accountModelData, meta.providerGroup, cal7d, cal5h, baseline);

      pools[poolId] = {
        poolId,
        eventCount: poolEvents.length,
        snapshotCount: poolSnaps.length,
        qualified7dCount: qualified7d.length,
        hasQualified7d: qualified7d.length > 0,
        total7dCount: windows7dAll.length,
        cycleStats,
        latest5h: current5h,
        peakFullCycle,
        summaryViews,
        modelMatrix,
        baseline: baseline ? { model: baseline.model, effort: baseline.effort, source: baseline.source, requests: baseline.requests } : null,
        calibration: {
          "5h": cal5h,
          "7d": cal7d,
          ratio7dTo5h: (cal5h.calibrated && cal7d.calibrated && cal5h.fullUnits > 0)
            ? cal7d.fullUnits / cal5h.fullUnits
            : null,
        },
        windows7d: visible7d,
      };
    }

    accounts.push({
      id: meta.id,
      providerGroup: meta.providerGroup,
      harness: meta.harness,
      name: meta.name,
      accountLabel: meta.accountLabel || "",
      email: meta.email || "",
      plan: meta.plan || "",
      defaultPool: meta.defaultPool,
      poolIds: poolIds.filter((pid) => pid === meta.defaultPool || pools[pid].eventCount > 0),
      eventCount: accountEvents,
      snapshotCount: accountSnapshots,
      lastEventMs,
      totalTokens,
      pools,
    });
  }

  accounts.sort((a, b) => {
    const ra = PROVIDER_GROUP_RANK[a.providerGroup] ?? 99;
    const rb = PROVIDER_GROUP_RANK[b.providerGroup] ?? 99;
    if (ra !== rb) return ra - rb;
    return (b.lastEventMs - a.lastEventMs) || (b.totalTokens - a.totalTokens) || a.id.localeCompare(b.id);
  });

  return {
    generatedAtMs: nowMs,
    accounts,
  };
}
