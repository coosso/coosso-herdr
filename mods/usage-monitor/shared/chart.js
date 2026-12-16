// Shared visual helpers for both the full Insights tab and the popover panel:
// vendor-anchored model colors, Sunday-aligned X-axis labels, and hour formatting.
import { dayLabel, parseDay } from "../stats/analytics.js";

// Vendor-anchored categorical palettes balanced in OKLCH (L ≈ 0.65–0.77, C ≤ 0.165)
// for high contrast on dark canvases without neon bloom, aligned with 2025–2026 brand identities:
// each vendor's `base` is its confirmed mainstream model color; sibling models step tightly
// darker or lighter along the exact same OKLCH hue according to model strength.
export const VENDOR_CHART_PALETTES = [
  { id: "anthropic", re: /claude|opus|sonnet|haiku|fable/i, base: "#df7a57", strongerLighter: false },
  { id: "openai", re: /gpt|codex|chatgpt|^o[1-9]/i, base: "#aab0d2", strongerLighter: true },
  { id: "google", re: /gemini|gemma/i, base: "#848cf3", strongerLighter: false },
  { id: "deepseek", re: /deepseek/i, base: "#5297ec", strongerLighter: true },
  { id: "zhipu", re: /glm|zhipu|chatglm/i, base: "#30b8c5", strongerLighter: false },
  { id: "qwen", re: /qwen|qwq/i, base: "#9d7ae8", strongerLighter: false },
  { id: "moonshot", re: /kimi|moonshot/i, base: "#e06c99", strongerLighter: false },
  { id: "minimax", re: /minimax|abab/i, base: "#de646d", strongerLighter: false },
  { id: "xai", re: /grok/i, base: "#a8a196", strongerLighter: true },
  { id: "meta", re: /llama/i, base: "#45a5e8", strongerLighter: false },
  { id: "mistral", re: /mistral|mixtral|codestral|pixtral/i, base: "#e5a63c", strongerLighter: false },
];
export const FALLBACK_CHART_COLORS = ["#63a4d8", "#75b78a", "#c99b52", "#b47ec9", "#d47676", "#5eb5b0"];
export const OTHER_CHART_COLOR = "#505b6d";

const OKLCH_STEP_L = 0.036;

function hexToRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  const clamp = (x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c) {
  const v = Math.max(0, Math.min(1, c));
  return (v <= 0.0031308 ? 12.92 * v : 1.055 * (v ** (1 / 2.4)) - 0.055) * 255;
}

