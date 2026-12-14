// Pure analytics for Insights. No host imports: this file runs under Node too.
// Local calendar dates are used everywhere; no UTC day arithmetic.

export const PERIODS = ["day", "week", "month", "all"];
export const HEATMAP_MODES = ["daily", "weekly", "cumulative"];
export const MODEL_METRICS = ["tokens", "requests", "cost"];
export const PRESENTATION_VERSION = 1;
// Machine filter value for rows from this computer. Remote machine names never
// contain "/", so this cannot collide with one.
export const THIS_COMPUTER = "/this-computer";
const REMOTE_NAMED_ALL = "/machine/all";

export function machineFilterValue(name) {
  return name === "all" ? REMOTE_NAMED_ALL : name;
}
export const DEFAULT_SOURCES = [
  {
    id: "pi",
    label: "Pi",
    adapter: "pi",
    enabled: true,
    roots: ["~/.pi/agent/sessions"],
  },
  {
    id: "codex",
    label: "Codex",
    adapter: "codex",
    enabled: true,
    roots: ["~/.codex/sessions", "~/.codex/archived_sessions"],
  },
  {
    id: "opencode",
    label: "OpenCode",
    adapter: "opencode",
    enabled: true,
    roots: ["~/.local/share/opencode"],
  },
  {
    id: "claude",
    label: "Claude Code",
    adapter: "claude",
    enabled: true,
    roots: ["~/.claude/projects"],
  },
  {
    id: "antigravity",
    label: "Antigravity",
    adapter: "antigravity",
    enabled: true,
    roots: [
      "~/.gemini/antigravity-cli/conversations",
      "~/.gemini/antigravity-cli/brain",
      "~/.gemini/antigravity/conversations",
      "~/.gemini/antigravity/brain",
    ],
  },
];
export const PALETTES = ["blue", "green", "purple"];
export const DEFAULT_REFRESH_SECONDS = 60;
export const MIN_REFRESH_SECONDS = 30;
export const MAX_REFRESH_SECONDS = 3600;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function pad2(value) {
  return String(value).padStart(2, "0");
}

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0, 12).getDate();
}

/** A local calendar day key, `YYYY-MM-DD`. */
export function dayKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function isDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/** Parses a day key at local noon, so DST transitions never move the date. */
export function parseDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

// The statistics time zone. Node helpers run with TZ set to it (see
// ledger/time-zone.mjs), so plain local time is already right there. The
// mod's QuickJS runtime has no Intl and the exported page runs in the
// reader's zone; both get the zone's offset table instead:
// [[fromMs, offsetMinutes], ...], ascending.
let zoneTable = null;

const validZoneEntry = (entry) => Array.isArray(entry) && entry.length === 2
  && Number.isFinite(entry[0]) && Number.isInteger(entry[1]) && Math.abs(entry[1]) <= 18 * 60;

export function setZoneTable(table) {
  if (table === zoneTable) return;
  zoneTable = Array.isArray(table) && table.length > 0 && table.every(validZoneEntry) ? table : null;
}

/** Minutes east of UTC in the statistics time zone at `ms`. */
export function zoneOffsetMinutes(ms) {
  if (!zoneTable) return -new Date(ms).getTimezoneOffset();
  let lo = 0;
  let hi = zoneTable.length - 1;
  if (ms < zoneTable[0][0]) return zoneTable[0][1];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (zoneTable[mid][0] <= ms) lo = mid;
    else hi = mid - 1;
  }
  return zoneTable[lo][1];
}

/** The wall clock at `ms` in the statistics time zone. */
export function zonedParts(value) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  const d = new Date(ms + zoneOffsetMinutes(ms) * 60 * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hours: d.getUTCHours(),
    minutes: d.getUTCMinutes(),
    weekday: d.getUTCDay(),
  };
}

/** The statistics-zone day key of an instant. */
export function dayKeyAt(value) {
  const p = zonedParts(value);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** `HH:MM` of an instant in the statistics time zone. */
export function clockAt(value) {
  const p = zonedParts(value);
  return `${pad2(p.hours)}:${pad2(p.minutes)}`;
}

/** The instant the statistics-zone day holding `ms` began. */
export function startOfZonedDayMs(ms) {
  const p = zonedParts(ms);
  const wallMidnight = Date.UTC(p.year, p.month - 1, p.day);
  let start = wallMidnight - zoneOffsetMinutes(wallMidnight) * 60 * 1000;
  // Across a DST change the offset at midnight differs from the guess.
  start = wallMidnight - zoneOffsetMinutes(start) * 60 * 1000;
  return start;
}

export function todayKey(now = new Date()) {
  return dayKeyAt(now.getTime());
}

export function addDays(day, count) {
  const date = parseDay(day);
  if (!date) return null;
  date.setDate(date.getDate() + Number(count || 0));
  return dayKey(date);
}

export function addMonthsClamped(day, count) {
  const date = parseDay(day);
  if (!date) return null;
  const wantedDay = date.getDate();
  const moved = new Date(date.getFullYear(), date.getMonth() + Number(count || 0), 1, 12);
  moved.setDate(Math.min(wantedDay, daysInMonth(moved.getFullYear(), moved.getMonth())));
  return dayKey(moved);
}

export function addYearsClamped(day, count) {
  const date = parseDay(day);
  if (!date) return null;
  const wantedMonth = date.getMonth();
  const wantedDay = date.getDate();
  const moved = new Date(date.getFullYear() + Number(count || 0), wantedMonth, 1, 12);
  moved.setDate(Math.min(wantedDay, daysInMonth(moved.getFullYear(), wantedMonth)));
  return dayKey(moved);
}

export function startOfWeek(day, weekStartsOn = 0) {
  const date = parseDay(day);
  if (!date) return null;
  const start = weekStartsOn === 1 ? 1 : 0;
  const offset = (date.getDay() - start + 7) % 7;
  return addDays(day, -offset);
}

export function weekdayLabels(weekStartsOn = 0, lang = "en") {
  const names = lang === "zh"
    ? (weekStartsOn === 1
      ? ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
      : WEEKDAYS_ZH)
    : (weekStartsOn === 1
      ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
      : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  return names.map((name, index) => (index % 2 === 0 ? name : ""));
}

export function monthLabel(day, lang = "en") {
  const date = parseDay(day);
  if (!date) return "";
  return lang === "zh" ? `${date.getMonth() + 1}月` : MONTHS[date.getMonth()];
}

export function dayLabel(day, options = {}) {
  const date = parseDay(day);
  if (!date) return String(day ?? "");
  if (options.lang === "zh") {
    const base = options.year === false
      ? `${date.getMonth() + 1}月${date.getDate()}日`
      : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
    return options.weekday ? `${base} ${WEEKDAYS_ZH[date.getDay()]}` : base;
  }
  const weekday = options.weekday ? `${options.longWeekday ? WEEKDAYS_LONG[date.getDay()] : WEEKDAYS[date.getDay()]}, ` : "";
  const year = options.year === false ? "" : `, ${date.getFullYear()}`;
  return `${weekday}${MONTHS[date.getMonth()]} ${date.getDate()}${year}`;
}

export function formatTimestamp(iso, options = {}) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = isDay(options.today) ? options.today : todayKey();
  const key = dayKeyAt(date);
  const time = clockAt(date);
  const p = zonedParts(date);
  if (options.lang === "zh") {
    if (key === today) return `今天 ${time}`;
    if (key === addDays(today, -1)) return `昨天 ${time}`;
    return `${p.month}月${p.day}日 ${time}`;
  }
  if (key === today) return `Today ${time}`;
  if (key === addDays(today, -1)) return `Yesterday ${time}`;
  return `${MONTHS[p.month - 1]} ${p.day}, ${time}`;
}

export function formatInt(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  const rounded = Math.round(number);
  const sign = rounded < 0 ? "-" : "";
  const digits = String(Math.abs(rounded));
  let output = "";
  for (let index = 0; index < digits.length; index += 1) {
    if (index > 0 && (digits.length - index) % 3 === 0) output += ",";
    output += digits[index];
  }
  return sign + output;
}

/**
 * Compact number formatting for dashboard values; exact values stay in tooltips.
 * English uses K/M/B/T; Chinese uses 万 (10^4), 亿 (10^8), and 万亿 (10^12).
 */
export function formatCompact(value, lang = "en") {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  const sign = number < 0 ? "-" : "";
  const absolute = Math.abs(number);
  const units = lang === "zh"
    ? [[1e12, "万亿", 1e12 - 5e7], [1e8, "亿", 1e8 - 5e3], [1e4, "万", 1e4 - 0.5]]
    : [[1e12, "T", 1e12 * 0.9995], [1e9, "B", 1e9 * 0.9995], [1e6, "M", 1e6 * 0.9995], [1e3, "K", 1e3 * 0.9995]];
  for (const [divisor, suffix, threshold] of units) {
    if (absolute >= threshold) {
      const scaled = absolute / divisor;
      const decimals = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
      let text = scaled.toFixed(decimals);
      const dot = text.indexOf(".");
      if (dot >= 0) {
        let end = text.length;
        while (end > dot + 1 && text.charCodeAt(end - 1) === 48) end -= 1;
        if (end === dot + 1) end = dot;
        text = text.slice(0, end);
      }
      return `${sign}${text}${suffix}`;
    }
  }
  return sign + formatInt(absolute);
}

export function formatCost(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "$0.00";
  if (number < 0.01) {
    const text = number.toFixed(4).replace(/0+$/, "");
    return `$${text.endsWith(".") ? `${text}00` : text}`;
  }
  const fixed = number.toFixed(2);
  const [whole, frac] = fixed.split(".");
  return `$${formatInt(Number(whole))}.${frac}`;
}

export function formatCostCompact(value, lang = "en") {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "$0";
  if (lang === "zh") {
    if (number >= 9999.5) return `$${formatCompact(number, "zh")}`;
  } else if (number >= 999.5) {
    return `$${formatCompact(number, "en")}`;
  }
  if (number >= 100) return `$${Math.round(number)}`;
  if (number >= 10) return `$${number.toFixed(1).replace(/\.0$/, "")}`;
  if (number >= 0.01) return `$${number.toFixed(2).replace(/\.?0+$/, "")}`;
  const text = number.toFixed(4).replace(/\.?0+$/, "");
  return text === "0" ? "$0" : `$${text}`;
}

export function formatPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  const rounded = round1(number);
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}%`;
}

export function formatDuration(ms, lang = "en") {
  const value = finite(ms);
  // A reported 0 means the harness did not expose a task duration.
  if (value <= 0) return "—";
  if (lang === "zh") {
    if (value < 1000) return "<1秒";
    const seconds = Math.round(value / 1000);
    if (seconds < 60) return `${seconds}秒`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}分`;
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    if (hours < 24) return remainder ? `${hours}时${remainder}分` : `${hours}时`;
    const days = Math.floor(hours / 24);
    const remainingHours = hours % 24;
    return remainingHours ? `${days}天${remainingHours}时` : `${days}天`;
  }
  if (value < 1000) return "<1s";
  const seconds = Math.round(value / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours < 24) return remainder ? `${hours}H ${remainder}m` : `${hours}H`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours ? `${days}D ${remainingHours}H` : `${days}D`;
}

