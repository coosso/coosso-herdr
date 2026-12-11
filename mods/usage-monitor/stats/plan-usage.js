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
export const MIN_7D_ANALYSIS_PCT = 80;
const SHRINKAGE_PRIOR_PCT = 20;
const RECENCY_HALF_LIFE_DAYS = 45;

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

export function classifyEventPool(ev) {
  const harness = String(ev?.harness || "").toLowerCase();
  const provider = String(ev?.provider || "").toLowerCase();
  const model = String(ev?.model || "").toLowerCase();
  const rawAcc = String(ev?.accountId || "").trim();

  if (harness === "claude") {
    const isPlanModel = provider === "anthropic" || /claude|opus|sonnet|haiku|fable|mythos/.test(model);
    if (!isPlanModel) return null;
    const accountId = rawAcc && (rawAcc === "claude" || rawAcc.startsWith("claude:") || rawAcc.startsWith("claude-"))
      ? rawAcc
      : "claude";
    return { accountId, harness: "claude", poolId: "default" };
  }

  if (harness === "codex") {
    const isPlanModel = provider === "openai" || /gpt|codex|^o[1-9](?:[-.]|$)/.test(model);
    if (!isPlanModel) return null;
    const accountId = rawAcc && (rawAcc === "codex" || rawAcc.startsWith("codex:") || rawAcc.startsWith("codex-"))
      ? rawAcc
      : "codex";
    return { accountId, harness: "codex", poolId: "codex" };
  }

  if (harness === "antigravity" || harness === "agy") {
    const isGemini = provider === "google" || /^gemini|^gemma/.test(model);
    if (!isGemini) return null;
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

function coalesceSnapshots(snapshots, durationMs) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return [];
  const jitterMs = durationMs >= SEVEN_DAY_MS ? 30 * 60 * 1000 : 5 * 60 * 1000;
  const sorted = [...snapshots]
    .filter((s) => Number.isFinite(Number(s?.resetsAtMs)) && Number(s.resetsAtMs) > 0)
    .sort((a, b) => Number(a.resetsAtMs) - Number(b.resetsAtMs));

  const merged = [];
  for (const s of sorted) {
    const resetsAtMs = Math.floor(Number(s.resetsAtMs));
    const observedAtMs = Math.floor(Number(s.observedAtMs) || resetsAtMs);
    const peakPct = Math.max(0, Math.min(100, Number(s.usedPercent) || 0));
    const latestPct = Math.max(0, Math.min(100, Number(s.latestPercent ?? s.usedPercent) || 0));
    const exhausted = Boolean(s.exhausted) || peakPct >= 99.5;
    const plan = String(s.plan || "");
    const source = String(s.source || "live");
    const isManual = source === "manual";

    const prev = merged.at(-1);
    if (prev && Math.abs(resetsAtMs - prev.resetsAtMs) <= jitterMs) {
      if (observedAtMs >= prev.observedAtMs) {
        prev.resetsAtMs = resetsAtMs;
        prev.observedAtMs = observedAtMs;
        prev.latestPercent = latestPct;
      }
      if (peakPct > prev.peakPercent || (peakPct === prev.peakPercent && observedAtMs > prev.peakObservedAtMs)) {
        prev.peakPercent = peakPct;
        prev.peakObservedAtMs = observedAtMs;
      }
      prev.exhausted = prev.exhausted || exhausted || prev.peakPercent >= 99.5;
      prev.hasManual = prev.hasManual || isManual;
      if (plan && !prev.plan) prev.plan = plan;
      if (source === "live" || prev.source === "manual") prev.source = source === "live" ? "live" : prev.source;
      prev.snapshotCount += 1;
    } else {
      merged.push({
        resetsAtMs,
        startMs: resetsAtMs - durationMs,
        endMs: resetsAtMs,
        observedAtMs,
        peakObservedAtMs: observedAtMs,
        peakPercent: peakPct,
        latestPercent: latestPct,
        exhausted,
        hasManual: isManual,
        plan,
        source,
        snapshotCount: 1,
        telemetry: "measured",
      });
    }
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
    } else if (cal.calibrated && actUnits > 0) {
      const estPct = Math.min(100, (actUnits / cal.fullUnits) * 100);
      w.estimatedPercent = estPct;
      const isLikelyFull = estPct >= 98;
      const targetUnits = isLikelyFull ? actUnits : Math.max(actUnits, cal.fullUnits);
      const tokPerUnit = actTok / actUnits;
      const ncPerUnit = actNC / actUnits;
      w.estimatedFull = {
        tokens: isLikelyFull ? actTok : Math.max(actTok, Math.round(targetUnits * tokPerUnit)),
        nonCacheTokens: isLikelyFull ? actNC : Math.max(actNC, Math.round(targetUnits * ncPerUnit)),
        cost: isLikelyFull ? w.actual.cost : Math.max(w.actual.cost, targetUnits),
        units: targetUnits,
        exact: isLikelyFull,
      };
    } else {
      w.estimatedFull = null;
    }
  }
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
      valueRatio: poolTokensPerUnit > 0 ? tpu / poolTokensPerUnit : 1,
      valueRatioNonCache: poolNonCachePerUnit > 0 ? npu / poolNonCachePerUnit : 1,
    });
  }
  return { map, poolTokensPerUnit, poolNonCachePerUnit };
}

