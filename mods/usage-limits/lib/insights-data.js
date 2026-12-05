// Pure analytics & formatting for the embedded Insights model-usage panel.
// Shared between the Node data helper and the QuickJS UI.

export const INSIGHTS_PERIODS = ["day", "week", "month", "all"];
export const INSIGHTS_METRICS = ["tokens", "requests", "cost"];

export const VENDOR_CHART_PALETTES = [
  { id: "anthropic", re: /claude|opus|sonnet|haiku|fable/i, colors: ["#df7a57", "#e89b72", "#c45d3b", "#f0b896"] },
  { id: "openai", re: /gpt|codex|chatgpt|^o[1-9]/i, colors: ["#2db489", "#55cba3", "#1d8f6b", "#82dcbe"] },
  { id: "google", re: /gemini|gemma/i, colors: ["#4f8ef7", "#79abfa", "#3472dc", "#a2c5fc"] },
  { id: "deepseek", re: /deepseek/i, colors: ["#707df6", "#959ff9", "#5360da", "#b6bdfc"] },
  { id: "zhipu", re: /glm|zhipu|chatglm/i, colors: ["#32b5c4", "#5dcad6", "#2392a0", "#8adce6"] },
  { id: "qwen", re: /qwen|qwq/i, colors: ["#9a70e8", "#b594f0", "#7c52cc", "#ceb6f6"] },
  { id: "moonshot", re: /kimi|moonshot/i, colors: ["#df6b94", "#ea8eb0", "#c24e78", "#f3b0c9"] },
  { id: "minimax", re: /minimax|abab/i, colors: ["#e0a43b", "#ebbc66", "#c48823", "#f3d191"] },
  { id: "xai", re: /grok/i, colors: ["#94a3b8", "#b0bdce", "#74849b", "#cbd5e1"] },
  { id: "meta", re: /llama/i, colors: ["#3b9be8", "#6bb5f0", "#267ec4", "#96ccf6"] },
  { id: "mistral", re: /mistral|mixtral|codestral|pixtral/i, colors: ["#e88b3a", "#f0a764", "#cc7022", "#f6c18f"] },
];
export const FALLBACK_CHART_COLORS = ["#63a4d8", "#75b78a", "#c99b52", "#b47ec9", "#d47676", "#5eb5b0"];
export const OTHER_CHART_COLOR = "#64748b";

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function modelColorMap(models) {
  const map = new Map();
  const counts = new Map();
  let fallbackIndex = 0;
  for (const name of models ?? []) {
    if (name === "Other") {
      map.set(name, OTHER_CHART_COLOR);
      continue;
    }
    const vendor = VENDOR_CHART_PALETTES.find((v) => v.re.test(name));
    if (vendor) {
      const slot = counts.get(vendor.id) ?? 0;
      counts.set(vendor.id, slot + 1);
      map.set(name, vendor.colors[slot % vendor.colors.length]);
    } else {
      map.set(name, FALLBACK_CHART_COLORS[fallbackIndex % FALLBACK_CHART_COLORS.length]);
      fallbackIndex += 1;
    }
  }
  return map;
}

const posInt = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const posNum = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

// input_token_semantics 1 (Codex): input already includes cached tokens.
export function freshInput(input, cacheRead, semantics) {
  return Number(semantics) === 1 ? Math.max(0, input - cacheRead) : input;
}

export function clampDayStartHour(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(23, n));
}

export function formatHour(hour) {
  return `${String(clampDayStartHour(hour)).padStart(2, "0")}:00`;
}