export function formatBytes(value) {
  const number = finite(value);
  if (number <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let scaled = number;
  let unit = 0;
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  const decimals = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  return `${scaled.toFixed(decimals).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1")} ${units[unit]}`;
}

export function formatLatencyMs(ms) {
  const value = finite(ms);
  if (value <= 0) return "—";
  if (value < 1000) return `${Math.round(value)}ms`;
  if (value < 10_000) return `${(value / 1000).toFixed(1)}s`;
  if (value < 60_000) return `${Math.round(value / 1000)}s`;
  const mins = Math.floor(value / 60_000);
  const secs = Math.round((value % 60_000) / 1000);
  return secs > 0 ? `${mins}m${secs}s` : `${mins}m`;
}

export function formatTps(tps, { estimated = false, short = false } = {}) {
  const value = finite(tps);
  if (value <= 0) return "—";
  const num = value >= 100 ? String(Math.round(value)) : String(round1(value));
  const prefix = estimated ? "~" : "";
  return `${prefix}${num} ${short ? "t/s" : "tok/s"}`;
}

function createTimingAcc() {
  return {
    ttftSum: 0,
    ttftCount: 0,
    ttftBins: new Map(),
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

function addTiming(acc, timing) {
  if (!timing || typeof timing !== "object") return;
  acc.ttftSum += finite(timing.ttftSum);
  acc.ttftCount += finite(timing.ttftCount);
  acc.latencySum += finite(timing.latencySum);
  acc.latencyCount += finite(timing.latencyCount);
  acc.speedOut += finite(timing.speedOut);
  acc.speedGenMs += finite(timing.speedGenMs);
  acc.speedCount += finite(timing.speedCount);
  acc.estSpeedOut += finite(timing.estSpeedOut);
  acc.estSpeedMs += finite(timing.estSpeedMs);
  acc.estSpeedCount += finite(timing.estSpeedCount);
  if (timing.ttftBins && typeof timing.ttftBins === "object") {
    for (const [binKey, count] of Object.entries(timing.ttftBins)) {
      const ms = Number(binKey);
      const n = finite(count);
      if (ms > 0 && n > 0) acc.ttftBins.set(ms, (acc.ttftBins.get(ms) ?? 0) + n);
    }
  }
}

function quantileFromBins(binsMap, total, q) {
  if (!(total > 0) || binsMap.size === 0) return null;
  const entries = [...binsMap.entries()].sort((a, b) => a[0] - b[0]);
  const target = Math.max(1, Math.ceil(total * q));
  let seen = 0;
  for (const [ms, count] of entries) {
    seen += count;
    if (seen >= target) return ms;
  }
  return entries[entries.length - 1][0];
}

export function finalizeTiming(acc) {
  if (!acc) return null;
  const hasTtft = acc.ttftCount > 0;
  const hasLat = acc.latencyCount > 0;
  const hasExactTps = acc.speedGenMs > 0 && acc.speedOut > 0;
  const hasEstTps = !hasExactTps && acc.estSpeedMs > 0 && acc.estSpeedOut > 0;
  if (!hasTtft && !hasLat && !hasExactTps && !hasEstTps) return null;
  const ttftAvgMs = hasTtft ? Math.round(acc.ttftSum / acc.ttftCount) : null;
  const ttftP50Ms = hasTtft ? (quantileFromBins(acc.ttftBins, acc.ttftCount, 0.5) ?? ttftAvgMs) : null;
  const ttftP95Ms = hasTtft ? (quantileFromBins(acc.ttftBins, acc.ttftCount, 0.95) ?? ttftAvgMs) : null;
  const tokensPerSec = hasExactTps
    ? round1(acc.speedOut / (acc.speedGenMs / 1000))
    : hasEstTps
      ? round1(acc.estSpeedOut / (acc.estSpeedMs / 1000))
      : null;
  return {
    ttftP50Ms,
    ttftP95Ms,
    ttftAvgMs,
    ttftSamples: acc.ttftCount,
    avgLatencyMs: hasLat ? Math.round(acc.latencySum / acc.latencyCount) : null,
    latencySamples: acc.latencyCount,
    tokensPerSec,
    tpsEstimated: hasEstTps,
    tpsSamples: hasExactTps ? acc.speedCount : (hasEstTps ? acc.estSpeedCount : 0),
    tpsOutTokens: hasExactTps ? acc.speedOut : (hasEstTps ? acc.estSpeedOut : 0),
    tpsDurationMs: hasExactTps ? acc.speedGenMs : (hasEstTps ? acc.estSpeedMs : 0),
  };
}

export function initials(name) {
  return String(name ?? "").trim()[0]?.toUpperCase() ?? "?";
}

export function projectName(path) {
  const text = String(path ?? "").replace(/[\\/]+$/, "");
  if (!text) return "Unknown project";
  const parts = text.split(/[\\/]/);
  return parts[parts.length - 1] || text;
}

export function clampRefreshSeconds(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_REFRESH_SECONDS;
  return clamp(Math.round(number), MIN_REFRESH_SECONDS, MAX_REFRESH_SECONDS);
}

export function normalizeConfig(config) {
  const source = config && typeof config === "object" && !Array.isArray(config) ? config : {};
  const profile = source.profile && typeof source.profile === "object" ? source.profile : {};
  return {
    ...source,
    profile: {
      name: typeof profile.name === "string" ? profile.name : "",
      handle: typeof profile.handle === "string" ? profile.handle : "",
      avatar: typeof profile.avatar === "string" ? profile.avatar : "",
    },
    palette: PALETTES.includes(source.palette) ? source.palette : "blue",
    includeCache: source.includeCache !== false,
    weekStartsOn: source.weekStartsOn === 1 ? 1 : 0,
    refreshSeconds: clampRefreshSeconds(source.refreshSeconds),
    sources: Array.isArray(source.sources)
      ? source.sources
      : DEFAULT_SOURCES.map((item) => ({ ...item, roots: [...item.roots] })),
  };
}

export function normalizeTokens(tokens) {
  const value = tokens && typeof tokens === "object" ? tokens : {};
  const hasParts = ["input", "output", "cacheRead", "cacheWrite"].some((key) => Object.prototype.hasOwnProperty.call(value, key));
  const input = finite(value.input);
  const output = finite(value.output);
  const cacheRead = finite(value.cacheRead);
  const cacheWrite = finite(value.cacheWrite);
  const reasoning = finite(value.reasoning);
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    total: hasParts ? input + output + cacheRead + cacheWrite : finite(value.total),
    hasParts,
  };
}

/** input + output (+ cache when included). Reasoning is already inside output. */
export function tokenTotal(tokens, includeCache = true) {
  const value = normalizeTokens(tokens);
  if (!value.hasParts) return value.total;
  return value.input + value.output + (includeCache ? value.cacheRead + value.cacheWrite : 0);
}

export function rowTokenTotal(rowOrTokens, includeCache = true) {
  if (rowOrTokens && typeof rowOrTokens === "object" && rowOrTokens.tokens) return tokenTotal(rowOrTokens.tokens, includeCache);
  return tokenTotal(rowOrTokens, includeCache);
}

export function rowMetricValue(row, metric = "tokens", includeCache = true) {
  if (metric === "requests") return finite(row?.messages);
  if (metric === "cost") return finite(row?.cost);
  return rowTokenTotal(row, includeCache);
}

export function sumTokens(rows, includeCache = true) {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let reasoning = 0;
  let total = 0;
  let messages = 0;
  let cost = 0;
  let activeMs = 0;
  let longestTaskMs = 0;
  const sessions = new Set();
  const days = new Set();
  const timingAcc = createTimingAcc();
  for (const row of rows ?? []) {
    const tokens = normalizeTokens(row?.tokens);
    input += tokens.input;
    output += tokens.output;
    cacheRead += tokens.cacheRead;
    cacheWrite += tokens.cacheWrite;
    reasoning += tokens.reasoning;
    total += tokens.hasParts
      ? tokens.input + tokens.output + (includeCache ? tokens.cacheRead + tokens.cacheWrite : 0)
      : tokens.total;
    messages += finite(row?.messages);
    cost += finite(row?.cost);
    activeMs += finite(row?.activeMs);
    longestTaskMs = Math.max(longestTaskMs, finite(row?.longestTaskMs));
    if (row?.timing) addTiming(timingAcc, row.timing);
    if (row?.session) sessions.add(row.session);
    if (isDay(row?.day)) days.add(row.day);
  }
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    total,
    messages,
    cost,
    activeMs,
    longestTaskMs,
    sessions: sessions.size,
    days: days.size,
    timing: finalizeTiming(timingAcc),
  };
}

function cleanFilter(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text || text === "*" || text.toLowerCase() === "all") return null;
  return text;
}