function enrich7dWindow(w7, windows5hAll, cal5h, cal7d, poolModelData) {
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
  const budget7dUnits = w7.estimatedFull?.units ?? (cal7d.calibrated ? cal7d.fullUnits : null);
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

  for (const list of eventsByAccountPool.values()) {
    list.sort((a, b) => a.tsMs - b.tsMs);
  }

  const allSnapshots = [...(snapshots ?? []), ...liveLimitSnapshotsFrom(liveLimits)];
  const snapsByAccountPool = new Map();
  for (const s of allSnapshots) {
    const accountId = String(s?.accountId || "").trim();
    const poolId = String(s?.poolId || "default").trim() || "default";
    if (!accountId || poolId.startsWith("weekly_scoped:")) continue;
    if ((s.harness === "antigravity" || accountId.startsWith("agy")) && poolId === "3p") continue;
    const meta = ensureAccountMeta(accountId, String(s.harness || accountId), poolId);
    if (s.plan && !meta.plan) meta.plan = String(s.plan);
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

      const windows5hAll = buildWindowsForSpan(poolEvents, poolSnaps, "5h", nowMs);
      const windows7dAll = buildWindowsForSpan(poolEvents, poolSnaps, "7d", nowMs);

      for (const w7 of windows7dAll) {
        w7.qualified = Boolean(w7.telemetry === "measured" && (w7.exhausted || (w7.peakPercent !== null && w7.peakPercent >= MIN_7D_ANALYSIS_PCT)));
      }
      const qualified7d = windows7dAll.filter((w7) => w7.qualified);

      const cal7d = calibrateSpanBudget(windows7dAll, nowMs, { minPercent: MIN_7D_ANALYSIS_PCT });
      let cal5h = emptyCalibration();
      if (cal7d.calibrated) {
        const cal5hStrict = calibrateSpanBudget(windows5hAll, nowMs, { minPercent: 50 });
        cal5h = cal5hStrict.calibrated
          ? cal5hStrict
          : calibrateSpanBudget(windows5hAll, nowMs, { minPercent: 5 });
      }

      applyCycleEstimates(windows5hAll, cal5h);
      applyCycleEstimates(windows7dAll, cal7d, { requireMinPercent: MIN_7D_ANALYSIS_PCT });

      const qualifiedEvents = qualified7d.length > 0
        ? poolEvents.filter((ev) => qualified7d.some((w7) => ev.tsMs >= w7.startMs && ev.tsMs <= w7.endMs))
        : [];
      const poolModelData = buildPoolModelEfforts(qualifiedEvents, cal5h, cal7d);

      const visible7d = (qualified7d.length > 0 ? qualified7d : windows7dAll).slice(0, max7dWindows);
      for (const w7 of visible7d) {
        enrich7dWindow(w7, windows5hAll, cal5h, cal7d, poolModelData);
      }

      const current5h = windows5hAll.find((w) => w.isCurrent) ?? windows5hAll[0] ?? null;

      pools[poolId] = {
        poolId,
        eventCount: poolEvents.length,
        snapshotCount: poolSnaps.length,
        qualified7dCount: qualified7d.length,
        hasQualified7d: qualified7d.length > 0,
        total7dCount: windows7dAll.length,
        latest5h: current5h,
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