export function localDay(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function logicalDay(ms, dayStartHour = 0) {
  return localDay(ms - clampDayStartHour(dayStartHour) * 3600 * 1000);
}

export function localHour(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.getHours();
}

export function isDay(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function parseDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function addDays(day, count) {
  const date = parseDay(day);
  date.setUTCDate(date.getUTCDate() + count);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function startOfWeek(day) {
  const date = parseDay(day);
  return addDays(day, -date.getUTCDay());
}

export function shortDayLabel(day, { weekday = false } = {}) {
  if (!isDay(day)) return "";
  const date = parseDay(day);
  const base = `${SHORT_MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
  return weekday ? `${SHORT_WEEKDAYS[date.getUTCDay()]}, ${base}` : base;
}

export function formatInt(value) {
  const n = Math.round(Number(value) || 0);
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatCompact(value) {
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(abs >= 1e10 ? 1 : 2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(abs >= 1e7 ? 1 : 2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(abs >= 1e4 ? 1 : 1)}K`;
  return formatInt(n);
}

export function formatCost(value) {
  const n = Number(value) || 0;
  if (n <= 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  const fixed = n.toFixed(2);
  const [whole, dec] = fixed.split(".");
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${dec}`;
}

export function formatCostCompact(value) {
  const n = Number(value) || 0;
  if (n <= 0) return "$0";
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}K`;
  if (n >= 100) return `$${Math.round(n)}`;
  if (n >= 1) return `$${n.toFixed(1)}`;
  return `$${n.toFixed(2)}`;
}

export function formatHitRate(input, cacheRead) {
  const denom = (Number(input) || 0) + (Number(cacheRead) || 0);
  if (denom <= 0) return "0%";
  const pct = ((Number(cacheRead) || 0) / denom) * 100;
  return pct >= 99.5 ? "100%" : `${pct.toFixed(pct >= 10 ? 1 : 1)}%`;
}

function emptyTotals() {
  return { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, messages: 0, sessions: 0, cost: 0 };
}

function metricValue(entry, metric) {
  if (metric === "requests") return entry.messages;
  if (metric === "cost") return entry.cost;
  return entry.total;
}

function normalizeCall(c, dayStartHour = 0) {
  const ms = posInt(c.created_at) * 1000;
  const day = logicalDay(ms, dayStartHour);
  if (!day) return null;
  const hour = localHour(ms);
  const input = freshInput(posInt(c.input_tokens), posInt(c.cache_read_tokens), c.input_token_semantics);
  const output = posInt(c.output_tokens);
  const cacheRead = posInt(c.cache_read_tokens);
  const cacheWrite = posInt(c.cache_creation_tokens);
  const total = input + output + cacheRead + cacheWrite;
  const cost = posNum(c.total_cost_usd);
  const model = String(c.pricing_model || c.model || "unknown").trim() || "unknown";
  const session = `${c.app_type || "app"}:${c.session_id || "ccswitch-proxy"}`;
  if (total <= 0 && cost <= 0) return null;
  return { day, hour, model, session, input, output, cacheRead, cacheWrite, total, messages: 1, cost };
}

function normalizeRollup(r) {
  const day = isDay(r.date) ? r.date : null;
  if (!day) return null;
  const input = freshInput(posInt(r.input_tokens), posInt(r.cache_read_tokens), r.input_token_semantics);
  const output = posInt(r.output_tokens);
  const cacheRead = posInt(r.cache_read_tokens);
  const cacheWrite = posInt(r.cache_creation_tokens);
  const total = input + output + cacheRead + cacheWrite;
  const messages = posInt(r.request_count);
  const cost = posNum(r.total_cost_usd);
  const model = String(r.pricing_model || r.model || "unknown").trim() || "unknown";
  const session = `${r.app_type || "app"}:ccswitch-daily-${day}`;
  if (total <= 0 && messages <= 0 && cost <= 0) return null;
  return { day, hour: null, model, session, input, output, cacheRead, cacheWrite, total, messages, cost };
}

function normalizeStoreRow(r) {
  const day = isDay(r?.day) ? r.day : null;
  if (!day) return null;
  const tk = r.tokens ?? {};
  const input = posInt(tk.input);
  const output = posInt(tk.output);
  const cacheRead = posInt(tk.cacheRead);
  const cacheWrite = posInt(tk.cacheWrite);
  const total = posInt(tk.total) || input + output + cacheRead + cacheWrite;
  const messages = posInt(r.messages);
  const cost = posNum(r.cost);
  const model = String(r.model || "unknown").trim() || "unknown";
  const session = String(r.session || `row:${day}`);
  if (total <= 0 && messages <= 0 && cost <= 0) return null;
  return { day, hour: null, model, session, input, output, cacheRead, cacheWrite, total, messages, cost };
}

function buildSeries(entries, slots, keyOf, metric, period, granularity, limit = 7) {
  const modelTotals = new Map();
  const buckets = new Map();
  for (const e of entries) {
    const val = metricValue(e, metric);
    if (val <= 0) continue;
    modelTotals.set(e.model, (modelTotals.get(e.model) ?? 0) + val);
    const k = keyOf(e);
    if (k == null) continue;
    let bucket = buckets.get(k);
    if (!bucket) {
      bucket = new Map();
      buckets.set(k, bucket);
    }
    bucket.set(e.model, (bucket.get(e.model) ?? 0) + val);
  }

  const top = [...modelTotals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name]) => name);
  const keep = new Set(top);

  let maxTotal = 0;
  let windowTotal = 0;
  let hasOther = false;
  const outBuckets = [];

  for (const slot of slots) {
    const bucket = buckets.get(slot.key);
    const segments = [];
    let total = 0;
    for (const name of top) {
      const value = bucket?.get(name) ?? 0;
      if (value > 0) segments.push({ name, value });
      total += value;
    }
    let other = 0;
    if (bucket) {
      for (const [name, value] of bucket) {
        if (!keep.has(name)) other += value;
      }
    }
    if (other > 0) {
      hasOther = true;
      segments.push({ name: "Other", value: other });
      total += other;
    }
    if (total > maxTotal) maxTotal = total;
    windowTotal += total;
    outBuckets.push({
      key: slot.key,
      label: slot.label,
      tooltipTitle: slot.tooltipTitle,
      total,
      segments,
    });
  }

  return {
    metric,
    period,
    granularity,
    buckets: outBuckets,
    models: hasOther ? [...top, "Other"] : top,
    maxTotal,
    windowTotal,
  };
}

function summarizePeriod(entries, period, today, dayStartHour = 0) {
  const startHour = clampDayStartHour(dayStartHour);
  const start = period === "day"
    ? today
    : period === "week"
      ? addDays(today, -6)
      : period === "month"
        ? addDays(today, -29)
        : null;
  const label = period === "day"
    ? "Today"
    : period === "week"
      ? "Last 7 days"
      : period === "month"
        ? "Last 30 days"
        : "All time";
  const scoped = start
    ? entries.filter((e) => e.day >= start && e.day <= today)
    : entries.filter((e) => e.day <= today);

  const totals = emptyTotals();
  const sessions = new Set();
  for (const e of scoped) {
    totals.total += e.total;
    totals.input += e.input;
    totals.output += e.output;
    totals.cacheRead += e.cacheRead;
    totals.cacheWrite += e.cacheWrite;
    totals.messages += e.messages;
    totals.cost += e.cost;
    if (e.session) sessions.add(e.session);
  }
  totals.sessions = sessions.size;

  let granularity = "day";
  let slots = [];
  let keyOf = (e) => e.day;
  let seriesEntries = scoped;

  if (period === "day") {
    const hasHourly = scoped.some((e) => e.hour != null);
    if (hasHourly) {
      granularity = "hour";
      keyOf = (e) => (e.hour != null ? String(e.hour).padStart(2, "0") : String(startHour).padStart(2, "0"));
      for (let i = 0; i < 24; i += 1) {
        const h = (startHour + i) % 24;
        const hh = String(h).padStart(2, "0");
        slots.push({
          key: hh,
          label: `${h}h`,
          tooltipTitle: `Today ${hh}:00–${hh}:59`,
        });
      }
    } else {
      slots.push({
        key: today,
        label: shortDayLabel(today),
        tooltipTitle: shortDayLabel(today, { weekday: true }),
      });
    }
  } else if (period === "all") {
    granularity = "week";
    const weekCount = 26;
    const endWeekStart = startOfWeek(today);
    const firstWeekStart = addDays(endWeekStart, -(weekCount - 1) * 7);
    seriesEntries = scoped.filter((e) => e.day >= firstWeekStart && e.day <= today);
    keyOf = (e) => startOfWeek(e.day);
    for (let i = 0; i < weekCount; i += 1) {
      const ws = addDays(firstWeekStart, i * 7);
      slots.push({
        key: ws,
        label: shortDayLabel(ws),
        tooltipTitle: `Week of ${shortDayLabel(ws)}`,
      });
    }
  } else {
    const count = period === "week" ? 7 : 30;
    for (let i = 0; i < count; i += 1) {
      const day = addDays(start, i);
      slots.push({
        key: day,
        label: shortDayLabel(day),
        tooltipTitle: shortDayLabel(day, { weekday: true }),
      });
    }
  }

  const series = {};
  for (const metric of INSIGHTS_METRICS) {
    series[metric] = buildSeries(seriesEntries, slots, keyOf, metric, period, granularity);
  }

  return {
    range: { period, start, end: today, label },
    totals,
    series,
  };
}

export function buildInsightsSummary({ calls = [], rollups = [], fallbackRows = [], source = "ccswitch", dayStartHour = 0, today, nowMs = Date.now() } = {}) {
  const startHour = clampDayStartHour(dayStartHour);
  const effectiveToday = isDay(today) ? today : logicalDay(nowMs, startHour);
  const entries = source === "ccswitch"
    ? [...calls.map((c) => normalizeCall(c, startHour)), ...rollups.map(normalizeRollup)].filter(Boolean)
    : fallbackRows.map(normalizeStoreRow).filter(Boolean);

  const periods = {};
  for (const period of INSIGHTS_PERIODS) {
    periods[period] = summarizePeriod(entries, period, effectiveToday, startHour);
  }

  return {
    generatedAt: nowMs,
    source,
    dayStartHour: startHour,
    today: effectiveToday,
    periods,
  };
}