function compileFilters(filters = {}) {
  return {
    source: cleanFilter(filters.source ?? filters.harness),
    provider: cleanFilter(filters.provider),
    model: cleanFilter(filters.model),
    project: cleanFilter(filters.project),
  };
}

function matchesCompiled(row, filters) {
  if (!row) return false;
  if (filters.source && row.harness !== filters.source) return false;
  if (filters.provider && row.provider !== filters.provider) return false;
  if (filters.model && row.model !== filters.model) return false;
  if (filters.project && row.project !== filters.project) return false;
  return true;
}

export function filterRowsByMachine(rows, machine) {
  const selected = cleanFilter(machine);
  if (!selected) return rows;
  if (selected === THIS_COMPUTER) return rows.filter((row) => row?.machine === null || row?.machine === undefined);
  const name = selected === REMOTE_NAMED_ALL ? "all" : selected;
  return rows.filter((row) => row?.machine === name);
}

export function filterRows(rows, filters = {}) {
  const compiled = compileFilters(filters);
  return (rows ?? []).filter((row) => matchesCompiled(row, compiled));
}

function facetValue(row, field) {
  const raw = field === "source" ? row?.harness : row?.[field];
  return raw === null || raw === undefined || raw === "" ? "unknown" : String(raw);
}

function facetResult(map) {
  return [...map.values()]
    .map((item) => ({
      value: item.value,
      rows: item.rows,
      sessions: item.sessions.size,
      tokens: item.tokens,
      meta: formatCompact(item.tokens),
      tooltip: `${formatInt(item.tokens)} tokens · ${formatInt(item.sessions.size)} sessions`,
    }))
    .sort((a, b) => b.tokens - a.tokens || a.value.localeCompare(b.value));
}

/** Distinct values with token and session counts, ready for filter menus. */
export function facetStats(rows, field, includeCache = true) {
  const map = new Map();
  for (const row of rows ?? []) {
    const value = facetValue(row, field);
    let item = map.get(value);
    if (!item) {
      item = { value, rows: 0, sessions: new Set(), tokens: 0 };
      map.set(value, item);
    }
    item.rows += 1;
    if (row?.session) item.sessions.add(row.session);
    item.tokens += rowTokenTotal(row, includeCache);
  }
  return facetResult(map);
}

/**
 * All four filter facets in one pass over the snapshot. Each facet ignores its
 * own active filter so a selected value can always be changed or cleared.
 */
export function facetStatsAll(rows, filters = {}, includeCache = true) {
  const base = compileFilters(filters);
  const fields = ["source", "provider", "model", "project"];
  const compiled = {};
  const maps = {};
  for (const field of fields) {
    compiled[field] = { ...base, [field]: null };
    maps[field] = new Map();
  }
  for (const row of rows ?? []) {
    const tokens = rowTokenTotal(row, includeCache);
    for (const field of fields) {
      if (!matchesCompiled(row, compiled[field])) continue;
      const value = facetValue(row, field);
      let item = maps[field].get(value);
      if (!item) {
        item = { value, rows: 0, sessions: new Set(), tokens: 0 };
        maps[field].set(value, item);
      }
      item.rows += 1;
      if (row?.session) item.sessions.add(row.session);
      item.tokens += tokens;
    }
  }
  const result = {};
  for (const field of fields) result[field] = facetResult(maps[field]);
  return result;
}

export function availableYears(rows, today = todayKey()) {
  const years = new Set([Number(today.slice(0, 4))]);
  for (const row of rows ?? []) {
    if (isDay(row?.day)) years.add(Number(row.day.slice(0, 4)));
  }
  return [...years].sort((a, b) => b - a);
}

export function periodRange(period = "all", options = {}) {
  const today = isDay(options.today) ? options.today : todayKey();
  const weekStartsOn = options.weekStartsOn === 1 ? 1 : 0;
  const currentYear = Number(today.slice(0, 4));
  const selectedYear = Number.isInteger(options.year) ? options.year : currentYear;

  if (period === "day") {
    return {
      period: "day",
      start: today,
      end: today,
      previous: { start: addDays(today, -1), end: addDays(today, -1) },
      label: "Today",
    };
  }

  if (period === "week") {
    const start = addDays(today, -6);
    return {
      period: "week",
      start,
      end: today,
      previous: { start: addDays(today, -13), end: addDays(today, -7) },
      label: "Last 7 days",
    };
  }

  if (period === "month") {
    const start = addDays(today, -29);
    return {
      period: "month",
      start,
      end: today,
      previous: { start: addDays(today, -59), end: addDays(today, -30) },
      label: "Last 30 days",
    };
  }

  return { period: "all", start: null, end: today, previous: null, label: "All time" };
}

export function rangeContains(day, range) {
  if (!isDay(day) || !range) return false;
  if (range.start && day < range.start) return false;
  if (range.end && day > range.end) return false;
  return true;
}

export function filterRowsByRange(rows, range) {
  if (!range) return [...(rows ?? [])];
  return (rows ?? []).filter((row) => rangeContains(row?.day, range));
}

export function activityDays(rows, includeCache = true) {
  const days = new Set();
  for (const row of rows ?? []) {
    if (!isDay(row?.day)) continue;
    const tokens = rowTokenTotal(row, includeCache);
    if (tokens > 0 || finite(row?.messages) > 0 || finite(row?.longestTaskMs) > 0) days.add(row.day);
  }
  return [...days].sort();
}

export function streakStats(rows, options = {}) {
  const today = isDay(options.today) ? options.today : todayKey();
  const includeCache = options.includeCache !== false;
  const days = activityDays(rows, includeCache).filter((day) => day <= today);
  let longest = 0;
  let run = 0;
  let lastRun = 0;
  let previous = null;
  for (const day of days) {
    run = previous && addDays(previous, 1) === day ? run + 1 : 1;
    if (run > longest) longest = run;
    lastRun = run;
    previous = day;
  }
  let current = 0;
  if (days.length) {
    const last = days[days.length - 1];
    // Grace: a streak that ended yesterday is still the current streak today.
    if (last === today || last === addDays(today, -1)) current = lastRun;
  }
  return { current, longest, activeDays: days.length, lastActive: previous };
}

export function peakDay(rows, includeCache = true) {
  const totals = new Map();
  const sessions = new Map();
  for (const row of rows ?? []) {
    if (!isDay(row?.day)) continue;
    totals.set(row.day, (totals.get(row.day) ?? 0) + rowTokenTotal(row, includeCache));
    if (!row?.session) continue;
    let set = sessions.get(row.day);
    if (!set) {
      set = new Set();
      sessions.set(row.day, set);
    }
    set.add(row.session);
  }
  let best = { day: null, tokens: 0, sessions: 0 };
  for (const day of [...totals.keys()].sort()) {
    const tokens = totals.get(day) ?? 0;
    if (tokens > best.tokens) best = { day, tokens, sessions: sessions.get(day)?.size ?? 0 };
  }
  return best.tokens > 0 ? best : { day: null, tokens: 0, sessions: 0 };
}

/** Cache reads as a share of all input-side tokens, as a short percent. */
export function formatHitRate(input, cacheRead) {
  const total = finite(input) + finite(cacheRead);
  if (total <= 0) return "—";
  return `${round1((finite(cacheRead) / total) * 100)}%`;
}

/** Percent change with explicit New / zero-safe / no-previous states. */
export function compareChange(current, previous, hasPrevious = true) {
  const now = finite(current);
  const before = finite(previous);
  if (!hasPrevious) return { kind: "none", direction: "none", pct: null, label: "—" };
  if (before === 0) {
    if (now === 0) return { kind: "flat", direction: "flat", pct: 0, label: "0%" };
    return { kind: "new", direction: "up", pct: null, label: "New" };
  }
  const pct = round1(((now - before) / before) * 100);
  if (pct === 0) return { kind: "flat", direction: "flat", pct: 0, label: "0%" };
  return {
    kind: pct > 0 ? "up" : "down",
    direction: pct > 0 ? "up" : "down",
    pct,
    label: formatPercent(pct),
  };
}