function hexToOklch(hex) {
  const [r, g, b] = hexToRgb(hex).map(srgbToLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return { L, C: Math.hypot(A, B), H: Math.atan2(B, A) };
}

function oklchToHex({ L, C, H }) {
  const A = C * Math.cos(H);
  const B = C * Math.sin(H);
  const l_ = L + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = L - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = L - 0.0894841775 * A - 1.2914855480 * B;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const b = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return rgbToHex(linearToSrgb(r), linearToSrgb(g), linearToSrgb(b));
}

/** Shifts a vendor base color along the exact same OKLCH hue in subtle, observable steps. */
export function shadeVendorColor(baseHex, step, { strongerLighter = false } = {}) {
  if (!step) return baseHex;
  const { L, C, H } = hexToOklch(baseHex);
  const dL = (strongerLighter ? step : -step) * OKLCH_STEP_L;
  const nextL = Math.max(0.50, Math.min(0.92, L + dL));
  const nextC = C * Math.max(0.75, 1 - Math.abs(step) * 0.03);
  return oklchToHex({ L: nextL, C: Math.max(0, nextC), H });
}

function parseModelVersion(name) {
  const s = String(name ?? "").toLowerCase();
  const matches = [...s.matchAll(/(?:^|[-_/.vmg])(\d{1,2})(?:[.-](\d{1,2}))?(?=$|[-_/:a-z])/g)];
  for (const m of matches) {
    const major = Number(m[1]);
    if (major > 20) continue; // ignore parameter sizes (e.g. 70b) or dates (0731)
    const minor = m[2] !== undefined ? Number(m[2]) : 0;
    if (minor > 20) continue;
    return major + minor / 100;
  }
  return 0;
}

/**
 * Estimates relative model strength within a vendor so mainstream models anchor at tier 0
 * (the confirmed vendor color), stronger models step upward (+), and lighter/faster models step downward (-).
 */
export function modelStrengthProfile(vendorId, name) {
  const s = String(name ?? "").toLowerCase();
  let tier = 0;

  if (vendorId === "anthropic") {
    if (/\bfable\b/.test(s)) tier = 1;
    else if (/\bopus\b/.test(s)) tier = 0;
    else if (/\bsonnet\b/.test(s)) tier = -1;
    else if (/\bhaiku\b/.test(s)) tier = -2;
  } else if (vendorId === "openai") {
    if (/\b(?:astra|pro|max)\b/.test(s)) tier = 1;
    else if (/\bsol\b/.test(s)) tier = 0;
    else if (/\bterra\b|codex-mini/.test(s)) tier = -1;
    else if (/\b(?:luna|mini|nano|flash|lite|review)\b/.test(s)) tier = -2;
  } else if (vendorId === "google") {
    if (/\bultra\b|pro-max/.test(s)) tier = 1;
    else if (/\b(?:neon|pro)\b/.test(s)) tier = 0;
    else if (/flash-lite|\b(?:lite|nano)\b/.test(s)) tier = -2;
    else if (/\b(?:hydrogen|flash)\b/.test(s)) tier = -1;
  } else if (vendorId === "deepseek") {
    // DeepSeek ships two models now: pro on the base color, flash one step off.
    if (/\bflash\b/.test(s)) tier = -1;
  } else {
    if (/\b(?:ultra|max|pro|large|heavy|reasoner|405b)\b/.test(s)) tier = 1;
    else if (/\b(?:mini|nano|lite|tiny|8b)\b/.test(s)) tier = -2;
    else if (/\b(?:flash|turbo|air|fast|small)\b/.test(s)) tier = -1;
  }

  let effort = 0;
  if (/\bxhigh\b|\bthinking\b/.test(s)) effort = 0.35;
  else if (/\bhigh\b/.test(s)) effort = 0.2;
  else if (/\bmedium\b/.test(s)) effort = -0.1;
  else if (/\blow\b|:free\b|-free\b/.test(s)) effort = -0.3;

  const idealSlot = Math.max(-2, Math.min(2, tier + (effort >= 0.2 ? 1 : effort <= -0.2 ? -1 : 0)));
  return { tier, version: parseModelVersion(s), effort, idealSlot };
}

function compareStrengthDesc(a, b) {
  return (b.profile.tier - a.profile.tier)
    || (b.profile.version - a.profile.version)
    || (b.profile.effort - a.profile.effort)
    || a.name.localeCompare(b.name);
}

/**
 * Signature color, label, and shipped icon metadata for each coding agent.
 * Agents share their vendor's model color: Antigravity, Gemini CLI and Gemini
 * models take Gemini's blue-violet (the middle of its blue-to-purple mark);
 * DSH and DeepSeek models a clear blue `#5297ec` (pro; flash a step darker),
 * at the same lightness and chroma as Claude and Gemini but 23° bluer than
 * Gemini, so the set reads as one family and the two never blur.
 */
export const AGENT_META = {
  claude: { label: "Claude Code", color: "#df7a57", icon: "icons/claude.svg", mono: false },
  codex: { label: "Codex", color: "#aab0d2", icon: "icons/codex.svg", mono: false },
  antigravity: { label: "Antigravity", color: "#848cf3", icon: "icons/antigravity.svg", mono: false },
  pi: { label: "Pi", color: "#c07be3", icon: "icons/pi.svg", mono: true },
  dsh: { label: "DSH", color: "#5297ec", icon: "icons/dsh-tui.svg", mono: true },
  opencode: { label: "OpenCode", color: "#30b8c5", icon: "icons/opencode.svg", mono: true },
  copilot: { label: "Copilot", color: "#8a72ec", icon: "icons/copilot.svg", mono: true },
  cursor: { label: "Cursor", color: "#e59b3c", icon: "icons/cursor.svg", mono: true },
  gemini: { label: "Gemini CLI", color: "#848cf3", icon: "icons/gemini.svg", mono: true },
  workbuddy: { label: "WorkBuddy", color: "#42a0e8", icon: "icons/agent.svg", mono: true },
};

/** Balanced categorical palette for projects across dark and light themes. */
export const PROJECT_CHART_COLORS = [
  "#4f8ef7",
  "#2db489",
  "#df7a57",
  "#9a70e8",
  "#e0a43b",
  "#32b5c4",
  "#df6b94",
  "#707df6",
];

/** Semantic colors for token composition segments. */
export const TOKEN_PART_COLORS = {
  input: "#4f8ef7",
  output: "#df7a57",
  cacheWrite: "#e0a43b",
  cacheRead: "#2db489",
};

export function agentDisplayName(id, lang = "en") {
  const key = String(id ?? "").toLowerCase().trim();
  if (!key || key === "unknown") return lang === "zh" ? "未知 Agent" : "Unknown";
  if (key === "other") return lang === "zh" ? "其他" : "Other";
  if (AGENT_META[key]) return AGENT_META[key].label;
  return key[0].toUpperCase() + key.slice(1);
}

export function agentIconSpec(id) {
  const key = String(id ?? "").toLowerCase().trim();
  const meta = AGENT_META[key];
  if (meta) return { path: meta.icon, mono: meta.mono, color: meta.color };
  return { path: "icons/agent.svg", mono: true, color: OTHER_CHART_COLOR };
}

export function agentColor(id, fallbackIndex = 0) {
  const key = String(id ?? "").toLowerCase().trim();
  if (key === "other") return OTHER_CHART_COLOR;
  if (AGENT_META[key]) return AGENT_META[key].color;
  return FALLBACK_CHART_COLORS[fallbackIndex % FALLBACK_CHART_COLORS.length];
}

export function agentColorMap(ids) {
  const map = new Map();
  let fallbackIndex = 0;
  for (const id of ids ?? []) {
    const key = String(id ?? "");
    const lower = key.toLowerCase().trim();
    if (key === "Other" || lower === "other") {
      map.set(key, OTHER_CHART_COLOR);
      continue;
    }
    if (AGENT_META[lower]) {
      map.set(key, AGENT_META[lower].color);
    } else {
      map.set(key, FALLBACK_CHART_COLORS[fallbackIndex % FALLBACK_CHART_COLORS.length]);
      fallbackIndex += 1;
    }
  }
  return map;
}

export function projectColorMap(keys) {
  const map = new Map();
  let index = 0;
  for (const key of keys ?? []) {
    if (key === "Other" || key === "__other__") {
      map.set(key, OTHER_CHART_COLOR);
      continue;
    }
    map.set(key, PROJECT_CHART_COLORS[index % PROJECT_CHART_COLORS.length]);
    index += 1;
  }
  return map;
}

export function modelColorMap(models) {
  const map = new Map();
  const byVendor = new Map();
  let fallbackIndex = 0;

  for (const name of models ?? []) {
    if (map.has(name)) continue;
    if (name === "Other") {
      map.set(name, OTHER_CHART_COLOR);
      continue;
    }
    const vendor = VENDOR_CHART_PALETTES.find((v) => v.re.test(name));
    if (!vendor) {
      map.set(name, FALLBACK_CHART_COLORS[fallbackIndex % FALLBACK_CHART_COLORS.length]);
      fallbackIndex += 1;
      continue;
    }
    let group = byVendor.get(vendor.id);
    if (!group) {
      group = { vendor, items: [] };
      byVendor.set(vendor.id, group);
    }
    if (!group.items.some((item) => item.name === name)) {
      group.items.push({ name, profile: modelStrengthProfile(vendor.id, name) });
    }
  }

  for (const { vendor, items } of byVendor.values()) {
    items.sort(compareStrengthDesc);
    // Anchor on the strongest mainstream model (idealSlot === 0), or the strongest
    // present model otherwise, then step contiguously with no gaps so same-vendor
    // models read as one cohesive color with a subtle observable edge when adjacent.
    const foundZero = items.findIndex((item) => item.profile.idealSlot === 0);
    const anchorIdx = foundZero >= 0 ? foundZero : 0;
    for (let i = 0; i < items.length; i += 1) {
      map.set(items[i].name, shadeVendorColor(vendor.base, anchorIdx - i, {
        strongerLighter: vendor.strongerLighter,
      }));
    }
  }
  return map;
}

/**
 * Calendar-aligned X-axis labels shared by the full Insights tab and the popover:
 * - Today (hour): every 4 hours
 * - Week (<= 12 days): every day
 * - Month (30 days): every Sunday
 * - All (weekly buckets): first Sunday of each month (skipping index 0 if index 1 starts a new month)
 */
export function chartXLabel(buckets, index, granularity, lang = "en") {
  const bucket = buckets[index];
  if (!bucket) return "";
  const label = bucket.label || dayLabel(bucket.start, { year: false });
  if (granularity === "hour") {
    if (index % 4 !== 0) return "";
    if (lang === "zh" && label.endsWith("h")) return `${label.slice(0, -1)}时`;
    return label;
  }
  const display = lang === "zh" ? dayLabel(bucket.start, { year: false, lang: "zh" }) : label;
  if (granularity === "day") {
    if (buckets.length <= 12) return display;
    return parseDay(bucket.start).getUTCDay() === 0 ? display : "";
  }
  const month = bucket.start.slice(0, 7);
  if (index === 0) {
    const nextMonth = buckets.length > 1 ? buckets[1].start.slice(0, 7) : null;
    return nextMonth && nextMonth !== month ? "" : display;
  }
  return month !== buckets[index - 1].start.slice(0, 7) ? display : "";
}

/** Localized hover title for one stacked-chart bar bucket. */
export function chartBucketTitle(bucket, granularity, lang = "en") {
  if (!bucket) return "";
  if (lang === "zh") {
    if (granularity === "hour") {
      const m = /^(\d+)h$/.exec(bucket.label ?? "");
      if (m) {
        const hh = m[1].padStart(2, "0");
        return `今天 ${hh}:00–${hh}:59`;
      }
      if (typeof bucket.tooltipTitle === "string" && bucket.tooltipTitle.startsWith("Today ")) {
        return `今天 ${bucket.tooltipTitle.slice(6)}`;
      }
      return dayLabel(bucket.start, { weekday: true, lang: "zh" });
    }
    if (granularity === "day") return dayLabel(bucket.start, { weekday: true, lang: "zh" });
    return `${dayLabel(bucket.start, { lang: "zh" })} 当周`;
  }
  return bucket.tooltipTitle
    || (granularity === "week" ? `Week of ${dayLabel(bucket.start)}` : dayLabel(bucket.start, { weekday: true }));
}

/**
 * Orders a stacked chart's model legend top-down by token volume in the same
 * window, keeping "Other" last regardless of the active metric.
 */
export function orderModelsByTokens(models, tokenSeries = null) {
  const list = Array.isArray(models) ? models.filter((name) => typeof name === "string" && name.length > 0) : [];
  if (list.length <= 1) return [...list];
  const sparks = tokenSeries?.sparks && typeof tokenSeries.sparks === "object" ? tokenSeries.sparks : null;
  const tokenTotals = new Map();
  if (sparks) {
    for (const [name, vals] of Object.entries(sparks)) {
      if (!Array.isArray(vals)) continue;
      let sum = 0;
      for (const v of vals) sum += Number(v) > 0 ? Number(v) : 0;
      tokenTotals.set(name, sum);
    }
  } else if (Array.isArray(tokenSeries?.weeks)) {
    for (const bucket of tokenSeries.weeks) {
      for (const seg of bucket?.segments ?? []) {
        if (!seg?.name || seg.name === "Other") continue;
        const amount = Number(seg.tokens ?? seg.value ?? 0);
        if (amount > 0) tokenTotals.set(seg.name, (tokenTotals.get(seg.name) ?? 0) + amount);
      }
    }
  }
  const named = [];
  let hasOther = false;
  list.forEach((name, idx) => {
    if (name === "Other") hasOther = true;
    else named.push({ name, idx, tokens: tokenTotals.get(name) ?? 0 });
  });
  if (tokenTotals.size > 0) {
    named.sort((a, b) => (b.tokens - a.tokens) || (a.idx - b.idx));
  }
  const ordered = named.map((entry) => entry.name);
  if (hasOther) ordered.push("Other");
  return ordered;
}

function seriesMetricTotals(series) {
  const totals = new Map();
  if (!series || typeof series !== "object") return { totals, windowTotal: 0 };
  const sparks = series.sparks && typeof series.sparks === "object" ? series.sparks : null;
  if (sparks) {
    for (const [name, vals] of Object.entries(sparks)) {
      if (!Array.isArray(vals)) continue;
      let sum = 0;
      for (const v of vals) sum += Number(v) > 0 ? Number(v) : 0;
      totals.set(name, sum);
    }
  } else if (Array.isArray(series.weeks)) {
    for (const bucket of series.weeks) {
      for (const seg of bucket?.segments ?? []) {
        if (!seg?.name || seg.name === "Other") continue;
        const amount = Number(seg.value ?? seg.tokens ?? 0);
        if (amount > 0) totals.set(seg.name, (totals.get(seg.name) ?? 0) + amount);
      }
    }
  }
  const windowTotal = Number(series.windowTotal) > 0 ? Number(series.windowTotal) : 0;
  return { totals, windowTotal };
}

/**
 * Builds popup chart legend rows ordered top-down by token volume ("Other"
 * last), attaching each model's window tokens, requests, and cost.
 */
export function modelLegendRows(models, seriesByMetric = null) {
  const tokenSeries = seriesByMetric?.tokens ?? null;
  const ordered = orderModelsByTokens(models, tokenSeries);
  if (ordered.length === 0) return [];
  const tok = seriesMetricTotals(tokenSeries);
  const req = seriesMetricTotals(seriesByMetric?.requests ?? null);
  const cost = seriesMetricTotals(seriesByMetric?.cost ?? null);

  let namedTok = 0;
  let namedReq = 0;
  let namedCost = 0;
  const rows = [];
  for (const name of ordered) {
    if (name === "Other") continue;
    const tokens = tok.totals.get(name) ?? 0;
    const requests = req.totals.get(name) ?? 0;
    const usd = cost.totals.get(name) ?? 0;
    namedTok += tokens;
    namedReq += requests;
    namedCost += usd;
    rows.push({ name, tokens, requests, cost: usd });
  }
  if (ordered.includes("Other")) {
    rows.push({
      name: "Other",
      tokens: Math.max(0, tok.windowTotal - namedTok),
      requests: Math.max(0, req.windowTotal - namedReq),
      cost: Math.max(0, cost.windowTotal - namedCost),
    });
  }
  return rows;
}

/**
 * Collapses a stacked model series to at most `maxNamed` highest models (by
 * the series' own metric) plus a single "Other" entry absorbing all remaining
 * models, folding both bar segments and legend rows together.
 */
export function capTopModelSeries(series, maxNamed = 4) {
  if (!series || typeof series !== "object") return { series, rows: [] };
  const limit = Math.max(0, Math.floor(maxNamed));
  const rawModels = Array.isArray(series.models)
    ? series.models.filter((name) => typeof name === "string" && name.length > 0)
    : [];
  const { totals, windowTotal } = seriesMetricTotals(series);

  const namedList = [];
  const seen = new Set();
  for (const name of rawModels) {
    if (name === "Other" || seen.has(name)) continue;
    seen.add(name);
    namedList.push({ name, idx: namedList.length, value: totals.get(name) ?? 0 });
  }
  namedList.sort((a, b) => (b.value - a.value) || (a.idx - b.idx));

  const kept = namedList.slice(0, limit);
  const dropped = namedList.slice(limit);
  const keepSet = new Set(kept.map((item) => item.name));

  let keptSum = 0;
  for (const item of kept) keptSum += item.value;

  const rawBuckets = Array.isArray(series.weeks) ? series.weeks : [];
  let hasOtherSegment = false;
  const weeks = rawBuckets.map((bucket) => {
    const segs = Array.isArray(bucket?.segments) ? bucket.segments : [];
    const nextSegs = [];
    let otherValue = 0;
    let otherTokens = 0;
    for (const seg of segs) {
      if (!seg?.name) continue;
      const val = Number(seg.value ?? seg.tokens ?? 0);
      const tok = Number(seg.tokens ?? 0);
      if (keepSet.has(seg.name)) {
        nextSegs.push(seg);
      } else if (val > 0 || tok > 0) {
        otherValue += val;
        otherTokens += tok;
      }
    }
    if (otherValue > 0 || otherTokens > 0) {
      hasOtherSegment = true;
      nextSegs.push({ name: "Other", value: otherValue, tokens: otherTokens });
    }
    return { ...bucket, segments: nextSegs };
  });

  const droppedSum = dropped.reduce((sum, item) => sum + item.value, 0);
  const otherRemainder = Math.max(0, windowTotal - keptSum);
  const hasOther = hasOtherSegment
    || dropped.length > 0
    || rawModels.includes("Other")
    || otherRemainder > 1e-9;

  const models = kept.map((item) => item.name);
  const rows = kept.map((item) => ({ name: item.name, value: item.value }));
  if (hasOther) {
    models.push("Other");
    rows.push({ name: "Other", value: windowTotal > 0 ? otherRemainder : droppedSum });
  }

  return {
    series: { ...series, models, weeks },
    rows,
  };
}

/**
 * Returns true when any stacked bar visibly enters the top-left inset legend
 * box, so the UI can paint a subtle surface scrim behind the legend text.
 */
export function chartLegendOccluded({
  buckets,
  maxTotal,
  plotW,
  plotH,
  legendW,
  legendH,
  barGap = 2,
  topPx = 2,
  leftPx = 2,
} = {}) {
  const safePlotW = Number(plotW) > 0 ? Number(plotW) : 0;
  const safePlotH = Number(plotH) > 0 ? Number(plotH) : 0;
  const safeLegW = Number(legendW) > 0 ? Number(legendW) : 0;
  const safeLegH = Number(legendH) > 0 ? Number(legendH) : 0;
  const list = Array.isArray(buckets) ? buckets : [];
  const n = list.length;

  if (n === 0 || !(maxTotal > 0) || safePlotW <= 0 || safePlotH <= 0 || safeLegW <= 0 || safeLegH <= 0) {
    return false;
  }

  const barW = Math.max(0, (safePlotW - (n - 1) * barGap) / n);
  const legRight = leftPx + safeLegW;
  const legBottom = topPx + safeLegH;
  let overlapArea = 0;

  for (let i = 0; i < n; i += 1) {
    const total = Number(list[i]?.total) || 0;
    if (!(total > 0)) continue;
    const barLeft = i * (barW + barGap);
    const barRight = barLeft + barW;
    const ox = Math.max(0, Math.min(barRight, legRight) - Math.max(barLeft, leftPx));
    if (ox <= 0) continue;
    const frac = Math.max(0.015, Math.min(1, total / maxTotal));
    const barTop = safePlotH - frac * safePlotH;
    const oy = Math.min(safePlotH, legBottom) - Math.max(topPx, barTop);
    if (oy > 0) overlapArea += ox * oy;
  }

  return overlapArea > 20;
}


