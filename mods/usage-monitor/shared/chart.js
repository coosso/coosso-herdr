// Shared visual helpers for both the full Insights tab and the popover panel:
// vendor-anchored model colors, Sunday-aligned X-axis labels, and hour formatting.
import { clampDayStartHour, dayLabel, parseDay } from "../stats/analytics.js";

export const VENDOR_CHART_PALETTES = [
  { id: "anthropic", re: /claude|opus|sonnet|haiku|fable/i, colors: ["#df7a57", "#e89b72", "#c45d3b", "#f0b896"] },
  { id: "openai", re: /gpt|codex|chatgpt|^o[1-9]/i, colors: ["#b6bfe8", "#cfd5f2", "#8f9cd6", "#dde2f7"] },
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

/** Signature color, label, and shipped icon metadata for each coding agent. */
export const AGENT_META = {
  claude: { label: "Claude Code", color: "#df7a57", icon: "icons/claude.svg", mono: false },
  codex: { label: "Codex", color: "#b6bfe8", icon: "icons/codex.svg", mono: false },
  antigravity: { label: "Antigravity", color: "#4f8ef7", icon: "icons/antigravity.svg", mono: false },
  pi: { label: "Pi", color: "#9a70e8", icon: "icons/pi.svg", mono: true },
  opencode: { label: "OpenCode", color: "#32b5c4", icon: "icons/opencode.svg", mono: true },
  copilot: { label: "Copilot", color: "#e0a43b", icon: "icons/copilot.svg", mono: true },
  dsh: { label: "DSH", color: "#df6b94", icon: "icons/dsh-tui.svg", mono: true },
  cursor: { label: "Cursor", color: "#63a4d8", icon: "icons/cursor.svg", mono: true },
  gemini: { label: "Gemini CLI", color: "#79abfa", icon: "icons/gemini.svg", mono: true },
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

export function formatHour(hour) {
  return `${String(clampDayStartHour(hour)).padStart(2, "0")}:00`;
}