function displayName(value, kind) {
  const text = value === null || value === undefined || value === "" ? "unknown" : String(value);
  if (text.toLowerCase() === "unknown") return kind === "provider" ? "Unknown provider" : "Unknown model";
  return text;
}

function topKey(map) {
  let best = null;
  for (const [key, value] of map.entries()) {
    if (!best || value > best[1] || (value === best[1] && key.localeCompare(best[0]) < 0)) best = [key, value];
  }
  return best ? best[0] : "Unknown";
}

/** The agent (row harness) with the most tokens among rows, or null. */
export function topAgentId(rows, includeCache = true) {
  const totals = new Map();
  for (const row of rows ?? []) {
    if (!row?.harness) continue;
    totals.set(row.harness, (totals.get(row.harness) ?? 0) + rowTokenTotal(row, includeCache));
  }
  let best = null;
  let bestValue = 0;
  for (const [id, value] of totals) {
    if (value > bestValue) {
      best = id;
      bestValue = value;
    }
  }
  return best;
}

export function leaderboard(rows, previousRows, options = {}) {
  const groupBy = options.groupBy === "provider" ? "provider" : "model";
  const metric = MODEL_METRICS.includes(options.metric) ? options.metric : "tokens";
  const includeCache = options.includeCache !== false;
  const hasPrevious = Array.isArray(previousRows);
  const groups = new Map();
  const allSessions = new Set();
  const totalTimingAcc = createTimingAcc();

  for (const row of rows ?? []) {
    const name = displayName(row?.[groupBy], groupBy);
    let group = groups.get(name);
    if (!group) {
      group = { name, tokens: 0, cost: 0, rows: 0, messages: 0, longestTaskMs: 0, input: 0, cacheRead: 0, timingAcc: createTimingAcc(), sessions: new Set(), providers: new Map(), models: new Map(), agents: new Map() };
      groups.set(name, group);
    }
    const tokens = rowTokenTotal(row, includeCache);
    const value = rowMetricValue(row, metric, includeCache);
    group.tokens += tokens;
    group.cost += finite(row?.cost);
    group.rows += 1;
    group.messages += finite(row?.messages);
    group.longestTaskMs = Math.max(group.longestTaskMs, finite(row?.longestTaskMs));
    group.input += finite(row?.tokens?.input);
    group.cacheRead += finite(row?.tokens?.cacheRead);
    if (row?.timing) {
      addTiming(group.timingAcc, row.timing);
      addTiming(totalTimingAcc, row.timing);
    }
    if (row?.harness) group.agents.set(row.harness, (group.agents.get(row.harness) ?? 0) + value);
    if (row?.session) {
      group.sessions.add(row.session);
      allSessions.add(row.session);
    }
    if (groupBy === "model") {
      const provider = displayName(row?.provider, "provider");
      group.providers.set(provider, (group.providers.get(provider) ?? 0) + value);
    } else {
      const model = displayName(row?.model, "model");
      group.models.set(model, (group.models.get(model) ?? 0) + value);
    }
  }

  const previousTotals = new Map();
  if (hasPrevious) {
    for (const row of previousRows) {
      const name = displayName(row?.[groupBy], groupBy);
      previousTotals.set(name, (previousTotals.get(name) ?? 0) + rowMetricValue(row, metric, includeCache));
    }
  }

  let totalTokens = 0;
  let totalRequests = 0;
  let totalCost = 0;
  for (const group of groups.values()) {
    totalTokens += group.tokens;
    totalRequests += group.messages;
    totalCost += group.cost;
  }
  const totalValue = metric === "requests" ? totalRequests : metric === "cost" ? totalCost : totalTokens;

  const entries = [...groups.values()].map((group) => {
    const value = metric === "requests" ? group.messages : metric === "cost" ? group.cost : group.tokens;
    const previous = hasPrevious ? (previousTotals.get(group.name) ?? 0) : null;
    const sublabel = groupBy === "model"
      ? (group.providers.size > 1 ? `${topKey(group.providers)} +${group.providers.size - 1}` : topKey(group.providers))
      : `${group.models.size} model${group.models.size === 1 ? "" : "s"}`;
    return {
      name: group.name,
      sublabel,
      provider: groupBy === "model" ? topKey(group.providers) : group.name,
      tokens: group.tokens,
      requests: group.messages,
      cost: group.cost,
      value,
      rows: group.rows,
      messages: group.messages,
      longestTaskMs: group.longestTaskMs,
      // Share of prompt tokens served from cache; null when nothing was read.
      cacheHitRate: group.input + group.cacheRead > 0 ? group.cacheRead / (group.input + group.cacheRead) : null,
      timing: finalizeTiming(group.timingAcc),
      agents: [...group.agents.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id),
      sessions: group.sessions.size,
      share: totalValue > 0 ? value / totalValue : 0,
      sharePct: totalValue > 0 ? (value / totalValue) * 100 : 0,
      previous,
      change: compareChange(value, previous ?? 0, hasPrevious),
    };
  });

  entries.sort((a, b) => b.value - a.value || b.tokens - a.tokens || a.name.localeCompare(b.name));
  entries.forEach((entry, index) => { entry.rank = index + 1; });

  const limit = options.limit === undefined ? 10 : Math.max(0, Math.floor(Number(options.limit) || 0));
  return {
    groupBy,
    metric,
    entries: limit > 0 ? entries.slice(0, limit) : entries,
    allEntries: entries,
    totalGroups: entries.length,
    totalTokens,
    totalRequests,
    totalCost,
    totalValue,
    totalSessions: allSessions.size,
    timing: finalizeTiming(totalTimingAcc),
    hasPrevious,
    limit,
  };
}

/**
 * Stacked model usage over the selected period: daily for week/month,
 * monthly for year, and trailing 26 weeks for all-time. Buckets each slot's
 * selected metric (tokens, requests, or cost) per model, keeps the top models,
 * and folds the rest into "Other". Pure presentation data: no row identity.
 */
export function buildModelSeries(rows, options = {}) {
  const weekStartsOn = options.weekStartsOn === 1 ? 1 : 0;
  const includeCache = options.includeCache !== false;
  const metric = MODEL_METRICS.includes(options.metric) ? options.metric : "tokens";
  const period = PERIODS.includes(options.period) ? options.period : "all";
  const weekCount = Math.max(1, Math.floor(Number(options.weeks) || 26));
  const limit = Math.max(1, Math.floor(Number(options.limit) || 7));
  const endDay = isDay(options.endDay)
    ? options.endDay
    : isDay(options.today)
      ? options.today
      : todayKey();

  let granularity = "week";
  let startDay;
  let bucketKey;
  const slots = [];

  if (period === "day") {
    startDay = endDay;
    const dayRows = (rows ?? []).filter((row) => row?.day === endDay);
    const hasHourly = dayRows.some((row) => row?.hourly && typeof row.hourly === "object");
    if (hasHourly) {
      granularity = "hour";
      for (let i = 0; i < 24; i += 1) {
        const h = i;
        const hh = String(h).padStart(2, "0");
        slots.push({
          key: hh,
          start: endDay,
          label: `${h}h`,
          tooltipTitle: `Today ${hh}:00–${hh}:59`,
        });
      }
    } else {
      granularity = "day";
      slots.push({
        key: endDay,
        start: endDay,
        label: dayLabel(endDay, { year: false }),
        tooltipTitle: dayLabel(endDay, { weekday: true }),
      });
    }
  } else if (period === "week" || period === "month") {
    granularity = "day";
    const totalDays = period === "week" ? 7 : 30;
    startDay = isDay(options.startDay) ? options.startDay : addDays(endDay, -(totalDays - 1));
    bucketKey = (day) => day;
    for (let index = 0; index < totalDays; index += 1) {
      const day = addDays(startDay, index);
      slots.push({
        key: day,
        start: day,
        label: dayLabel(day, { year: false }),
        tooltipTitle: dayLabel(day, { weekday: true }),
      });
    }
  } else {
    const endWeekStart = startOfWeek(endDay, weekStartsOn);
    startDay = addDays(endWeekStart, -(weekCount - 1) * 7);
    bucketKey = (day) => startOfWeek(day, weekStartsOn);
    for (let index = 0; index < weekCount; index += 1) {
      const weekStart = addDays(startDay, index * 7);
      slots.push({
        key: weekStart,
        start: weekStart,
        label: dayLabel(weekStart, { year: false }),
        tooltipTitle: `Week of ${dayLabel(weekStart)}`,
      });
    }
  }

  const modelTotals = new Map();
  const buckets = new Map();
  const addToBucket = (key, name, value) => {
    if (value <= 0) return;
    modelTotals.set(name, (modelTotals.get(name) ?? 0) + value);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = new Map();
      buckets.set(key, bucket);
    }
    bucket.set(name, (bucket.get(name) ?? 0) + value);
  };

  for (const row of rows ?? []) {
    if (!isDay(row?.day) || row.day < startDay || row.day > endDay) continue;
    const name = displayName(row?.model, "model");
    if (granularity === "hour" && row?.hourly && typeof row.hourly === "object") {
      for (const [hh, slot] of Object.entries(row.hourly)) {
        const value = rowMetricValue(slot, metric, includeCache);
        addToBucket(hh, name, value);
      }
      continue;
    }
    const value = rowMetricValue(row, metric, includeCache);
    if (value <= 0) continue;
    const key = granularity === "hour" ? "00" : bucketKey ? bucketKey(row.day) : row.day;
    addToBucket(key, name, value);
  }

  const top = [...modelTotals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name]) => name);
  const keep = new Set(top);

  const weeks = [];
  let maxTotal = 0;
  let windowTotal = 0;
  let hasOther = false;
  for (const slot of slots) {
    const bucket = buckets.get(slot.key ?? slot.start);
    const segments = [];
    let total = 0;
    for (const name of top) {
      const value = bucket?.get(name) ?? 0;
      if (value > 0) segments.push({ name, value, tokens: metric === "tokens" ? value : 0 });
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
      segments.push({ name: "Other", value: other, tokens: metric === "tokens" ? other : 0 });
      total += other;
    }
    if (total > maxTotal) maxTotal = total;
    windowTotal += total;
    weeks.push({ start: slot.start, label: slot.label, tooltipTitle: slot.tooltipTitle, total, segments });
  }

  // Every model's value per slot, top or not, for per-model sparklines.
  const sparks = {};
  for (const name of modelTotals.keys()) {
    sparks[name] = slots.map((slot) => buckets.get(slot.key ?? slot.start)?.get(name) ?? 0);
  }

  return {
    sparks,
    metric,
    period,
    periodLabel: options.periodLabel ?? null,
    granularity,
    weeks,
    models: hasOther ? [...top, "Other"] : top,
    maxTotal,
    windowTotal,
    includeCache,
    range: { start: startDay, end: endDay },
  };
}

