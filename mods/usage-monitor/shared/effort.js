// Canonical thinking-effort normalization, English display labels, and colors
// for Claude Code, Codex, and Antigravity (AGY).
// Effort labels are intentionally kept in original model English across all UI locales.

export const EFFORT_ORDER = Object.freeze([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "thinking",
  "unspecified",
]);

const EFFORT_LABELS = Object.freeze({
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  ultra: "Ultra",
  thinking: "Thinking",
  unspecified: "N/A",
});

const EFFORT_COLORS = Object.freeze({
  off: "#526071",
  minimal: "#6b7a8f",
  low: "#8492a6",
  medium: "#22b8cf",
  high: "#528bff",
  xhigh: "#c94ce0",
  max: "#ff5e2b",
  ultra: "#f42b4e",
  thinking: "#22b8cf",
  unspecified: "#646c7a",
});

const ALIAS_MAP = Object.freeze({
  none: "off",
  off: "off",
  disabled: "off",
  no: "off",
  min: "minimal",
  minimal: "minimal",
  low: "low",
  l: "low",
  med: "medium",
  medium: "medium",
  mid: "medium",
  normal: "medium",
  default: "medium",
  high: "high",
  hi: "high",
  xhigh: "xhigh",
  "x-high": "xhigh",
  extra_high: "xhigh",
  "extra-high": "xhigh",
  very_high: "xhigh",
  max: "max",
  maximum: "max",
  ultra: "ultra",
  ultrathink: "ultra",
  thinking: "thinking",
  think: "thinking",
});

export function normalizeEffort(raw) {
  const s = String(raw ?? "").trim().toLowerCase().replace(/\s+/g, "_");
  if (!s) return "";
  return ALIAS_MAP[s] ?? "";
}

export function extractEffortFromModel(model, label = "") {
  for (const text of [label, model]) {
    const s = String(text ?? "").trim();
    if (!s) continue;
    const paren = /\(([^()]+)\)\s*$/.exec(s);
    if (paren) {
      const inner = paren[1].trim().toLowerCase();
      if (inner.includes("thinking")) {
        const cleaned = inner.replace(/thinking/g, "").replace(/[-_,]/g, " ").trim();
        const level = normalizeEffort(cleaned);
        if (level) return level;
        return "thinking";
      }
      const level = normalizeEffort(inner);
      if (level) return level;
    }
    const suffix = /(?:[-_/:])(xhigh|x-high|extra-high|extra_high|minimal|medium|high|low|max|ultra|thinking|off)$/i.exec(s);
    if (suffix) {
      const level = normalizeEffort(suffix[1]);
      if (level) return level;
    }
  }
  return "";
}

export function resolveEventEffort(rawEffort, model = "", label = "") {
  return normalizeEffort(rawEffort) || extractEffortFromModel(model, label) || "";
}

export function stripEffortFromModel(model) {
  const s = String(model ?? "").trim();
  if (!s) return "unknown";
  return s
    .replace(/\s*\((?:off|minimal|low|medium|high|xhigh|x-high|max|ultra|thinking(?:\s+(?:low|medium|high|max))?)\)\s*$/i, "")
    .replace(/(?:[-_/:])(xhigh|x-high|extra-high|extra_high|minimal|medium|high|low|max|ultra|thinking|off)$/i, "")
    .trim() || s;
}

export function effortLabel(effort) {
  const norm = normalizeEffort(effort) || "unspecified";
  return EFFORT_LABELS[norm] ?? norm;
}

export function effortRank(effort) {
  const norm = normalizeEffort(effort) || "unspecified";
  const idx = EFFORT_ORDER.indexOf(norm);
  return idx >= 0 ? idx : EFFORT_ORDER.length;
}

export function effortColor(effort) {
  const norm = normalizeEffort(effort) || "unspecified";
  return EFFORT_COLORS[norm] ?? EFFORT_COLORS.unspecified;
}