export function intensityLevel(value, maximum) {
  const amount = finite(value);
  const max = finite(maximum);
  if (amount <= 0 || max <= 0) return 0;
  const ratio = amount / max;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

/**
 * A 53-week by 7-day calendar. Weekly mode repeats that week's total on each
 * day; cumulative mode is the all-time running total through each day.
 */
export function buildHeatmap(rows, options = {}) {
  const weekStartsOn = options.weekStartsOn === 1 ? 1 : 0;
  const mode = HEATMAP_MODES.includes(options.mode) ? options.mode : "daily";
  const includeCache = options.includeCache !== false;
  const weekCount = Math.max(1, Math.floor(Number(options.weeks) || 53));
  const endDay = isDay(options.endDay)
    ? options.endDay
    : isDay(options.today)
      ? options.today
      : todayKey();
  const endWeekStart = startOfWeek(endDay, weekStartsOn);
  const startDay = addDays(endWeekStart, -(weekCount - 1) * 7);
  const lastDay = addDays(endWeekStart, 6);

  const daily = new Map();
  const daySessions = new Map();
  for (const row of rows ?? []) {
    if (!isDay(row?.day) || row.day > endDay) continue;
    daily.set(row.day, (daily.get(row.day) ?? 0) + rowTokenTotal(row, includeCache));
    if (row.session) {
      let sessions = daySessions.get(row.day);
      if (!sessions) {
        sessions = new Set();
        daySessions.set(row.day, sessions);
      }
      sessions.add(row.session);
    }
  }

  const activity = [...daily.keys()].sort().map((day) => ({
    day,
    tokens: daily.get(day) ?? 0,
    sessions: daySessions.get(day) ?? new Set(),
  }));

  let activityIndex = 0;
  let cumulativeTokens = 0;
  const cumulativeSessions = new Set();
  const cells = [];
  const weeks = [];

  for (let weekIndex = 0; weekIndex < weekCount; weekIndex += 1) {
    const weekStart = addDays(startDay, weekIndex * 7);
    let weekTotal = 0;
    const weekSessions = new Set();
    for (let offset = 0; offset < 7; offset += 1) {
      const day = addDays(weekStart, offset);
      if (day <= endDay) {
        weekTotal += daily.get(day) ?? 0;
        for (const session of daySessions.get(day) ?? []) weekSessions.add(session);
      }
    }
    const weekDays = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const day = addDays(weekStart, offset);
      while (activityIndex < activity.length && activity[activityIndex].day <= day) {
        const item = activity[activityIndex];
        activityIndex += 1;
        cumulativeTokens += item.tokens;
        for (const session of item.sessions) cumulativeSessions.add(session);
      }
      const dailyTokens = daily.get(day) ?? 0;
      const daySessionCount = daySessions.get(day)?.size ?? 0;
      const value = mode === "weekly" ? weekTotal : mode === "cumulative" ? cumulativeTokens : dailyTokens;
      const future = day > endDay;
      const cell = {
        date: day,
        weekStart,
        value,
        daily: dailyTokens,
        weekTotal,
        cumulative: cumulativeTokens,
        sessions: mode === "weekly" ? weekSessions.size : mode === "cumulative" ? cumulativeSessions.size : daySessionCount,
        dailySessions: daySessionCount,
        weekSessions: weekSessions.size,
        cumulativeSessions: cumulativeSessions.size,
        future,
        level: 0,
      };
      weekDays.push(cell);
      cells.push(cell);
    }
    weeks.push({ start: weekStart, days: weekDays });
  }

  let maxValue = 0;
  for (const cell of cells) {
    if (!cell.future && cell.value > maxValue) maxValue = cell.value;
  }
  for (const cell of cells) {
    cell.level = cell.future ? 0 : intensityLevel(cell.value, maxValue);
    cell.tooltip = cell.future ? "" : heatmapTooltip(cell, mode);
  }

  const months = [];
  let lastMonth = null;
  for (let weekIndex = 0; weekIndex < weeks.length; weekIndex += 1) {
    const month = weeks[weekIndex].start.slice(0, 7);
    if (month !== lastMonth) {
      months.push({ week: weekIndex, span: 1, label: monthLabel(weeks[weekIndex].start), month });
      lastMonth = month;
    } else {
      months[months.length - 1].span += 1;
    }
  }

  let windowTotal = 0;
  for (const day of daily.keys()) {
    if (day >= startDay && day <= lastDay) windowTotal += daily.get(day) ?? 0;
  }

  return {
    mode,
    weekStartsOn,
    includeCache,
    weeks,
    cells,
    maxValue,
    windowTotal,
    months,
    range: { start: startDay, end: lastDay, dataEnd: endDay },
  };
}

function resolvedDashboardOptions(options = {}, fallbackToday = todayKey()) {
  const today = isDay(options.today) ? options.today : fallbackToday;
  return {
    filters: options.filters && typeof options.filters === "object" ? options.filters : {},
    period: PERIODS.includes(options.period) ? options.period : "all",
    year: Number.isInteger(options.year) ? options.year : Number(today.slice(0, 4)),
    heatmapMode: HEATMAP_MODES.includes(options.heatmapMode) ? options.heatmapMode : "daily",
    modelMetric: MODEL_METRICS.includes(options.modelMetric) ? options.modelMetric : "tokens",
    leaderboardGroup: options.leaderboardGroup === "provider" ? "provider" : "model",
    selectedDay: isDay(options.selectedDay) ? options.selectedDay : today,
    // Model usage has its own machine filter; left out, it follows filters.machine.
    modelMachine: typeof options.modelMachine === "string" && options.modelMachine ? options.modelMachine : null,
    today,
  };
}

/**
 * One complete dashboard derivation. Keep this pure so the native view can
 * memoize it without serializing a snapshot for a cache key.
 */
/**
 * Every heatmap day's breakdown, so the detail under the heatmap follows the
 * pointer with no round trip to this helper. One compact array per day with
 * use: [input, output, cacheWrite, cacheRead, total, top model, its provider,
 * its sublabel, top agent]. Days without use are absent.
 */
export function heatmapDayDetails(rows, heatmap, includeCache = true) {
  const days = new Set((heatmap?.cells ?? []).filter((cell) => !cell.future).map((cell) => cell.date));
  const byDay = new Map();
  for (const row of rows ?? []) {
    if (!days.has(row?.day)) continue;
    if (!byDay.has(row.day)) byDay.set(row.day, []);
    byDay.get(row.day).push(row);
  }
  const out = {};
  for (const [day, dayRows] of byDay) {
    const t = sumTokens(dayRows, includeCache);
    const top = leaderboard(dayRows, null, { groupBy: "model", includeCache, limit: 1 }).entries[0] ?? null;
    out[day] = [t.input, t.output, t.cacheWrite, t.cacheRead, t.total,
      top?.name ?? null, top?.provider ?? null, top?.sublabel ?? null, topAgentId(dayRows, includeCache)];
  }
  return out;
}

/** Unpacks one `heatmapDayDetails` entry into the detail card's shapes. */
export function dayDetailOf(details, day) {
  const d = details?.[day];
  if (!Array.isArray(d)) return { totals: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 }, top: null, agent: null };
  return {
    totals: { input: d[0] ?? 0, output: d[1] ?? 0, cacheWrite: d[2] ?? 0, cacheRead: d[3] ?? 0, total: d[4] ?? 0 },
    top: d[5] ? { name: d[5], provider: d[6] ?? null, sublabel: d[7] ?? "" } : null,
    agent: d[8] ?? null,
  };
}

export function deriveDashboard(snapshot, options = {}) {
  const config = normalizeConfig(snapshot?.config ?? {});
  const settings = resolvedDashboardOptions({
    ...options,
    today: isDay(options.today) ? options.today : todayKey(),
  });
  // Unlike the facet filters, the machine filter selects which usage exists at
  // all, so lifetime totals, streaks, and the heatmap follow it too.
  const allRows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const rows = filterRowsByMachine(allRows, settings.filters.machine);
  const { filters, period, year, heatmapMode, modelMetric, leaderboardGroup, today } = settings;
  const modelRows = settings.modelMachine === null ? rows : filterRowsByMachine(allRows, settings.modelMachine);
  const years = availableYears(rows, today);
  const includeCache = config.includeCache;
  // Token usage (metrics, heatmap, day detail) always covers everything;
  // period and facet filters scope only the model usage sections.
  const dimensionRows = filterRows(modelRows, filters);
  const range = periodRange(period, { today, weekStartsOn: config.weekStartsOn, year });
  const periodRows = filterRowsByRange(dimensionRows, range);
  const previousRows = range.previous ? filterRowsByRange(dimensionRows, range.previous) : null;

  const lifetime = sumTokens(rows, includeCache);
  const peak = peakDay(rows, includeCache);
  const streaks = streakStats(rows, { today, includeCache });
  const heatmap = buildHeatmap(rows, {
    endDay: today,
    weekStartsOn: config.weekStartsOn,
    mode: heatmapMode,
    includeCache,
  });
  const totals = sumTokens(periodRows, includeCache);
  const leaders = leaderboard(periodRows, previousRows, {
    groupBy: leaderboardGroup,
    metric: modelMetric,
    includeCache,
    limit: 50,
  });
  const modelSeries = buildModelSeries(dimensionRows, {
    period,
    startDay: range.start,
    endDay: range.end,
    periodLabel: range.label,
    weekStartsOn: config.weekStartsOn,
    metric: modelMetric,
    includeCache,
  });

  const selectedInRange = heatmap.cells.find((cell) => cell.date === settings.selectedDay && !cell.future);
  const selectedDay = selectedInRange ? settings.selectedDay : heatmap.range.dataEnd;
  const selectedRows = rows.filter((row) => row.day === selectedDay);
  const selectedTotals = sumTokens(selectedRows, includeCache);
  const selectedTop = selectedRows.length
    ? leaderboard(selectedRows, null, { groupBy: "model", includeCache, limit: 1 }).entries[0]
    : null;
  const lifetimeTop = rows.length
    ? leaderboard(rows, null, { groupBy: "model", includeCache, limit: 1 }).entries[0] ?? null
    : null;
  const selectedTopAgent = topAgentId(selectedRows, includeCache);
  const lifetimeTopAgent = topAgentId(rows, includeCache);
  const dayDetails = heatmapDayDetails(rows, heatmap, includeCache);

  const facetStatsByField = facetStatsAll(modelRows, filters, includeCache);
  const facets = {};
  for (const field of ["source", "provider", "model", "project"]) {
    const stats = facetStatsByField[field];
    const total = stats.reduce((sum, stat) => sum + stat.tokens, 0);
    facets[field] = {
      stats,
      total,
      totalMeta: formatCompact(total),
      totalTooltip: `${formatInt(total)} tokens`,
    };
  }

  return {
    snapshot,
    config,
    rows,
    years,
    filters,
    period,
    year,
    heatmapMode,
    modelMetric,
    leaderboardGroup,
    includeCache,
    today,
    dimensionRows,
    periodRows,
    previousRows,
    range,
    lifetime,
    peak,
    streaks,
    heatmap,
    totals,
    leaders,
    selectedDay,
    selectedRows,
    selectedTotals,
    selectedTop,
    lifetimeTop,
    selectedTopAgent,
    lifetimeTopAgent,
    dayDetails,
    facets,
    modelSeries,
  };
}

function compactFacets(rawFacets, filters) {
  // The native menus display only 250 values. Do not ship thousands of hidden
  // facet records into QuickJS; retain the selected value and full totals.
  return Object.fromEntries(Object.entries(rawFacets ?? {}).map(([field, facet]) => {
    const all = facet.stats ?? [];
    const stats = all.slice(0, 250);
    const selected = filters?.[field];
    if (selected && selected !== "all" && !stats.some((stat) => stat.value === selected)) {
      const retained = all.find((stat) => stat.value === selected);
      if (retained) {
        if (stats.length === 250) stats.pop();
        stats.push(retained);
      }
    }
    return [field, { ...facet, stats, truncated: all.length > stats.length, totalCount: all.length }];
  }));
}

function compactHeatmap(heatmap = {}) {
  return {
    mode: heatmap.mode,
    weekStartsOn: heatmap.weekStartsOn,
    includeCache: heatmap.includeCache,
    weeks: heatmap.weeks ?? [],
    maxValue: heatmap.maxValue ?? 0,
    windowTotal: heatmap.windowTotal ?? 0,
    months: heatmap.months ?? [],
    range: heatmap.range,
  };
}

function compactLeaders(leaders = {}) {
  return {
    groupBy: leaders.groupBy,
    metric: leaders.metric ?? "tokens",
    entries: leaders.entries ?? [],
    totalGroups: leaders.totalGroups ?? 0,
    totalTokens: leaders.totalTokens ?? 0,
    totalRequests: leaders.totalRequests ?? 0,
    totalCost: leaders.totalCost ?? 0,
    totalValue: leaders.totalValue ?? leaders.totalTokens ?? 0,
    totalSessions: leaders.totalSessions ?? 0,
    timing: leaders.timing ?? null,
    hasPrevious: Boolean(leaders.hasPrevious),
    limit: leaders.limit ?? 0,
  };
}

/**
 * Computes only the Overview / Token Usage section (KPI strip, heatmap, day
 * details, and rows for overview quick cards) without running model series,
 * leaderboards, or facet scans.
 */
export function deriveStatsSection(snapshot, options = {}) {
  const config = normalizeConfig(snapshot?.config ?? {});
  const settings = resolvedDashboardOptions({
    ...options,
    today: isDay(options.today) ? options.today : todayKey(),
  });
  const allRows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const rows = filterRowsByMachine(allRows, settings.filters.machine);
  const { heatmapMode, today } = settings;
  const years = availableYears(rows, today);
  const includeCache = config.includeCache;

  const lifetime = sumTokens(rows, includeCache);
  const peak = peakDay(rows, includeCache);
  const streaks = streakStats(rows, { today, includeCache });
  const heatmap = buildHeatmap(rows, {
    endDay: today,
    weekStartsOn: config.weekStartsOn,
    mode: heatmapMode,
    includeCache,
  });
  const selectedInRange = heatmap.cells.find((cell) => cell.date === settings.selectedDay && !cell.future);
  const selectedDay = selectedInRange ? settings.selectedDay : heatmap.range.dataEnd;
  const selectedRows = rows.filter((row) => row.day === selectedDay);
  const selectedTotals = sumTokens(selectedRows, includeCache);
  const selectedTop = selectedRows.length
    ? leaderboard(selectedRows, null, { groupBy: "model", includeCache, limit: 1 }).entries[0]
    : null;
  const lifetimeTop = rows.length
    ? leaderboard(rows, null, { groupBy: "model", includeCache, limit: 1 }).entries[0] ?? null
    : null;
  const selectedTopAgent = topAgentId(selectedRows, includeCache);
  const lifetimeTopAgent = topAgentId(rows, includeCache);
  const dayDetails = heatmapDayDetails(rows, heatmap, includeCache);

  return {
    rows,
    payload: {
      config,
      machines: Array.isArray(snapshot?.machines) ? snapshot.machines : [],
      remoteTimeZone: snapshot?.remoteTimeZone ?? null,
      years,
      heatmapMode,
      includeCache,
      today,
      lifetime,
      peak,
      streaks,
      selectedDay,
      selectedTotals,
      selectedTop: selectedTop ?? null,
      lifetimeTop: lifetimeTop ?? null,
      selectedTopAgent: selectedTopAgent ?? null,
      lifetimeTopAgent: lifetimeTopAgent ?? null,
      dayDetails: dayDetails ?? {},
      selectedRowCount: selectedRows.length,
      rowCount: rows.length,
      heatmap: compactHeatmap(heatmap),
    },
  };
}

/**
 * Computes only the Models section (range, facets, stacked model trend series,
 * and model leaderboard) without building the heatmap or overview totals.
 */
export function deriveModelsSection(snapshot, options = {}) {
  const config = normalizeConfig(snapshot?.config ?? {});
  const settings = resolvedDashboardOptions({
    ...options,
    today: isDay(options.today) ? options.today : todayKey(),
  });
  const allRows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const rows = filterRowsByMachine(allRows, settings.filters.machine);
  const { filters, period, year, modelMetric, leaderboardGroup, today } = settings;
  const modelRows = settings.modelMachine === null ? rows : filterRowsByMachine(allRows, settings.modelMachine);
  const years = availableYears(modelRows.length ? modelRows : rows, today);
  const includeCache = config.includeCache;

  const dimensionRows = filterRows(modelRows, filters);
  const range = periodRange(period, { today, weekStartsOn: config.weekStartsOn, year });
  const periodRows = filterRowsByRange(dimensionRows, range);
  const previousRows = range.previous ? filterRowsByRange(dimensionRows, range.previous) : null;

  const totals = sumTokens(periodRows, includeCache);
  const leaders = leaderboard(periodRows, previousRows, {
    groupBy: leaderboardGroup,
    metric: modelMetric,
    includeCache,
    limit: 50,
  });
  const modelSeries = buildModelSeries(dimensionRows, {
    period,
    startDay: range.start,
    endDay: range.end,
    periodLabel: range.label,
    weekStartsOn: config.weekStartsOn,
    metric: modelMetric,
    includeCache,
  });
  const facetStatsByField = facetStatsAll(modelRows, filters, includeCache);
  const rawFacets = {};
  for (const field of ["source", "provider", "model", "project"]) {
    const stats = facetStatsByField[field];
    const total = stats.reduce((sum, stat) => sum + stat.tokens, 0);
    rawFacets[field] = {
      stats,
      total,
      totalMeta: formatCompact(total),
      totalTooltip: `${formatInt(total)} tokens`,
    };
  }

  return {
    config,
    machines: Array.isArray(snapshot?.machines) ? snapshot.machines : [],
    remoteTimeZone: snapshot?.remoteTimeZone ?? null,
    years,
    filters,
    period,
    year,
    modelMetric,
    leaderboardGroup,
    includeCache,
    today,
    range,
    totals,
    facets: compactFacets(rawFacets, filters),
    modelSeries: modelSeries ?? null,
    leaders: compactLeaders(leaders),
  };
}

/**
 * The small dashboard payload the native view may hold. Raw snapshot rows are
 * intentionally omitted so QuickJS parses bounded presentation data, never the
 * full analytics input on every refresh or filter change.
 */
export function compactDashboard(derived) {
  return {
    config: derived?.config ?? {},
    machines: Array.isArray(derived?.snapshot?.machines) ? derived.snapshot.machines : [],
    remoteTimeZone: derived?.snapshot?.remoteTimeZone ?? null,
    years: derived?.years ?? [],
    filters: derived?.filters ?? {},
    period: derived?.period,
    year: derived?.year,
    heatmapMode: derived?.heatmapMode,
    modelMetric: derived?.modelMetric ?? "tokens",
    leaderboardGroup: derived?.leaderboardGroup,
    includeCache: derived?.includeCache,
    today: derived?.today,
    range: derived?.range,
    lifetime: derived?.lifetime,
    peak: derived?.peak,
    streaks: derived?.streaks,
    totals: derived?.totals,
    selectedDay: derived?.selectedDay,
    selectedTotals: derived?.selectedTotals,
    selectedTop: derived?.selectedTop ?? null,
    lifetimeTop: derived?.lifetimeTop ?? null,
    selectedTopAgent: derived?.selectedTopAgent ?? null,
    lifetimeTopAgent: derived?.lifetimeTopAgent ?? null,
    dayDetails: derived?.dayDetails ?? {},
    selectedRowCount: Array.isArray(derived?.selectedRows) ? derived.selectedRows.length : 0,
    rowCount: Array.isArray(derived?.rows) ? derived.rows.length : 0,
    facets: compactFacets(derived?.facets, derived?.filters),
    modelSeries: derived?.modelSeries ?? null,
    projects: derived?.projects ?? null,
    agents: derived?.agents ?? null,
    planUsage: derived?.planUsage ?? null,
    overviewQuick: derived?.overviewQuick ?? null,
    heatmap: compactHeatmap(derived?.heatmap),
    leaders: compactLeaders(derived?.leaders),
  };
}

/** Escapes one value for a Markdown table cell. */
function markdownCell(value) {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function markdownChange(entry) {
  const change = entry?.change;
  if (!change || change.kind === "none") return "—";
  if (change.kind === "new") return "New";
  const previous = Number(entry?.previous);
  return Number.isFinite(previous)
    ? `${change.label} (${formatInt(previous)} before)`
    : String(change.label ?? "—");
}

export function machineLabel(value, lang = "en") {
  if (!value || value === "all") return lang === "zh" ? "全部机器" : "All machines";
  if (value === THIS_COMPUTER) return lang === "zh" ? "本机" : "This computer";
  return value === REMOTE_NAMED_ALL ? "all" : value;
}

/**
 * A portable Markdown report of one prepared dashboard. Pure: it reads only the
 * compact presentation already held by the view, so exporting never rescans,
 * re-derives analytics, or runs the collector. Token counts stay exact; the
 * dashboard's compact K/M/B labels are intentionally not reused.
 */
export function dashboardMarkdown(dashboard, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now());
  const generated = Number.isNaN(now.getTime()) ? "" : `${dayKeyAt(now)} ${clockAt(now)}`;
  const includeCache = dashboard.includeCache !== false;
  const range = dashboard.range ?? {};
  const lifetime = dashboard.lifetime ?? {};
  const selectedTotals = dashboard.selectedTotals ?? {};
  const selectedTop = dashboard.selectedTop ?? null;
  const leaders = dashboard.leaders ?? {};
  const heatmap = dashboard.heatmap ?? {};
  const filters = dashboard.filters ?? {};
  const rangeLabel = range.label ?? (dashboard.period === "all" ? "All time" : "Selected period");
  const filterLabel = (value) => (!value || value === "all" ? "All" : markdownCell(value));
  const lifetimeScope = !filters.machine || filters.machine === "all"
    ? "every session on the included machines"
    : "sessions from the selected machine";
  const dataThrough = dashboard.today ?? range.end ?? "";
  const selectedDay = isDay(dashboard.selectedDay) ? dashboard.selectedDay : dataThrough;
  const lines = [];

  lines.push(`# Usage Monitor Stats — ${rangeLabel}`, "");
  lines.push(`- Generated: ${generated || "unknown"} (local)`);
  lines.push(`- Data through: ${dayLabel(dataThrough) || "unknown"}`);
  lines.push(`- Period: ${rangeLabel}${range.start && range.end ? ` (${range.start} to ${range.end})` : ""}`);
  lines.push(`- Machine: ${markdownCell(machineLabel(filters.machine))}`);
  const hasRemote = (dashboard.machines ?? []).some((machine) => machine?.name != null);
  if (hasRemote && dashboard.remoteTimeZone && filters.machine !== THIS_COMPUTER) {
    lines.push(`- Remote usage timezone: ${markdownCell(dashboard.remoteTimeZone)}`);
  }
  lines.push(`- Filters: Provider: ${filterLabel(filters.provider)} · Model: ${filterLabel(filters.model)}`);
  lines.push(`- Tokens: input + output${includeCache ? " + cache reads + cache writes" : " (cache excluded)"}`);
  lines.push("", `Lifetime and token history cover ${lifetimeScope}. Model usage follows the selected period and filters.`, "");

  lines.push("## Lifetime", "");
  lines.push("| Metric | Value |", "| --- | ---: |");
  lines.push(`| Tokens | ${formatInt(lifetime.total)} |`);
  lines.push(`| Sessions | ${formatInt(lifetime.sessions)} |`);
  lines.push(`| Active days | ${formatInt(lifetime.days)} |`);
  lines.push(`| Messages | ${formatInt(lifetime.messages)} |`);
  lines.push(`| Peak day | ${dashboard.peak?.day ? `${formatInt(dashboard.peak.tokens)} tokens on ${dayLabel(dashboard.peak.day)}` : "—"} |`);
  lines.push(`| Longest task (observed) | ${formatDuration(lifetime.longestTaskMs)} |`);
  lines.push(`| Longest streak | ${formatInt(dashboard.streaks?.longest)} days |`);
  lines.push(`| Current streak | ${formatInt(dashboard.streaks?.current)} days |`, "");

  lines.push(`## ${selectedDay === dashboard.today ? "Today" : "Selected day"} — ${dayLabel(selectedDay, { weekday: true })}`, "");
  lines.push("| Metric | Value |", "| --- | ---: |");
  lines.push(`| Tokens | ${formatInt(selectedTotals.total)} |`);
  lines.push(`| Input | ${formatInt(selectedTotals.input)} |`);
  lines.push(`| Output | ${formatInt(selectedTotals.output)} |`);
  lines.push(`| Reasoning (inside output) | ${formatInt(selectedTotals.reasoning)} |`);
  lines.push(`| Cache reads | ${formatInt(selectedTotals.cacheRead)} |`);
  lines.push(`| Cache writes | ${formatInt(selectedTotals.cacheWrite)} |`);
  lines.push(`| Cache hit rate | ${formatHitRate(selectedTotals.input, selectedTotals.cacheRead)} |`);
  lines.push(`| Sessions | ${formatInt(selectedTotals.sessions)} |`);
  lines.push(`| Messages | ${formatInt(selectedTotals.messages)} |`);
  lines.push(`| Top model | ${selectedTop ? `${markdownCell(selectedTop.name)} (${formatInt(selectedTop.tokens)} tokens)` : "—"} |`, "");

  lines.push(`## ${rangeLabel} model usage`, "");
  if (!Array.isArray(leaders.entries) || leaders.entries.length === 0) {
    lines.push("_No usage in this period._", "");
  } else {
    lines.push(`${formatInt(leaders.totalTokens)} tokens · ${formatInt(leaders.totalSessions)} sessions · ${formatInt(leaders.totalGroups)} models`, "");
    const hasTiming = leaders.entries.some((entry) => entry?.timing?.ttftP50Ms != null || entry?.timing?.tokensPerSec != null);
    lines.push(leaders.groupBy === "provider"
      ? (hasTiming
        ? "| # | Provider | Models | Tokens | Share | TTFT (P50) | Speed | Sessions | vs previous |"
        : "| # | Provider | Models | Tokens | Share | Sessions | vs previous |")
      : (hasTiming
        ? "| # | Model | Provider(s) | Tokens | Share | TTFT (P50) | Speed | Sessions | vs previous |"
        : "| # | Model | Provider(s) | Tokens | Share | Sessions | vs previous |"));
    lines.push(hasTiming
      ? "| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |"
      : "| ---: | --- | --- | ---: | ---: | ---: | --- |");
    for (const entry of leaders.entries) {
      if (hasTiming) {
        const ttftText = formatLatencyMs(entry.timing?.ttftP50Ms);
        const speedText = formatTps(entry.timing?.tokensPerSec, { estimated: entry.timing?.tpsEstimated });
        lines.push(`| ${formatInt(entry.rank)} | ${markdownCell(entry.name)} | ${markdownCell(entry.sublabel)} | ${formatInt(entry.tokens)} | ${round1(Number(entry.sharePct) || 0)}% | ${ttftText} | ${speedText} | ${formatInt(entry.sessions)} | ${markdownChange(entry)} |`);
      } else {
        lines.push(`| ${formatInt(entry.rank)} | ${markdownCell(entry.name)} | ${markdownCell(entry.sublabel)} | ${formatInt(entry.tokens)} | ${round1(Number(entry.sharePct) || 0)}% | ${formatInt(entry.sessions)} | ${markdownChange(entry)} |`);
      }
    }
    if (leaders.totalGroups > leaders.entries.length) {
      lines.push("", `Showing top ${leaders.entries.length} of ${leaders.totalGroups} by tokens.`);
    }
    lines.push("");
  }

  const weeks = Array.isArray(heatmap.weeks) ? heatmap.weeks : [];
  const activeWeeks = weeks.filter((week) => {
    const first = week?.days?.[0];
    return Number(first?.weekTotal) > 0 || Number(first?.weekSessions) > 0;
  });
  if (activeWeeks.length > 0) {
    lines.push(`## Token history — ${formatInt(heatmap.windowTotal)} tokens in window`, "");
    lines.push("| Week of | Tokens | Sessions |");
    lines.push("| --- | ---: | ---: |");
    for (const week of activeWeeks) {
      const first = week?.days?.[0];
      lines.push(`| ${dayLabel(week.start)} | ${formatInt(first?.weekTotal)} | ${formatInt(first?.weekSessions)} |`);
    }
    if (activeWeeks.length < weeks.length) lines.push("", "Weeks without usage are omitted.");
    lines.push("");
  }

  const agents = dashboard.agents?.list;
  if (Array.isArray(agents) && agents.length > 0) {
    lines.push("## Agents", "");
    lines.push("| Agent | Tokens | Cost | Requests | Sessions | Active |");
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
    for (const agent of agents) {
      lines.push(`| ${markdownCell(agent.id)} | ${formatInt(agent.tokens)} | ${formatCost(agent.cost)} | ${formatInt(agent.requests)} | ${formatInt(agent.sessions)} | ${formatDuration(agent.busyMs)} |`);
    }
    lines.push("");
  }

  const projects = dashboard.projects?.list;
  if (Array.isArray(projects) && projects.length > 0) {
    lines.push("## Top Projects", "");
    lines.push("| Project | Agents | Tokens | Cost | Turns | Sessions | Active |");
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: |");
    for (const proj of projects.slice(0, 15)) {
      lines.push(`| ${markdownCell(proj.name)} | ${markdownCell((proj.agents ?? []).join(", "))} | ${formatInt(proj.tokens)} | ${formatCost(proj.cost)} | ${formatInt(proj.requests)} | ${formatInt(proj.sessions)} | ${formatDuration(proj.busyMs)} |`);
    }
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

function isDashboard(value) {
  const object = (item) => item !== null && typeof item === "object" && !Array.isArray(item);
  const arrayOf = (items, predicate) => Array.isArray(items) && items.every(predicate);
  if (!object(value) || !object(value.config) || !Array.isArray(value.config.sources)
    || !arrayOf(value.years, Number.isInteger) || !object(value.range)
    || !object(value.lifetime) || !object(value.peak) || !object(value.streaks)
    || !object(value.selectedTotals) || !object(value.facets)
    || !Number.isInteger(value.rowCount) || value.rowCount < 0) return false;
  for (const field of ["provider", "model"]) {
    if (!object(value.facets[field]) || !arrayOf(value.facets[field].stats, object)) return false;
  }
  const heatmap = value.heatmap;
  if (!object(heatmap) || !object(heatmap.range) || !isDay(heatmap.range.dataEnd)
    || !arrayOf(heatmap.months, object)
    || !arrayOf(heatmap.weeks, (week) => object(week) && isDay(week.start)
      && arrayOf(week.days, (day) => object(day) && isDay(day.date)))) return false;
  if (!object(value.leaders) || !arrayOf(value.leaders.entries,
    (entry) => object(entry) && typeof entry.name === "string" && object(entry.change))) return false;
  const series = value.modelSeries;
  return series === null || (object(series) && arrayOf(series.models, (model) => typeof model === "string")
    && arrayOf(series.weeks, (week) => object(week) && isDay(week.start) && arrayOf(week.segments, object)));
}

/** Validates the compact payload produced by presenter.mjs before native rendering. */
export function isPresentation(value) {
  return Boolean(
    value
      && typeof value === "object"
      && value.kind === "insights-presentation"
      && value.version === PRESENTATION_VERSION
      && value.snapshot
      && typeof value.snapshot === "object"
      && value.snapshot.config
      && typeof value.snapshot.config === "object"
      && !Array.isArray(value.snapshot.config)
      && Number.isInteger(value.snapshot.rowCount) && value.snapshot.rowCount >= 0
      && (value.dashboard === null || isDashboard(value.dashboard)),
  );
}

/** Validates a per-section payload produced by `presenter.mjs section`. */
export function isSectionPayload(value) {
  return Boolean(
    value
      && typeof value === "object"
      && value.kind === "insights-section"
      && value.version === PRESENTATION_VERSION
      && typeof value.section === "string"
      && value.snapshot
      && typeof value.snapshot === "object"
      && value.snapshot.config
      && typeof value.snapshot.config === "object"
      && (value.data === null || typeof value.data === "object"),
  );
}

/** Validates a lightweight ingest payload produced by `presenter.mjs ingest`. */
export function isIngestPayload(value) {
  return Boolean(
    value
      && typeof value === "object"
      && value.kind === "insights-ingest"
      && value.version === PRESENTATION_VERSION
      && typeof value.changed === "boolean"
      && value.snapshot
      && typeof value.snapshot === "object"
      && value.snapshot.config
      && typeof value.snapshot.config === "object",
  );
}

function derivePopoverPeriods(rows, { today, includeCache }) {
  const periods = {};
  for (const period of PERIODS) {
    const range = periodRange(period, { today, weekStartsOn: 0 });
    const periodRows = filterRowsByRange(rows, range);
    const totals = sumTokens(periodRows, includeCache);
    const series = {};
    for (const metric of MODEL_METRICS) {
      series[metric] = buildModelSeries(rows, {
        period,
        startDay: range.start,
        endDay: range.end,
        periodLabel: range.label,
        weekStartsOn: 0,
        metric,
        includeCache,
      });
    }
    periods[period] = { range, totals, series };
  }
  return periods;
}

export function derivePopoverSummary(snapshot, options = {}) {
  const config = normalizeConfig(snapshot?.config ?? {});
  const today = isDay(options.today) ? options.today : todayKey();
  const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const includeCache = config.includeCache;

  const periods = derivePopoverPeriods(rows, { today, includeCache });
  const remoteNames = [...new Set(rows.map((row) => row?.machine).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  const machines = remoteNames.length > 0 ? [THIS_COMPUTER, ...remoteNames.map(machineFilterValue)] : [];
  const byMachine = {};
  if (remoteNames.length > 0) {
    byMachine[THIS_COMPUTER] = derivePopoverPeriods(
      filterRowsByMachine(rows, THIS_COMPUTER),
      { today, includeCache },
    );
    for (const name of remoteNames) {
      const key = machineFilterValue(name);
      byMachine[key] = derivePopoverPeriods(
        filterRowsByMachine(rows, key),
        { today, includeCache },
      );
    }
  }

  return {
    generatedAt: Date.now(),
    source: snapshot?.dataSource ?? "store",
    today,
    periods,
    machines,
    byMachine,
  };
}

export function heatmapTooltip(cell, mode = "daily", lang = "en") {
  if (!cell || cell.future) return "";
  if (lang === "zh") {
    const amount = `${formatCompact(cell.value, "zh")} Token`;
    if (mode === "weekly") {
      return `${dayLabel(cell.weekStart, { year: false, lang: "zh" })} 当周\n${amount}`;
    }
    if (mode === "cumulative") {
      return `截至 ${dayLabel(cell.date, { year: false, lang: "zh" })}\n${amount}`;
    }
    return `${dayLabel(cell.date, { year: false, lang: "zh" })}\n${amount}`;
  }
  const amount = `${formatCompact(cell.value)} tokens`;
  if (mode === "weekly") {
    return `Week of ${dayLabel(cell.weekStart, { year: false })}\n${amount}`;
  }
  if (mode === "cumulative") {
    return `Through ${dayLabel(cell.date, { year: false })}\n${amount}`;
  }
  return `${dayLabel(cell.date, { year: false })}\n${amount}`;
}
