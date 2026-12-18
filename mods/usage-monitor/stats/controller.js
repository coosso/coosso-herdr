// Insights: a native, local-only usage dashboard. No DOM, no shell, no stored cx.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Button, Input, InputState, Editor, EditorState, Popover, ScrollHandle } from "gpui-base";
import { exec, appHome, home, checking, theme, settings, nextCommand, panes, props, run, readTextFile, writeTextFile, pickFolder, notify, spaces, machines, shared, setShared } from "herdr";
import { exists, mkdir, readdir, unlink, writeFile } from "fs/promises";
import {
  MODEL_METRICS,
  PALETTES,
  THIS_COMPUTER,
  clampRefreshSeconds,
  dayDetailOf,
  dayKey,
  dayLabel,
  formatBytes,
  formatCompact,
  formatCost,
  formatCostCompact,
  formatDuration,
  formatHitRate,
  formatInt,
  formatLatencyMs,
  formatTimestamp,
  formatTps,
  initials,
  isDay,
  isIngestPayload,
  isPresentation,
  isSectionPayload,
  machineFilterValue,
  machineLabel,
  monthLabel,
  normalizeConfig,
  parseDay,
  periodRange,
  projectName,
  todayKey,
  weekdayLabels,
} from "./analytics.js";
import {
  G,
  H,
  R,
  T,
  bodyText,
  button,
  card,
  cardHeader,
  controlInput,
  fieldLabel,
  iconButton,
  inset,
  metaLabel,
  mutedText,
  notice,
  pageTitle,
  segmented,
  statCell,
  stateCard,
  toggleSwitch,
  tokens,
} from "./ui.js";
import { hasScanFailure, isTimeZoneId, machineFileStem, rowsFileText, stateFileText, syncMachine, timeZoneStoreKey } from "./remote.mjs";
import { DEFAULT_NODE, detectNodeBinary, parseRuntimeNode } from "./runtime.mjs";
import { PROJECTS_PAGE_SIZE, projectsBody } from "./projects-view.js";
import { AGENTS_PAGE_SIZE, agentsBody } from "./agents-view.js";
import { planUsageBody } from "./plan-usage-view.js";
import { agentIcon, pagerBar, paginate, projectDisplayLabel, sharePct } from "./viz.js";
import { sparkline } from "./trend-forms.js";
import { MOD } from "../shared/mod.js";
import { rememberZone, useZone } from "../shared/zone.js";
import { KEY_NAV, openUnifiedTab } from "../shared/nav.js";
import {
  OTHER_CHART_COLOR,
  TOKEN_PART_COLORS,
  agentColor,
  agentColorMap,
  agentDisplayName,
  chartBucketTitle,
  chartXLabel,
  modelColorMap,
  projectColorMap,
} from "../shared/chart.js";
import { formatTooltipNumber, localizeLimitStatus, modelDisplayName, rangeLabel, tr, weeksSpanLabel, windowTotalLabel } from "../shared/i18n.js";
import { renderUnifiedSettings } from "../shared/settings-view.js";
import { providersFor } from "../limits/providers/index.js";
import { effectivePrefs, isFolded } from "../limits/lib/prefs.js";
import { ago, planLabel } from "../limits/lib/format.js";
import { cardModel } from "../limits/lib/view.js";
import { summarizePlanAccounts } from "../limits/lib/account-cycle.js";
import { isApiQuota, quotaSections } from "../limits/lib/quota-groups.js";
import { KEY_API_ACCOUNTS, apiVendorOf, removeApiAccount, saveApiAccount, setDefaultApiAccount, withApiAccounts } from "../limits/lib/api-accounts.js";
import { limitsGroup, spendCard } from "../limits/ui/card.js";
import {
  KEY_REFRESH,
  KEY_SYNC_STATUS,
  agyBusyState,
  nowS,
  providerKeyChanged,
  savedPrefs,
  states as limitStates,
  statsState,
  syncStatusState,
  viewActions as limitViewActions,
} from "../limits/actions.js";
import {
  listAgyAccounts,
  readSavedProviderKey,
  readWebdavSyncConfig,
  runWebdavSync,
  setManualExhaustedCycle,
  syncSharedStatsSettings,
  writeProviderKey,
  writeWebdavSyncConfig,
} from "../limits/io/helpers.js";
import { hintHost, hintLayer } from "./hint.js";

const MIN_CELL = 10;
const MAX_CELL = 20;
const CELL_GAP = 3;
const DAY_LABEL_WIDTH = 30;
const TAB = { name: "Usage Monitor", mod: MOD, props: { mode: "tab", view: "dashboard" } };

function shortFileName(value) {
  if (typeof value !== "string" || value.length === 0) return "";
  const index = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
  return index >= 0 ? value.slice(index + 1) : value;
}

/** Local-time filename stamp, so two exports never reuse a path. */
function exportStamp(date) {
  const two = (value) => String(value).padStart(2, "0");
  return `${dayKey(date)}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

/** A fresh Usage Monitor tab at the right end of the shown space; the old one closes. */
function showStats() {
  return openUnifiedTab("dashboard");
}

/**
 * Heatmap cells stay small on narrow views and grow up to MAX_CELL on wide
 * ones so the grid reads centered instead of pinned to the left edge. When even
 * MIN_CELL cannot fit, only the newest `fitWeeks` weeks are drawn (see
 * fitHeatmapWeeks), so the grid never overflows its row.
 */
function heatmapMetrics(width, weekCount, zoom = 1, rowPx = null) {
  const viewWidth = Number.isFinite(width) ? width : 960;
  const weeks = Math.max(1, weekCount);
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const pagePadding = (viewWidth < 620 ? G.md : viewWidth < 900 ? G.lg : G.xl) * 2;
  // The card's inner width: measured (rowPx, window pixels) once the card has
  // been laid out, estimated from the page and card padding before that.
  const measured = Number.isFinite(rowPx) && rowPx > 0;
  const available = measured ? rowPx / z : Math.max(320, Math.min(1180, viewWidth - pagePadding) - G.lg * 2);
  // Herdr draws each cell and gap on whole window pixels, so under app zoom a
  // week is round(cell·z) + round(gap·z) px wide rather than (cell + gap)·z; at
  // zoom 0.9 that is 13 px instead of 12.6, about one column over a year. Fit in
  // drawn pixels, then express the drawn sizes back in layout units.
  const drawnWeek = (size) => Math.max((size + CELL_GAP) * z, Math.round(size * z) + Math.round(CELL_GAP * z));
  // Small slack for Taffy subpixel rounding across 53 columns at fractional zoom (e.g. 1.1x).
  const slack = Number.isInteger(z) ? 1 : Math.ceil(weeks * 0.15);
  const room = available * z - Math.ceil(DAY_LABEL_WIDTH * z) - Math.ceil(CELL_GAP * z) - slack;
  let cell = Math.max(MIN_CELL, Math.min(MAX_CELL,
    Math.floor((available - DAY_LABEL_WIDTH - weeks * CELL_GAP) / weeks)));
  while (cell > MIN_CELL && weeks * drawnWeek(cell) > room) cell -= 1;
  const centered = weeks * drawnWeek(cell) <= room;
  const fitWeeks = centered ? weeks : Math.max(1, Math.min(weeks, Math.floor(room / drawnWeek(cell))));
  const weekWidth = drawnWeek(cell) / z;
  const contentWidth = DAY_LABEL_WIDTH + CELL_GAP + weeks * weekWidth;
  return { cell, weekWidth, contentWidth, centered, fitWeeks };
}

/**
 * The newest `count` weeks of a heatmap, with month spans trimmed to match. A
 * month cut down to one week keeps its span but, like any one-week month, draws
 * no label.
 */
function fitHeatmapWeeks(heatmap, count) {
  const total = heatmap.weeks.length;
  if (count >= total) return { weeks: heatmap.weeks, months: heatmap.months };
  const start = total - count;
  const months = [];
  for (const month of heatmap.months) {
    const end = month.week + month.span;
    if (end <= start) continue;
    const from = Math.max(month.week, start);
    months.push({ ...month, week: from - start, span: end - from });
  }
  return { weeks: heatmap.weeks.slice(start), months };
}

/** Categorical chart palette that reads on both dark and light themes. */
const CHART_HEIGHT = 168;

/** Bundled monochrome brand marks, tinted with the surrounding text color. */
const PROVIDER_LOGO_FILES = {
  openai: "openai.svg",
  anthropic: "anthropic.svg",
  google: "googlegemini.svg",
  gemini: "googlegemini.svg",
  deepseek: "deepseek.svg",
  xai: "xai.svg",
  meta: "meta.svg",
  mistral: "mistralai.svg",
  aws: "amazonaws.svg",
  amazon: "amazonaws.svg",
  bedrock: "amazonaws.svg",
  opencode: "opencode.svg",
  ollama: "ollama.svg",
  zhipu: "zhipu.svg",
  zai: "zhipu.svg",
};

function providerLogo(provider) {
  const key = String(provider ?? "").toLowerCase().trim();
  if (!key || key === "unknown" || key === "unknown provider") return null;
  if (PROVIDER_LOGO_FILES[key]) return PROVIDER_LOGO_FILES[key];
  for (const [prefix, file] of Object.entries(PROVIDER_LOGO_FILES)) {
    if (key.startsWith(prefix)) return file;
  }
  return null;
}

const MODEL_LOGO_PATTERNS = [
  [/claude/i, "anthropic.svg"],
  [/gpt|\bo[1-9]/i, "openai.svg"],
  [/gemini/i, "googlegemini.svg"],
  [/deepseek/i, "deepseek.svg"],
  [/grok/i, "xai.svg"],
  [/mistral|mixtral|codestral/i, "mistralai.svg"],
  [/ollama/i, "ollama.svg"],
  [/llama/i, "meta.svg"],
  [/\bglm\b|glm[-_.]?\d|chatglm/i, "zhipu.svg"],
];

function modelLogo(model) {
  const key = String(model ?? "").toLowerCase().trim();
  if (!key || key === "unknown" || key === "unknown model") return null;
  const candidates = key.includes("/") ? [key.split("/").at(-1), key] : [key];
  for (const candidate of candidates) {
    for (const [pattern, file] of MODEL_LOGO_PATTERNS) {
      if (pattern.test(candidate)) return file;
    }
  }
  return null;
}

// Below this view width the overview's three quick cards stack one per row,
// and its all-time / today split stacks too.
const QUICK_THREE_UP_MIN_W = 760;

function usageLogo(model, provider) {
  return modelLogo(model) ?? providerLogo(provider);
}
const MAX_FACET_OPTIONS = 250;
// After a partial remote slice the collector continues soon; a detached
// indexer on the remote is polled more gently. A scan that stops advancing
// falls back to the ordinary refresh interval.
const REMOTE_CONTINUE_MS = { partial: 1000, running: 15000, starting: 15000 };
const REMOTE_MAX_STALLS = 3;

// Dashboard copies share one sync per machine and timezone.
const remoteInflight = new Map();
const remoteSettingsWriter = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
let remoteSettingsOrder = 0;

export function machineStatusText(machine, live = {}) {
  if (live.syncing) return "Syncing…";
  const count = machine?.warningCount ?? 0;
  const warnings = count > 0 ? ` · ${formatInt(count)} scan warning${count === 1 ? "" : "s"}` : "";
  const scan = live.error ? null : live.scan;
  const error = live.error ?? machine?.error ?? null;
  if (!error && (scan ? hasScanFailure(scan) : machine?.scanFailed)) {
    return "Indexing failed · usage may be incomplete" + warnings;
  }
  if (scan && REMOTE_CONTINUE_MS[scan.status]) {
    const status = scan.total > 0 ? `Indexing ${formatInt(scan.processed)} of ${formatInt(scan.total)} files` : "Indexing…";
    return status + warnings;
  }
  if (!machine?.fetchedAt) return error ? `Unavailable: ${error}` : "Waiting for first sync";
  const synced = ago(new Date(machine.fetchedAt).getTime() / 1000, nowS());
  return (error ? `Offline · last synced ${synced}` : `Synced ${synced}`) + warnings;
}

function machineTone(machine, live, c) {
  if (live.syncing || (live.scan && !live.error && REMOTE_CONTINUE_MS[live.scan.status])) return c.accent;
  if (!machine?.fetchedAt) return c.destructive;
  return live.error ?? machine?.error ? c.dim : c.done;
}

const zoneKey = (zone) => `${zone?.id ?? ""}|${zone?.setting ?? ""}|${zone?.updatedMs ?? 0}`;

// A section header is as tall as the machine switch it may carry (control + its frame).
const SECTION_HEADER_H = H.control + 8;

function menuTrigger(id, label, valueLabel, active, c) {
  return Button.new(id).h(H.control).px(10).gap(6).items_center().rounded(R.control)
    .border_1().border_color(active ? c.ring : c.border).bg(c.card).cursor_pointer()
    .hover((style) => style.bg(c.subtle))
    .focus((style) => style.border_color(c.ring))
    .accessibility_label(`${label}: ${valueLabel}`)
    .child(div().max_w(160).truncate().text_size(T.body).text_color(c.text).child(valueLabel))
    .child(svg(`mods/${MOD}/icons/chevron-down.svg`).size(12).flex_none().text_color(c.dim));
}
const RUNTIME_FILE = `mods/${MOD}/runtime.json`;
const PRESENTER_FILE = `mods/${MOD}/stats/presenter.mjs`;
const DASHBOARD_CACHE_SIZE = 6;
const SECTION_CACHE_SIZE = 8;
const ACTIVITY_TIMEOUT_MS = 35_000;
const DASHBOARD_SECTIONS = ["plans", "stats", "models", "agents", "projects"];
const ROW_SECTIONS = ["stats", "models", "agents", "projects"];
const SECTION_FOLD_IDS = {
  plans: "section:plans",
  stats: "section:stats",
  models: "section:models",
  agents: "section:agents",
  projects: "section:projects",
};

const HEAT_COLORS = {
  blue: {
    dark: ["#0e3a5c", "#1063a3", "#1e90e8", "#5cc8ff"],
    light: ["#cfe8ff", "#7cc2ff", "#2589f5", "#0b5ed7"],
  },
  green: {
    dark: ["#0f3d24", "#15733e", "#1fb45a", "#52f08a"],
    light: ["#cef8dc", "#74e59e", "#1db954", "#0e7a3a"],
  },
  purple: {
    dark: ["#2d1a5e", "#5625b8", "#8442f5", "#c084fc"],
    light: ["#e8ddff", "#be9eff", "#8442f5", "#5b21b6"],
  },
};

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function prettyJson(value) {
  return JSON.stringify(value, null, 2);
}

function sanitizeError(error) {
  let text;
  if (error && typeof error === "object") text = error.message ?? error.error ?? "";
  else text = String(error ?? "");
  text = text.replace(/\s+/g, " ").trim();
  if (!text) text = "Unknown error";
  return text.length > 420 ? `${text.slice(0, 417)}…` : text;
}

function resultError(result) {
  const stderr = String(result?.stderr ?? "").trim();
  const stdout = String(result?.stdout ?? "").trim();
  const text = stderr || stdout;
  if (!text) return `Collector exited with code ${result?.code ?? "?"}.`;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      const message = parsed.error ?? parsed.message;
      if (message) return String(message);
      return `Collector exited with code ${result?.code ?? "?"}.`;
    }
  } catch {
    // Diagnostics are plain text.
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  // Node startup failures put an internal frame first; prefer the real exception line.
  const errorLine = lines.find((line) => /^(?:[A-Za-z][\w.]*Error|Error|error):/.test(line));
  return sanitizeError(errorLine || lines.find((line) => !/^at\s/.test(line)) || text);
}

function parseSnapshot(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) throw new Error("The presentation helper returned no dashboard.");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The presentation helper returned invalid JSON.");
  }
  if (!isPresentation(parsed)) {
    throw new Error("The presentation helper returned an unexpected dashboard payload.");
  }
  return parsed;
}

function parseSectionResponse(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) throw new Error("The presentation helper returned no section payload.");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The presentation helper returned invalid JSON.");
  }
  if (!isSectionPayload(parsed)) {
    throw new Error("The presentation helper returned an unexpected section payload.");
  }
  return parsed;
}

function parseIngestResponse(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) throw new Error("The presentation helper returned no ingest payload.");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The presentation helper returned invalid JSON.");
  }
  if (!isIngestPayload(parsed)) {
    throw new Error("The presentation helper returned an unexpected ingest payload.");
  }
  return parsed;
}

function livePlanFingerprint(liveLimits) {
  if (!liveLimits || typeof liveLimits !== "object") return null;
  const parts = [];
  for (const id of Object.keys(liveLimits).sort()) {
    const rep = liveLimits[id]?.report;
    if (!rep || rep.status !== "ok") continue;
    if (Array.isArray(rep.accounts) && rep.accounts.length > 0) {
      for (const a of rep.accounts) {
        const wSig = (a.windows ?? []).map((w) => `${w.id}:${Math.round((w.percent ?? 0) * 10)}:${w.resetsAt ?? 0}`).join(",");
        parts.push(`${id}/${a.email || a.id}:${a.observedAt ?? 0}:${wSig}`);
      }
    } else {
      const wSig = (rep.windows ?? []).map((w) => `${w.id}:${Math.round((w.percent ?? 0) * 10)}:${w.resetsAt ?? 0}`).join(",");
      parts.push(`${id}/${rep.account || ""}:${rep.observedAt ?? 0}:${wSig}`);
    }
  }
  return parts.join("|");
}

export function presentationKey(snapshot, options = {}) {
  return JSON.stringify({
    generatedAt: snapshot?.generatedAt ?? null,
    lastScanAt: snapshot?.lastScanAt ?? null,
    config: snapshot?.config ?? null,
    filters: options.filters ?? {},
    remoteRevision: options.remoteRevision ?? 0,
    period: options.period ?? "all",
    year: options.year ?? null,
    heatmapMode: options.heatmapMode ?? "daily",
    modelMetric: options.modelMetric ?? "tokens",
    modelMachine: options.modelMachine ?? "all",
    planMachine: options.planMachine ?? "all",
    planRevision: options.planRevision ?? 0,
    livePlanStamp: livePlanFingerprint(options.liveLimits),
    projectMachine: options.projectMachine ?? "all",
    projectPeriod: options.projectPeriod ?? "all",
    projectMetric: options.projectMetric ?? "tokens",
    projectAgent: options.projectAgent ?? "all",
    project: options.project ?? null,
    agentMachine: options.agentMachine ?? "all",
    agentPeriod: options.agentPeriod ?? "all",
    agentMetric: options.agentMetric ?? "tokens",
    agentProject: options.agentProject ?? "all",
    agent: options.agent ?? null,
    selectedDay: options.selectedDay ?? null,
    today: options.today ?? null,
  });
}

function sameOptions(left, right) {
  return JSON.stringify(left ?? {}) === JSON.stringify(right ?? {});
}

function sourceKey(source, index) {
  return String(source?.id || source?.adapter || `source-${index}`);
}

function rootsText(source) {
  return Array.isArray(source?.roots) ? source.roots.join(", ") : "";
}

function splitRoots(text) {
  return String(text ?? "").split(/[\n,]+/).map((root) => root.trim()).filter(Boolean);
}

function sourceLabel(value, config) {
  const source = (config.sources ?? []).find((item) => item?.adapter === value || item?.id === value);
  return source?.label || (value === "unknown" ? "Unknown source" : value);
}

function warningText(warning) {
  if (warning === null || warning === undefined) return "";
  if (typeof warning === "string") return warning;
  if (typeof warning === "object") return String(warning.message ?? warning.text ?? warning.error ?? "");
  return String(warning);
}

function sourceStatEntry(snapshot, source) {
  const map = snapshot?.sourceStats;
  if (!map || typeof map !== "object" || Array.isArray(map) || !source?.id) return null;
  const entry = map[source.id];
  if (entry === undefined || entry === null) return null;
  if (typeof entry === "string") return { status: entry, stats: null, error: null };
  if (typeof entry !== "object") return null;
  return {
    status: String(entry.status ?? entry.state ?? ""),
    stats: entry.stats && typeof entry.stats === "object" ? entry.stats : entry,
    error: entry.error ?? entry.message ?? null,
  };
}

function sourceStatusColor(status, c) {
  if (status === "ok") return c.done;
  if (status === "error" || status === "missing") return c.destructive;
  if (status === "empty") return c.accent;
  return c.dim;
}

function sourceStatusLabel(status, lang = "en") {
  if (lang === "zh") {
    if (status === "ok") return "正常";
    if (status === "disabled") return "已禁用";
    if (status === "empty") return "暂无文件";
    if (status === "error") return "错误";
    if (status === "missing") return "路径不存在";
    if (status === "enabled") return "已启用";
    return "未知";
  }
  if (!status) return "unknown";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function statCount(value) {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  return Number.isFinite(number) ? formatInt(number) : "—";
}

function statBytes(value) {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  return Number.isFinite(number) ? formatBytes(number) : "—";
}

function sourceStatsText(entry, lang = "en") {
  const stats = entry?.stats;
  if (!stats || typeof stats !== "object") return "";
  const parts = [];
  if (stats.files !== undefined) {
    parts.push(lang === "zh" ? `${statCount(stats.files)} 个文件` : `${statCount(stats.files)} files`);
  }
  if (stats.filesRead !== undefined) {
    parts.push(lang === "zh" ? `读取 ${statCount(stats.filesRead)}` : `${statCount(stats.filesRead)} read`);
  }
  if (stats.errors) {
    parts.push(lang === "zh" ? `${statCount(stats.errors)} 个错误` : `${statCount(stats.errors)} errors`);
  }
  if (stats.bytesRead) parts.push(statBytes(stats.bytesRead));
  if (entry.error) parts.push(sanitizeError(entry.error));
  return parts.join(" · ");
}

function isDarkTheme(t) {
  const match = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(String(t?.background ?? ""));
  if (!match) return true;
  const number = Number.parseInt(match[1], 16);
  const red = (number >> 16) & 255;
  const green = (number >> 8) & 255;
  const blue = number & 255;
  return (0.2126 * red) + (0.7152 * green) + (0.0722 * blue) < 128;
}

function heatColor(level, palette, dark) {
  if (level <= 0) return null;
  const set = HEAT_COLORS[palette] ?? HEAT_COLORS.blue;
  return (dark ? set.dark : set.light)[Math.min(3, level - 1)];
}

function changeColor(change, c) {
  if (change?.kind === "up") return c.done;
  if (change?.kind === "down") return c.destructive;
  if (change?.kind === "new") return c.accent;
  return c.dim;
}

function allLabelFor(field, lang = "en") {
  const s = tr(lang);
  if (field === "source") return s("allAgents");
  if (field === "provider") return s("allProviders");
  if (field === "model") return s("allModels");
  return s("allProjects");
}

function facetLabel(field, value, config, lang = "en") {
  const s = tr(lang);
  if (field === "source") return agentDisplayName(value, lang);
  if (field === "provider") return value === "unknown" ? s("unknownProvider") : value;
  if (field === "model") return value === "unknown" ? s("unknownModel") : modelDisplayName(value, lang);
  return value === "unknown" ? s("unknownProject") : projectName(value);
}

function buildFacetOptions(field, facet, config, lang = "en") {
  const s = tr(lang);
  const stats = facet?.stats ?? [];
  const options = stats.map((stat) => ({
    value: stat.value,
    label: facetLabel(field, stat.value, config, lang),
    detail: field === "project" && stat.value !== "unknown" ? stat.value : "",
    meta: formatCompact(stat.tokens, lang),
    tokens: stat.tokens,
    tooltip: `${formatTooltipNumber(stat.tokens, lang)} ${s("unitTokens")} · ${formatTooltipNumber(stat.sessions, lang)} ${s("unitSessions")}`,
  }));
  const seen = new Set(options.map((option) => option.value));
  if (field === "source") {
    for (const source of config.sources ?? []) {
      const value = String(source?.adapter || source?.id || "");
      if (!value || seen.has(value)) continue;
      options.push({
        value,
        label: source.label || value,
        detail: source.adapter ? `adapter ${source.adapter}` : "",
        meta: "0",
        tokens: 0,
        tooltip: `0 ${s("unitTokens")}`,
      });
      seen.add(value);
    }
  }
  options.sort((left, right) => right.tokens - left.tokens || left.label.localeCompare(right.label));
  const total = facet?.total ?? 0;
  const truncated = Boolean(facet?.truncated) || options.length > MAX_FACET_OPTIONS;
  const visible = options.slice(0, MAX_FACET_OPTIONS);
  return {
    truncated,
    total,
    options: [
      { value: "all", label: allLabelFor(field, lang), detail: "", meta: formatCompact(total, lang), tokens: total, tooltip: `${formatTooltipNumber(total, lang)} ${s("unitTokens")}` },
      ...visible,
    ],
  };
}

function selectedFacet(facet, value, field, config, lang = "en") {
  if (value === "all") return { value: "all", label: allLabelFor(field, lang) };
  const found = (facet?.stats ?? []).find((stat) => stat.value === value);
  return { value, label: facetLabel(field, found?.value ?? value, config, lang) };
}



function preferenceRow(label, control, c) {
  return h_flex().w_full().flex_wrap().gap(G.md).items_center().justify_between()
    .child(fieldLabel(label, c))
    .child(control);
}

export default class StatsController {
  init(initProps, cx) {
    const p = initProps ?? props();
    this.toolbarMode = p?.mode === "toolbar";
    this.closed = false;
    // The toolbar is a button, not a dashboard copy: no runtime read, collector,
    // command loop, timer or editor state belongs to it.
    if (this.toolbarMode) return;

    this.snapshot = null;
    this.loading = false;
    this.error = null;
    this.width = 960;
    this.filters = { source: "all", provider: "all", model: "all" };
    this.machineFilter = "all";
    // Each foldable analytical section keeps its own independent machine scope.
    this.projectMachineFilter = "all";
    this.agentMachineFilter = "all";
    this.modelMachineFilter = "all";
    this.planAccount = null;
    this.planSummaryTab = "current";
    this.plan7dIndex = null;
    this.planCycleMenuOpen = false;
    this.planManualBusy = false;
    this.planRevision = 0;
    this.remote = new Map();
    this.remoteRevision = 0;
    this.remoteDisabled = [];
    this.remoteWarnings = [];
    this.remoteSettingsGeneration = 0;
    this.remoteMachineChanges = new Map();
    this.remoteRequest = 0;
    this.remoteAppliedRequest = 0;
    this.bundlePromise = null;
    this.period = "all";
    this.year = Number(this.today().slice(0, 4));
    this.heatmapMode = "daily";
    this.hoveredHeatCell = null;
    this.modelMetric = "tokens";
    this.leaderboardPage = 0;
    this.leaderboardSort = "default";
    this.projectPeriod = "all";
    this.projectMetric = "tokens";
    this.projectAgentFilter = "all";
    this.project = null;
    this.projectsPage = 0;
    this.projectDetailView = "overview";
    this.projectAgentsPage = 0;
    this.projectModelsPage = 0;
    this.projectSessionAgent = "all";
    this.projectSessionsPage = 0;
    this.agentPeriod = "all";
    this.agentMetric = "tokens";
    this.agentProjectFilter = "all";
    this.agent = null;
    this.agentsPage = 0;
    this.agentDetailView = "overview";
    this.agentProjectsPage = 0;
    this.agentModelsPage = 0;
    this.agentSessionsPage = 0;
    this.agentSessionProject = "all";
    this.selectedDay = this.today();
    this.showSettings = p?.view === "settings" || p?.mode === "settings";
    // "providers" and "api" were the two tabs merged into "subscriptions".
    const section = p?.section === "providers" || p?.section === "api" ? "subscriptions" : p?.section;
    this.settingsSection = ["general", "subscriptions", "sync", "advanced"].includes(section) ? section : "general";
    this.seenNavSeq = shared(KEY_NAV)?.seq ?? 0;
    this.seenSyncAt = syncStatusState()?.at ?? 0;
    this.providerCatalog = providersFor(p);
    this.apiPopover = null;
    this.apiDraft = null;
    // Settings → Subscriptions reordering: the row/block under the pointer,
    // and the drag in progress ({ list, id, ids, start, bounds }).
    this.subHover = null;
    this.subDrag = null;
    this.providerKeys = new Map(this.providers.filter(isApiQuota).map((p) => [p.id, this.apiKeyField(p.accountName)]));
    this.agyAccounts = null;
    this.agyAccountsLoading = false;
    this.agyAccountError = null;
    this.limitsAct = limitViewActions({
      prefs: () => effectivePrefs(savedPrefs(), props()),
      providers: this.providers,
      onAgyActionResult: (outcome, later) => {
        if (this.closed) return;
        if (!outcome?.ok) {
          this.agyAccountError = outcome?.error ?? null;
        } else {
          this.agyAccountError = null;
          if (outcome.res?.accounts) {
            this.agyAccounts = {
              ...(this.agyAccounts ?? {}),
              ok: true,
              canSwitch: outcome.res.canSwitch ?? this.agyAccounts?.canSwitch ?? true,
              activeAccountId: outcome.res.activeAccountId ?? null,
              uncollectedLogin: outcome.res.uncollectedLogin ?? null,
              accounts: outcome.res.accounts,
            };
          } else {
            this.loadAgyAccounts(later, true);
          }
        }
      },
    });
    this.syncConfig = null;
    this.syncInputs = null;
    this.syncBusy = false;
    this.syncLoading = false;
    this.syncSavedNote = null;
    this.openFilter = null;
    this.openOptions = null;
    this.configDraft = null;
    this.configText = "";
    this.configDirty = false;
    this.editorDirty = false;
    this.rootsDirty = false;
    this.refreshDirty = false;
    this.saving = false;
    this.exporting = false;
    this.exportTask = null;
    this.saveError = null;
    this.saveMessage = null;
    this.syncingInputs = false;
    this.syncingEditor = false;
    this.sourceInputs = new Map();
    this.refreshInput = null;
    this.configEditor = null;
    this.settingsTask = null;
    this.settingsQueued = false;
    this.timer = null;
    this.timerSeconds = null;
    this.commandTask = null;
    this.runtimeTask = null;
    this.runtimeReady = false;
    this.runtimeError = null;
    this.nodeBinary = null;
    this.dashboard = null;
    this.dashboardKey = null;
    // Per-section progressive state: each dashboard section computes, caches,
    // and renders as soon as its own payload resolves, without waiting for the
    // other sections or background ingestion.
    this.dashboardCache = new Map();
    this.dashboardPending = null;
    this.dashboardError = null;
    this.dashboardTimer = null;
    this.dashboardTask = null;
    this.dataRevision = 0;
    this.configRevision = 0;
    this.ledgerVersion = null;
    this.sectionData = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, null]));
    this.sectionKeys = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, null]));
    this.sectionPending = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, null]));
    this.sectionErrors = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, null]));
    this.sectionTasks = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, null]));
    this.sectionTimers = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, null]));
    this.sectionWatchdogs = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, null]));
    this.sectionQueued = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, false]));
    this.sectionGenerations = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, 0]));
    this.sectionCache = Object.fromEntries(DASHBOARD_SECTIONS.map((sec) => [sec, new Map()]));
    this.pendingRowWave = null;
    this.progressTimer = null;
    this.scanContinueTimer = null;
    this.scanProgress = null;
    this.progressTask = null;
    this.progressGeneration = 0;
    this.activityTask = null;
    this.activityGeneration = 0;
    this.dashboardQueued = false;
    this.dashboardGeneration = 0;
    this.dashboardWatchdog = null;
    this.refreshWatchdog = null;
    this.saveWatchdog = null;
    this.years = [Number(this.today().slice(0, 4))];
    this.scrollHandle = checking() ? null : ScrollHandle.new();
    this.sectionIndices = new Map();
    this.scrollTimer = null;

    this.resolveRuntime(cx);
    if (checking()) return;
    this.commandTask = cx.spawn(async (commandCx) => {
      for (;;) {
        let command;
        try {
          command = await nextCommand();
        } catch {
          break;
        }
        const name = String(command).replace(/^(?:usage-monitor|stats|insights)\./, "");
        if (name === "refresh") this.refresh(commandCx);
        else if (name === "settings") this.openSettings(commandCx);
        else if (name === "dashboard") {
          this.setSettingsView(false);
          commandCx.notify();
        } else if (name.startsWith("period.")) {
          this.setPeriod(name.slice("period.".length), commandCx);
          commandCx.notify();
        } else if (name === "year.prev" || name === "year.next") {
          this.setYear(name === "year.prev" ? 1 : -1, commandCx);
          commandCx.notify();
        } else if (name.startsWith("heatmap.")) {
          const mode = name.slice("heatmap.".length);
          if (["daily", "weekly", "cumulative"].includes(mode)) {
            this.heatmapMode = mode;
            this.scheduleSections(["stats"], commandCx, { force: true });
            commandCx.notify();
          }
        } else if (name.startsWith("model-metric.")) {
          const metric = name.slice("model-metric.".length);
          if (MODEL_METRICS.includes(metric)) {
            this.modelMetric = metric;
            this.scheduleSections(["models"], commandCx, { force: true });
            commandCx.notify();
          }
        } else if (name === "filters.clear") {
          this.filters = { source: "all", provider: "all", model: "all" };
          this.scheduleSections(["models"], commandCx, { force: true });
          commandCx.notify();
        } else if (name.startsWith("plan.account.")) {
          const acc = name.slice("plan.account.".length).trim();
          if (acc) {
            this.planAccount = acc;
            this.plan7dIndex = null;
            this.planCycleMenuOpen = false;
            this.setSettingsView(false);
            this.jumpToSection("section:plans", commandCx);
          }
        } else if (name.startsWith("plan.tab.")) {
          const tab = name.slice("plan.tab.".length).trim();
          if (["current", "avg_actual", "peak_full"].includes(tab)) {
            this.planSummaryTab = tab;
            this.planCycleMenuOpen = false;
            commandCx.notify();
          }
        } else if (name === "plan.cycle.none") {
          this.plan7dIndex = null;
          this.planSummaryTab = "current";
          this.planCycleMenuOpen = false;
          commandCx.notify();
        } else if (name === "plan.cycle.menu.open" || name === "plan.cycle.menu.close") {
          this.planCycleMenuOpen = name.endsWith(".open");
          commandCx.notify();
        } else if (name.startsWith("plan.cycle.")) {
          const idx = Number.parseInt(name.slice("plan.cycle.".length), 10);
          if (Number.isFinite(idx) && idx >= 0) {
            this.plan7dIndex = idx;
            this.planSummaryTab = "current";
            this.planCycleMenuOpen = false;
            commandCx.notify();
          }
        } else if (name.startsWith("jump.")) {
          const targetMap = {
            limits: "section:subscriptions",
            plans: "section:plans",
            overview: "section:stats",
            stats: "section:stats",
            models: "section:models",
            projects: "section:projects",
            agents: "section:agents",
          };
          const foldId = targetMap[name.slice("jump.".length)];
          if (foldId) {
            this.setSettingsView(false);
            this.jumpToSection(foldId, commandCx);
          }
        }
      }
    });
  }

  close() {
    this.closed = true;
    if (this.toolbarMode) return;
    for (const { input, nameInput } of this.providerKeys.values()) {
      input.release();
      nameInput.release();
    }
    this.cancelDashboardWork();
    this.activityGeneration = (this.activityGeneration ?? 0) + 1;
    try { this.activityTask?.cancel(); } catch { /* already gone */ }
    this.activityTask = null;
    this.cancelProgress();
    try { this.timer?.cancel(); } catch { /* already gone */ }
    try { this.remoteSettingsTask?.cancel(); } catch { /* already gone */ }
    for (const entry of this.remote?.values() ?? []) {
      try { entry.timer?.cancel(); } catch { /* already gone */ }
      try { entry.task?.cancel(); } catch { /* already gone */ }
    }
    try { this.dashboardTimer?.cancel(); } catch { /* already gone */ }
    try { this.dashboardTask?.cancel(); } catch { /* already gone */ }
    try { this.dashboardWatchdog?.cancel(); } catch { /* already gone */ }
    try { this.refreshWatchdog?.cancel(); } catch { /* already gone */ }
    try { this.progressTimer?.cancel(); } catch { /* already gone */ }
    this.cancelScanContinue();
    try { this.saveWatchdog?.cancel(); } catch { /* already gone */ }
    try { this.scrollTimer?.cancel(); } catch { /* already gone */ }
    this.scrollTimer = null;
    try { this.scrollHandle?.release(); } catch { /* already released */ }
    this.scrollHandle = null;
    try { this.exportTask?.cancel(); } catch { /* already gone */ }
    this.exportTask = null;
    try { this.settingsTask?.cancel(); } catch { /* already gone */ }
    try { this.commandTask?.cancel(); } catch { /* already gone */ }
    try { this.runtimeTask?.cancel(); } catch { /* already gone */ }
    try { this.refreshInput?.release(); } catch { /* already released */ }
    for (const state of this.sourceInputs.values()) {
      try { state.release(); } catch { /* already released */ }
    }
    try { this.configEditor?.release(); } catch { /* already released */ }
    this.refreshInput = null;
    this.configEditor = null;
    this.settingsTask = null;
    this.settingsQueued = false;
    this.sourceInputs = new Map();
  }

  editorOptions() {
    const t = theme();
    const options = {
      language: "json",
      value: this.configText || "{}",
      font_size: 12,
      line_numbers: true,
      folding: false,
      soft_wrap: false,
      syntax: {
        keyword: t.ansi5,
        string: t.ansi2,
        comment: t.dim,
        function: t.ansi4,
        type: t.ansi3,
        number: t.ansi1,
        constant: t.ansi6,
      },
    };
    if (settings()?.font_family) options.font_family = settings().font_family;
    return options;
  }

  // Native editor and source inputs are only needed while Settings is open.
  // The dashboard never constructs or syncs them during a background snapshot.
  ensureSettingsControls() {
    if (!this.snapshot && !this.configDraft) return null;
    const savedConfig = normalizeConfig(this.snapshot?.config ?? {});
    const config = this.configDirty || this.editorDirty ? this.draftConfig(savedConfig) : savedConfig;
    if (!this.configDraft) this.configDraft = deepClone(config);
    if (!this.configText) this.configText = prettyJson(this.configDraft);

    if (!this.configEditor) {
      this.configEditor = EditorState.new(this.editorOptions());
      this.configEditor.on("change", () => {
        if (this.syncingEditor || !this.configEditor) return;
        const value = this.configEditor.value();
        if (!this.editorDirty && value === this.configText) return;
        this.editorDirty = true;
        this.configDirty = true;
        this.saveMessage = null;
      });
      this.configEditor.on("blur", (_event, notifyCx) => {
        this.applyEditorDraft();
        notifyCx.notify();
      });
    }

    if (!this.refreshInput) {
      this.refreshInput = InputState.new({ value: String(config.refreshSeconds) });
      this.refreshInput.on("change", () => {
        if (this.syncingInputs) return;
        this.refreshDirty = true;
        this.configDirty = true;
        this.saveMessage = null;
      });
      this.refreshInput.on("blur", (_event, notifyCx) => notifyCx.notify());
      this.refreshInput.on("submit", (_event, submitCx) => this.saveConfig(submitCx));
    }
    return config;
  }

  syncSettingsControls() {
    if (!this.showSettings) return;
    const config = this.ensureSettingsControls();
    if (!config) return;
    if (!this.configDirty && !this.editorDirty) this.setEditorText(this.configText || prettyJson(config));
    this.ensureSourceInputs(config);
    if (!this.rootsDirty) this.syncSourceInputs(config);
    if (!this.refreshDirty) this.syncRefreshInput(config);
  }

  scheduleSettingsSync(cx) {
    if (!this.showSettings) return;
    if (this.settingsTask) {
      this.settingsQueued = true;
      return;
    }
    let task = null;
    task = cx.spawn(async (syncCx) => {
      try {
        if (this.showSettings) this.syncSettingsControls();
      } catch (error) {
        this.saveError = sanitizeError(error);
      } finally {
        if (this.settingsTask === task) this.settingsTask = null;
        if (this.showSettings && this.settingsQueued) {
          this.settingsQueued = false;
          this.scheduleSettingsSync(syncCx);
        }
        syncCx.notify();
      }
    });
    this.settingsTask = task;
  }

  busy() {
    return this.loading || this.saving;
  }

  exportReady() {
    // Stay enabled whenever a dashboard is loaded so switching tabs, filters,
    // or selections never flickers the Export button into a brief disabled state.
    return !this.closed && Boolean(this.dashboard) && Boolean(this.nodeBinary) && !this.exporting && !this.saving;
  }

  resolveRuntime(cx) {
    if (this.closed || (this.runtimeTask && !this.runtimeReady)) return;
    if (checking()) {
      this.nodeBinary = DEFAULT_NODE;
      this.runtimeReady = true;
      this.loading = false;
      return;
    }
    this.runtimeReady = false;
    this.runtimeError = null;
    this.loading = true;
    this.runtimeTask = cx.spawn(async (runtimeCx) => {
      try {
        const raw = await readTextFile(this.runtimePath());
        if (this.closed) return;
        const configured = parseRuntimeNode(raw);
        if (configured) {
          this.nodeBinary = configured;
        } else {
          const detected = await detectNodeBinary({
            homeDir: home(),
            readdir,
            exists,
            exec,
          });
          if (this.closed) return;
          this.nodeBinary = detected;
        }
      } catch (error) {
        if (this.closed) return;
        this.nodeBinary = null;
        this.runtimeError = `Usage Monitor runtime configuration failed at ${this.runtimePath()}: ${sanitizeError(error)}`;
        this.error = this.runtimeError;
      } finally {
        if (!this.closed) {
          this.runtimeReady = true;
          this.runtimeTask = null;
          this.loading = false;
        }
      }
      if (this.closed) return;
      if (this.nodeBinary) {
        // Render cached/existing ledger sections progressively right away
        // while incremental local ingestion runs in the background.
        this.scheduleAllSections(runtimeCx, { force: true });
        this.refresh(runtimeCx, { forceSections: false });
        this.schedule(runtimeCx);
      }
      runtimeCx.notify();
    });
    cx.notify();
  }

  runtimePath() {
    return `${appHome()}/${RUNTIME_FILE}`;
  }

  presenterPath() {
    return `${appHome()}/${PRESENTER_FILE}`;
  }

  storePath() {
    return `${appHome()}/data/usage-monitor/stats.json`;
  }

  schedule(cx) {
    const seconds = clampRefreshSeconds(this.snapshot?.config?.refreshSeconds ?? 60);
    if (this.timer && this.timerSeconds === seconds) return;
    try { this.timer?.cancel(); } catch { /* already gone */ }
    this.timerSeconds = seconds;
    this.timer = cx.timer.every(seconds * 1000, (timerCx) => {
      this.refresh(timerCx, { forceSections: false });
      this.syncRemotes(timerCx);
    });
  }

  machinesDir(timeZone) {
    return `${appHome()}/data/usage-monitor/machines/${timeZoneStoreKey(timeZone)}`;
  }

  remoteSettingsPath() {
    return `${appHome()}/data/usage-monitor/remote.json`;
  }

  async writeRemoteFile(file, text, kind = "data") {
    const temp = `${file}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      await writeFile(temp, text);
      // Herdr's fs module has no rename. Pass only the paths to local Node.
      const result = await exec(this.nodeBinary, [
        this.presenterPath(), "publish-remote", temp, file, kind,
      ]);
      if (result.code !== 0) throw new Error(resultError(result));
      return result.stdout;
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }

  remoteView(name) {
    const entry = this.remote?.get(name);
    return { syncing: Boolean(entry?.task), error: entry?.error ?? null, scan: entry?.scan ?? null };
  }

  // The bundle is built by the local Node helper (QuickJS has no gzip/sha)
  // once per view and shared by every machine sync.
  loadBundle() {
    if (!this.bundlePromise) {
      const pending = exec(this.nodeBinary, [this.presenterPath(), "bundle"]).then((result) => {
        if (result.code !== 0) throw new Error(resultError(result));
        const bundle = JSON.parse(result.stdout);
        if (typeof bundle?.hash !== "string" || typeof bundle?.payload !== "string") {
          throw new Error("The presentation helper returned no worker bundle.");
        }
        return bundle;
      });
      pending.catch(() => { if (this.bundlePromise === pending) this.bundlePromise = null; });
      this.bundlePromise = pending;
    }
    return this.bundlePromise;
  }

  refreshAll(cx) {
    this.refresh(cx, { forceSections: true });
    this.syncRemotes(cx);
  }

  syncRemotes(cx) {
    // Wait for the first presenter payload: it carries the disabled list.
    if (!this.remoteTimeZone || this.closed || this.toolbarMode || !this.nodeBinary || this.runtimeError) return;
    const disabled = new Set(this.remoteDisabled ?? []);
    for (const machine of machines() ?? []) {
      if (!machine?.name || machine.layout === "loading" || disabled.has(machine.name)) continue;
      this.syncMachine(cx, machine.name, machine.layout === "unavailable");
    }
  }

  syncMachine(cx, name, offline) {
    const timeZone = this.remoteTimeZone;
    const key = JSON.stringify([name, timeZone]);
    let entry = this.remote.get(name);
    if (!entry) {
      entry = { task: null, timer: null, error: null, scan: null, progress: null, stalls: 0 };
      this.remote.set(name, entry);
    }
    if (entry.task || this.closed) return;
    try { entry.timer?.cancel(); } catch { /* already gone */ }
    entry.timer = null;
    let task = null;
    task = cx.spawn(async (syncCx) => {
      let envelope = null;
      let failure = null;
      try {
        let pending = remoteInflight.get(key);
        if (!pending) {
          pending = this.fetchMachine(name, offline, timeZone).finally(() => remoteInflight.delete(key));
          remoteInflight.set(key, pending);
        }
        envelope = await pending;
      } catch (error) {
        failure = error;
      } finally {
        if (entry.task === task) entry.task = null;
      }
      if (this.closed || this.remote.get(name) !== entry) return;
      entry.error = failure ? sanitizeError(failure) : null;
      if (envelope) {
        entry.scan = envelope.scan;
        const progress = JSON.stringify([envelope.scan?.processed, envelope.scan?.total, envelope.scan?.live?.decodedBytes]);
        entry.stalls = progress === entry.progress ? entry.stalls + 1 : 0;
        entry.progress = progress;
      }
      this.remoteRevision = (this.remoteRevision ?? 0) + 1;
      this.scheduleSections(ROW_SECTIONS, syncCx, { force: true });
      const delay = envelope ? REMOTE_CONTINUE_MS[envelope.scan?.status] : undefined;
      if (delay && entry.stalls < REMOTE_MAX_STALLS && !(this.remoteDisabled ?? []).includes(name)) {
        entry.timer = syncCx.timer.after(delay, (timerCx) => {
          entry.timer = null;
          if (this.remote.get(name) !== entry || (this.remoteDisabled ?? []).includes(name)) return;
          this.syncMachine(timerCx, name, false);
        });
      }
      syncCx.notify();
    });
    entry.task = task;
    cx.notify();
  }

  // Only aggregated rows are written, beside the store, for the presenter to
  // merge. A failed attempt keeps the last rows file and records the error.
  async fetchMachine(name, offline, timeZone) {
    const dir = this.machinesDir(timeZone);
    const stem = machineFileStem(name);
    const attemptedAt = new Date().toISOString();
    await mkdir(dir, { recursive: true });
    try {
      if (offline) throw new Error("The machine is offline.");
      const { envelope } = await syncMachine({
        exec: (command, args, options) => exec(command, args, { ...options, on: name }),
        bundle: () => this.loadBundle(),
        timeZone,
      });
      await this.writeRemoteFile(`${dir}/${stem}.rows.json`, rowsFileText({ machine: name, envelope, fetchedAt: attemptedAt }));
      await this.writeRemoteFile(`${dir}/${stem}.state.json`, stateFileText({ machine: name, attemptedAt, error: null }));
      return envelope;
    } catch (error) {
      await this.writeRemoteFile(`${dir}/${stem}.state.json`, stateFileText({ machine: name, attemptedAt, error: sanitizeError(error) }));
      throw error;
    }
  }

  setMachineEnabled(name, enabled, cx) {
    const current = new Set(this.remoteDisabled ?? []);
    if (enabled) current.delete(name);
    else current.add(name);
    this.remoteDisabled = [...current].sort();
    this.remoteMachineChanges.set(name, { name, enabled, order: ++remoteSettingsOrder });
    this.remoteSettingsGeneration += 1;
    this.remoteRevision += 1;
    if (!enabled) {
      const entry = this.remote?.get(name);
      try { entry?.timer?.cancel(); } catch { /* already gone */ }
      if (entry) entry.timer = null;
    }
    if (this.remoteSettingsTask) return;
    this.remoteSettingsTask = cx.spawn(async (writeCx) => {
      // A write that has reached the filesystem cannot be canceled. Let it
      // finish before saving the latest requested list.
      while (!this.closed) {
        const generation = this.remoteSettingsGeneration;
        const changes = [...this.remoteMachineChanges.values()];
        let savedDisabled;
        let failure = null;
        try {
          await mkdir(`${appHome()}/data/usage-monitor`, { recursive: true });
          const staged = JSON.stringify({ writer: remoteSettingsWriter, changes });
          savedDisabled = JSON.parse(await this.writeRemoteFile(this.remoteSettingsPath(), staged, "settings"));
          for (const change of changes) {
            if (this.remoteMachineChanges.get(change.name) === change) this.remoteMachineChanges.delete(change.name);
          }
        } catch (error) {
          failure = error;
        }
        if (this.closed) return;
        if (generation !== this.remoteSettingsGeneration) continue;
        if (failure) this.saveError = sanitizeError(failure);
        else this.remoteDisabled = savedDisabled;
        this.remoteSettingsTask = null;
        // Invalidate results from requests that began while the write was pending.
        this.remoteSettingsGeneration += 1;
        this.remoteRevision += 1;
        this.scheduleSections(ROW_SECTIONS, writeCx, { force: true });
        this.syncRemotes(writeCx);
        writeCx.notify();
        return;
      }
    });
  }

  dashboardOptions() {
    const machine = this.machineFilter ?? "all";
    const options = {
      filters: machine === "all" ? this.filters : { ...this.filters, machine },
      period: this.period,
      year: this.year,
      heatmapMode: this.heatmapMode,
      modelMetric: this.modelMetric,
      modelMachine: this.modelMachineFilter ?? "all",
      planMachine: "all",
      planRevision: this.planRevision ?? 0,
      liveLimits: this.livePlanLimits(),
      projectMachine: this.projectMachineFilter ?? "all",
      projectPeriod: this.projectPeriod,
      projectMetric: this.projectMetric,
      projectAgent: this.projectAgentFilter,
      project: this.project,
      agentMachine: this.agentMachineFilter ?? "all",
      agentPeriod: this.agentPeriod,
      agentMetric: this.agentMetric,
      agentProject: this.agentProjectFilter,
      agent: this.agent,
      selectedDay: this.selectedDay,
      today: this.today(),
    };
    if (this.remoteRevision) options.remoteRevision = this.remoteRevision;
    return options;
  }

  // Analytics run in the Node presentation helper. QuickJS only stores the
  // compact result and renders it; no derivation runs in a render frame.
  progressPath() {
    return `${this.storePath()}.progress.json`;
  }

  // The collector writes a small progress file while scanning. Poll it only
  // while a refresh is in flight so the loading card can name the live file.
  armProgress(cx) {
    this.cancelProgress();
    // Self-terminating: if a refresh continuation is interrupted before its
    // finally runs, the poll must not leak into a permanent notify loop.
    let ticks = 0;
    const generation = this.progressGeneration;
    this.progressTimer = cx.timer.every(500, (timerCx) => {
      ticks += 1;
      if (!this.loading || ticks > 240) {
        this.cancelProgress();
        return;
      }
      if (this.progressTask) return;
      this.progressTask = timerCx.spawn(async (progressCx) => {
        let next = null;
        try {
          const parsed = JSON.parse(await readTextFile(this.progressPath()));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            // Merge only allowlisted display metadata into the last foreground
            // view: a mid-file stream update must not drop discovery counters.
            const merged = { ...(this.scanProgress ?? {}) };
            let useful = false;
            for (const key of ["processed", "total", "filesRead", "bytesRead", "bytes", "decodedBytes"]) {
              const value = Number(parsed[key]);
              if (Number.isFinite(value) && value >= 0) {
                merged[key === "bytes" ? "decodedBytes" : key] = Math.floor(value);
                useful = true;
              }
            }
            if (typeof parsed.file === "string") {
              merged.file = parsed.file;
              useful = true;
            }
            if (typeof parsed.phase === "string") {
              merged.phase = parsed.phase;
              useful = true;
            }
            if (useful) next = merged;
          }
        } catch { /* the progress file is best-effort */ }
        if (generation !== this.progressGeneration || !this.loading) return;
        this.progressTask = null;
        const changed = (next?.processed ?? null) !== (this.scanProgress?.processed ?? null)
          || (next?.file ?? null) !== (this.scanProgress?.file ?? null)
          || (next?.decodedBytes ?? null) !== (this.scanProgress?.decodedBytes ?? null)
          || (next?.phase ?? null) !== (this.scanProgress?.phase ?? null);
        this.scanProgress = next;
        if (changed) progressCx.notify();
      });
    });
  }

  cancelProgress() {
    this.progressGeneration = (this.progressGeneration ?? 0) + 1;
    try { this.progressTimer?.cancel(); } catch { /* already gone */ }
    try { this.progressTask?.cancel(); } catch { /* already gone */ }
    this.progressTimer = null;
    this.progressTask = null;
    this.scanProgress = null;
  }

  // A bounded collector slice returns committed data with an explicit scan
  // state. Continue automatically while work remains; the next request
  // coalesces with any in-flight pane through the store lock.
  cancelScanContinue() {
    try { this.scanContinueTimer?.cancel(); } catch { /* already gone */ }
    this.scanContinueTimer = null;
  }

  scheduleScanContinue(cx) {
    const scan = this.snapshot?.scan;
    if (!scan || this.closed) {
      this.cancelScanContinue();
      return;
    }
    const delay = scan.status === "partial" ? 250
      : scan.status === "running" || scan.status === "starting" ? 900
        : scan.status === "reconfiguring" ? 500
          : null;
    if (delay === null) {
      this.cancelScanContinue();
      return;
    }
    if (this.scanContinueTimer) return;
    this.scanContinueTimer = cx.timer.after(delay, (timerCx) => {
      this.scanContinueTimer = null;
      if (this.closed) return;
      // A tick during an in-flight load/save must not be lost: refresh is a
      // no-op while busy, so keep the continuation armed until it can run.
      if (this.busy()) {
        this.scheduleScanContinue(timerCx);
        return;
      }
      this.refresh(timerCx);
    });
  }

  scanStatusLabel(scan) {
    if (!scan || typeof scan !== "object") return "";
    if (scan.status === "reconfiguring") return "Applying configuration…";
    const live = scan.live && typeof scan.live === "object" ? scan.live : null;
    const total = Number(live?.total ?? scan.total) || 0;
    const processed = Number(live?.processed ?? scan.processed) || 0;
    const file = shortFileName(live?.file);
    const decodedBytes = Number(live?.decodedBytes) || 0;
    if (scan.status === "running" || scan.status === "starting") {
      if (live && (file || decodedBytes > 0)) {
        const counts = total > 0
          ? `${formatInt(processed)} of ${formatInt(total)} files`
          : "in the background";
        return [`Indexing ${counts}`, file, decodedBytes > 0 ? `${formatBytes(decodedBytes)} decoded` : null]
          .filter(Boolean).join(" · ") + "…";
      }
      return total > 0
        ? `Indexing ${formatInt(processed)} of ${formatInt(total)} files…`
        : "Indexing in the background…";
    }
    if (scan.status === "partial") {
      return total > 0
        ? `Scanning ${formatInt(processed)} of ${formatInt(total)} files…`
        : "Scanning…";
    }
    return "";
  }

  armWatchdog(kind, cx) {
    const field = kind === "refresh" ? "refreshWatchdog" : "saveWatchdog";
    try { this[field]?.cancel(); } catch { /* already gone */ }
    const generation = this.activityGeneration;
    this[field] = cx.timer.after(ACTIVITY_TIMEOUT_MS, (timerCx) => {
      if (generation !== this.activityGeneration) return;
      this[field] = null;
      this.activityGeneration = (this.activityGeneration ?? 0) + 1;
      try { this.activityTask?.cancel(); } catch { /* already gone */ }
      this.activityTask = null;
      if (kind === "refresh" && this.loading) {
        this.loading = false;
        this.cancelProgress();
        this.error = "Refresh timed out after 35 seconds. Retry to try again.";
        timerCx.notify();
      }
      if (kind === "save" && this.saving) {
        this.saving = false;
        this.saveError = "Saving timed out after 35 seconds. Retry to try again.";
        timerCx.notify();
      }
    });
  }

  cancelWatchdog(kind) {
    const field = kind === "refresh" ? "refreshWatchdog" : "saveWatchdog";
    try { this[field]?.cancel(); } catch { /* already gone */ }
    this[field] = null;
  }

  cancelDashboardWork() {
    this.dashboardGeneration = (this.dashboardGeneration ?? 0) + 1;
    this.dashboardQueued = false;
    this.dashboardPending = null;
    this.pendingRowWave = null;
    try { this.dashboardTimer?.cancel(); } catch { /* already gone */ }
    this.dashboardTimer = null;
    try { this.dashboardTask?.cancel(); } catch { /* already gone */ }
    try { this.dashboardWatchdog?.cancel(); } catch { /* already gone */ }
    this.dashboardTask = null;
    this.dashboardWatchdog = null;
    for (const sec of DASHBOARD_SECTIONS) {
      this.sectionGenerations[sec] = (this.sectionGenerations[sec] ?? 0) + 1;
      this.sectionQueued[sec] = false;
      this.sectionPending[sec] = null;
      try { this.sectionTimers[sec]?.cancel(); } catch { /* already gone */ }
      this.sectionTimers[sec] = null;
      try { this.sectionTasks[sec]?.cancel(); } catch { /* already gone */ }
      this.sectionTasks[sec] = null;
      try { this.sectionWatchdogs[sec]?.cancel(); } catch { /* already gone */ }
      this.sectionWatchdogs[sec] = null;
    }
  }

  rememberSection(sec, key, data) {
    if (!sec || !key || !data) return;
    const cache = this.sectionCache[sec];
    if (!cache) return;
    cache.delete(key);
    cache.set(key, data);
    while (cache.size > SECTION_CACHE_SIZE) {
      cache.delete(cache.keys().next().value);
    }
  }

  sectionOptions(sec) {
    const machine = this.machineFilter ?? "all";
    const today = this.today();
    if (sec === "plans") {
      return {
        planMachine: "all",
        planRevision: this.planRevision ?? 0,
        liveLimits: this.livePlanLimits(),
        today,
      };
    }
    if (sec === "stats") {
      return {
        filters: machine === "all" ? {} : { machine },
        heatmapMode: this.heatmapMode,
        selectedDay: this.selectedDay,
        today,
        ...(this.remoteRevision ? { remoteRevision: this.remoteRevision } : {}),
      };
    }
    if (sec === "models") {
      return {
        filters: machine === "all" ? this.filters : { ...this.filters, machine },
        period: this.period,
        year: this.year,
        modelMetric: this.modelMetric,
        modelMachine: this.modelMachineFilter ?? "all",
        today,
        ...(this.remoteRevision ? { remoteRevision: this.remoteRevision } : {}),
      };
    }
    if (sec === "agents") {
      return {
        agentMachine: this.agentMachineFilter ?? "all",
        agentPeriod: this.agentPeriod,
        agentMetric: this.agentMetric,
        agentProject: this.agentProjectFilter,
        agent: this.agent,
        today,
        ...(this.remoteRevision ? { remoteRevision: this.remoteRevision } : {}),
      };
    }
    if (sec === "projects") {
      return {
        projectMachine: this.projectMachineFilter ?? "all",
        projectPeriod: this.projectPeriod,
        projectMetric: this.projectMetric,
        projectAgent: this.projectAgentFilter,
        project: this.project,
        today,
        ...(this.remoteRevision ? { remoteRevision: this.remoteRevision } : {}),
      };
    }
    return this.dashboardOptions();
  }

  sectionKey(sec, opts = this.sectionOptions(sec)) {
    const base = {
      sec,
      dataRevision: this.dataRevision ?? 0,
      configRevision: this.configRevision ?? 0,
    };
    if (sec === "plans") {
      return JSON.stringify({
        ...base,
        planMachine: opts.planMachine ?? "all",
        planRevision: opts.planRevision ?? 0,
        livePlanStamp: livePlanFingerprint(opts.liveLimits),
      });
    }
    return JSON.stringify({ ...base, ...opts });
  }

  hasAnySectionData() {
    return DASHBOARD_SECTIONS.some((sec) => Boolean(this.sectionData[sec]));
  }

  anySectionPending() {
    return DASHBOARD_SECTIONS.some((sec) => Boolean(this.sectionPending[sec] || this.sectionQueued[sec]));
  }

  rebuildMergedDashboard() {
    const { plans, stats, models, agents, projects } = this.sectionData;
    if (!plans && !stats && !models && !agents && !projects) {
      this.dashboard = null;
      return;
    }
    const config = stats?.config ?? models?.config ?? agents?.config ?? projects?.config ?? plans?.config
      ?? normalizeConfig(this.snapshot?.config ?? {});
    const machines = stats?.machines ?? models?.machines ?? agents?.machines ?? projects?.machines ?? [];
    const years = (stats?.years?.length ? stats.years : null)
      ?? (models?.years?.length ? models.years : null)
      ?? this.years;
    const includeCache = stats?.includeCache ?? models?.includeCache ?? agents?.includeCache
      ?? projects?.includeCache ?? plans?.includeCache ?? (config.includeCache !== false);
    const today = stats?.today ?? models?.today ?? agents?.today ?? projects?.today ?? this.today();
    this.dashboard = {
      ...(stats ?? {}),
      ...(models ?? {}),
      config,
      machines,
      remoteTimeZone: stats?.remoteTimeZone ?? models?.remoteTimeZone ?? agents?.remoteTimeZone ?? projects?.remoteTimeZone ?? null,
      years,
      includeCache,
      today,
      planUsage: plans?.planUsage ?? null,
      agents: agents?.agents ?? null,
      projects: projects?.projects ?? null,
    };
  }

  applySectionData(sec, key, data, payload, cx, remoteRequest) {
    if (payload?.snapshot) {
      if (!this.snapshot) {
        this.snapshot = payload.snapshot;
      } else if (payload.snapshot.stats?.files && !this.snapshot.stats?.files) {
        this.snapshot = { ...this.snapshot, stats: payload.snapshot.stats, sourceStats: payload.snapshot.sourceStats };
      }
      this.applyRemoteContext(payload.snapshot, cx, remoteRequest, !this.remoteSettingsTask);
    }
    if (payload?.zone) this.takeZone(payload.zone);
    if (payload?.ledgerVersion && !this.ledgerVersion) this.ledgerVersion = payload.ledgerVersion;
    this.sectionData[sec] = data;
    this.sectionKeys[sec] = key;
    this.sectionErrors[sec] = null;
    this.rememberSection(sec, key, data);
    if (Array.isArray(data?.years) && data.years.length) {
      this.years = data.years;
      if (!Number.isInteger(this.year) || !this.years.includes(this.year)) {
        this.year = this.years[0] ?? Number(this.today().slice(0, 4));
      }
    }
    this.rebuildMergedDashboard();
    if (!this.configDirty && !this.editorDirty && this.snapshot?.config) {
      const savedConfig = normalizeConfig(this.snapshot.config);
      if (!this.configDraft) {
        this.configDraft = deepClone(savedConfig);
        this.configText = prettyJson(this.configDraft);
      }
    }
  }

  scheduleDashboard(cx, { force = false } = {}) {
    this.scheduleAllSections(cx, { force });
  }

  scheduleAllSections(cx, { force = false } = {}) {
    if (this.closed || checking() || !this.nodeBinary || this.runtimeError || this.remoteSettingsTask) return;
    const unfoldedPlans = !this.sectionFolded(SECTION_FOLD_IDS.plans);
    const unfoldedRows = ROW_SECTIONS.filter((sec) => !this.sectionFolded(SECTION_FOLD_IDS[sec]));

    // Wave 1: run Plans (uses independent plan-cache.v8) and the first unfolded
    // row-based section (typically Stats) in parallel so the first section paints
    // immediately while warming prepare-cache.v8 once for the remaining sections.
    if (unfoldedPlans) this.scheduleSection("plans", cx, { force });
    if (unfoldedRows.length > 0) {
      const [primer, ...rest] = unfoldedRows;
      this.pendingRowWave = rest.length > 0 ? { dataRevision: this.dataRevision, sections: rest, force } : null;
      this.scheduleSection(primer, cx, { force });
    } else {
      this.pendingRowWave = null;
    }
  }

  scheduleSections(sections, cx, { force = false } = {}) {
    if (this.closed || checking() || !this.nodeBinary || this.runtimeError || this.remoteSettingsTask) return;
    for (const sec of sections ?? []) {
      if (!DASHBOARD_SECTIONS.includes(sec)) continue;
      if (this.sectionFolded(SECTION_FOLD_IDS[sec])) continue;
      this.scheduleSection(sec, cx, { force });
    }
  }

  flushPendingRowWave(cx) {
    const wave = this.pendingRowWave;
    if (!wave) return;
    this.pendingRowWave = null;
    if (wave.dataRevision !== this.dataRevision) return;
    for (const sec of wave.sections) {
      if (this.sectionFolded(SECTION_FOLD_IDS[sec])) continue;
      this.scheduleSection(sec, cx, { force: wave.force });
    }
  }

  scheduleSection(sec, cx, { force = false } = {}) {
    if (this.closed || checking() || !this.nodeBinary || this.runtimeError || this.remoteSettingsTask) return;
    const options = this.sectionOptions(sec);
    const key = this.sectionKey(sec, options);
    const cached = this.sectionCache[sec]?.get(key);
    if (cached) {
      this.rememberSection(sec, key, cached);
      this.sectionData[sec] = cached;
      this.sectionKeys[sec] = key;
      this.sectionPending[sec] = null;
      this.sectionErrors[sec] = null;
      this.rebuildMergedDashboard();
      if (ROW_SECTIONS.includes(sec)) this.flushPendingRowWave(cx);
      cx?.notify?.();
      return;
    }
    if (!force && this.sectionData[sec] && this.sectionKeys[sec] === key) {
      if (ROW_SECTIONS.includes(sec)) this.flushPendingRowWave(cx);
      return;
    }
    if (!force && this.sectionPending[sec] === key) return;
    if (this.sectionTasks[sec]) {
      this.sectionQueued[sec] = true;
      this.sectionErrors[sec] = null;
      return;
    }
    try { this.sectionTimers[sec]?.cancel(); } catch { /* already gone */ }
    this.sectionPending[sec] = key;
    this.sectionErrors[sec] = null;
    this.sectionTimers[sec] = cx.timer.after(0, (timerCx) => {
      this.sectionTimers[sec] = null;
      this.prepareSection(sec, timerCx, key);
    });
  }

  prepareSection(sec, cx, key) {
    if (this.closed || !this.nodeBinary || this.runtimeError) return;
    const options = this.sectionOptions(sec);
    if (this.sectionKey(sec, options) !== key) {
      this.scheduleSection(sec, cx, { force: true });
      return;
    }
    const generation = (this.sectionGenerations[sec] ?? 0) + 1;
    this.sectionGenerations[sec] = generation;
    const remoteRequest = ++this.remoteRequest;
    try { this.sectionWatchdogs[sec]?.cancel(); } catch { /* already gone */ }
    this.sectionWatchdogs[sec] = cx.timer.after(ACTIVITY_TIMEOUT_MS, (timerCx) => {
      this.sectionWatchdogs[sec] = null;
      if (generation !== this.sectionGenerations[sec]) return;
      this.sectionGenerations[sec] += 1;
      this.sectionPending[sec] = null;
      this.sectionQueued[sec] = false;
      try { this.sectionTasks[sec]?.cancel(); } catch { /* already gone */ }
      this.sectionTasks[sec] = null;
      this.sectionErrors[sec] = "Preparing this section timed out. Retry to try again.";
      if (ROW_SECTIONS.includes(sec)) this.flushPendingRowWave(timerCx);
      timerCx.notify();
    });
    let task = null;
    task = cx.spawn(async (prepareCx) => {
      try {
        const result = await exec(this.nodeBinary, [
          this.presenterPath(),
          "section",
          "--section",
          sec,
          "--store",
          this.storePath(),
          "--home",
          home(),
          "--options",
          JSON.stringify(options),
        ]);
        if (result.code !== 0) throw new Error(resultError(result));
        const payload = parseSectionResponse(result.stdout);
        if (this.closed || generation !== this.sectionGenerations[sec]) return;
        if (payload.error && !payload.data) throw new Error(payload.error);
        if (!payload.data) throw new Error("The presentation helper returned no section data.");
        if (this.sectionKey(sec) !== key) return;
        this.applySectionData(sec, key, payload.data, payload, prepareCx, remoteRequest);
      } catch (error) {
        if (!this.closed && generation === this.sectionGenerations[sec] && this.sectionKey(sec) === key) {
          this.sectionErrors[sec] = sanitizeError(error);
        }
      } finally {
        if (generation === this.sectionGenerations[sec]) {
          try { this.sectionWatchdogs[sec]?.cancel(); } catch { /* already gone */ }
          this.sectionWatchdogs[sec] = null;
          if (this.sectionPending[sec] === key) this.sectionPending[sec] = null;
          if (this.sectionTasks[sec] === task) this.sectionTasks[sec] = null;
          if (!this.closed) {
            if (ROW_SECTIONS.includes(sec)) this.flushPendingRowWave(prepareCx);
            prepareCx.notify();
            if (this.sectionQueued[sec]) {
              this.sectionQueued[sec] = false;
              this.scheduleSection(sec, prepareCx, { force: true });
            }
          }
        }
      }
    });
    this.sectionTasks[sec] = task;
  }

  refresh(cx, { forceSections = true } = {}) {
    if (this.closed || !this.runtimeReady) return;
    if (this.runtimeError) {
      this.resolveRuntime(cx);
      return;
    }
    if (this.busy()) return;
    this.cancelScanContinue();
    const generation = (this.activityGeneration ?? 0) + 1;
    this.activityGeneration = generation;
    this.loading = true;
    this.error = null;
    cx.notify();
    this.armWatchdog("refresh", cx);
    this.armProgress(cx);
    const presenter = this.presenterPath();
    const store = this.storePath();
    const remoteSettingsGeneration = this.remoteSettingsGeneration;
    const remoteRequest = ++this.remoteRequest;
    this.activityTask = cx.spawn(async (refreshCx) => {
      let payload = null;
      let failure = null;
      try {
        const result = await exec(this.nodeBinary, [
          presenter,
          "ingest",
          "--store",
          store,
          "--home",
          home(),
        ]);
        if (result.code !== 0) throw new Error(resultError(result));
        payload = parseIngestResponse(result.stdout);
      } catch (error) {
        failure = error;
      } finally {
        if (generation === this.activityGeneration) {
          this.activityTask = null;
          this.loading = false;
          this.cancelWatchdog("refresh");
          this.cancelProgress();
          if (failure) {
            this.error = sanitizeError(failure);
            refreshCx.notify();
          }
        }
      }
      if (!payload || this.closed || generation !== this.activityGeneration) return;
      this.error = null;
      try {
        this.applyIngest(payload, refreshCx, { remoteSettingsGeneration, remoteRequest, forceSections });
      } catch (error) {
        this.error = sanitizeError(error);
        refreshCx.notify();
      }
    });
  }

  applyIngest(payload, cx, {
    remoteSettingsGeneration = this.remoteSettingsGeneration,
    remoteRequest = ++this.remoteRequest,
    forceSections = false,
  } = {}) {
    const prevConfigJson = this.snapshot?.config ? JSON.stringify(normalizeConfig(this.snapshot.config)) : null;
    this.takeZone(payload.zone);
    this.snapshot = payload.snapshot;
    const currentRemoteSettings = !this.remoteSettingsTask && remoteSettingsGeneration === this.remoteSettingsGeneration;
    this.applyRemoteContext(payload.snapshot, cx, remoteRequest, currentRemoteSettings);
    const savedConfig = normalizeConfig(payload.snapshot.config);
    if (prevConfigJson !== null && prevConfigJson !== JSON.stringify(savedConfig)) {
      this.configRevision = (this.configRevision ?? 0) + 1;
    }
    if (!this.configDirty && !this.editorDirty) {
      this.configDraft = deepClone(savedConfig);
      this.configText = prettyJson(this.configDraft);
    }
    const versionChanged = Boolean(payload.changed)
      || (this.ledgerVersion !== null && payload.ledgerVersion !== this.ledgerVersion);
    this.ledgerVersion = payload.ledgerVersion ?? this.ledgerVersion;
    this.schedule(cx);
    const missingAnyUnfolded = DASHBOARD_SECTIONS.some(
      (sec) => !this.sectionFolded(SECTION_FOLD_IDS[sec]) && !this.sectionData[sec] && !this.sectionPending[sec],
    );
    if (versionChanged || forceSections) {
      this.dataRevision = (this.dataRevision ?? 0) + 1;
      this.scheduleAllSections(cx, { force: true });
    } else if (missingAnyUnfolded) {
      this.scheduleAllSections(cx, { force: false });
    }
    this.scheduleScanContinue(cx);
    cx.notify();
    if (this.showSettings) this.scheduleSettingsSync(cx);
  }

  exportLimitsSnapshot(prefs) {
    const model = cardModel(limitStates(), nowS(), this.providers, prefs, null);
    if (!model.groups.length) return null;
    const monoIds = new Set(this.providers.filter((p) => p.oneColorGlyph).map((p) => p.id));
    const monoIcons = new Set(this.providers.filter((p) => p.oneColorGlyph && p.icon).map((p) => p.icon));
    return {
      sections: quotaSections(model.groups, prefs).map(({ label, cards }) => ({
        label,
        cards: cards.map((g) => ({
          providerId: g.providerId,
          name: g.name,
          icon: g.icon,
          mono: monoIds.has(g.providerId) || monoIcons.has(g.icon),
          plan: g.plan ?? null,
          active: Boolean(g.active),
          kind: g.kind,
          balance: g.balance ?? null,
          valueLabel: g.valueLabel ?? null,
          status: g.status ?? "",
          failed: Boolean(g.failed),
          dim: Boolean(g.dim),
          age: g.age ?? null,
          today: g.today ?? null,
          week: g.week ?? null,
          rows: (g.rows ?? []).map((r) => ({
            id: r.id,
            long: r.long,
            fill: r.fill,
            tick: r.tick ?? null,
            level: r.level,
            percent: r.percent,
            left: r.left,
            detail: r.detail ?? "",
            hint: r.hint ?? null,
          })),
          ...(Array.isArray(g.accounts) && g.accounts.length > 0 ? {
            accounts: g.accounts.map((a) => ({
              id: a.id,
              label: a.label,
              active: Boolean(a.active),
              cached: Boolean(a.cached),
              status: a.status ?? "",
              failed: Boolean(a.failed),
              dim: Boolean(a.dim),
              rows: (a.rows ?? []).map((r) => ({
                id: r.id,
                long: r.long,
                fill: r.fill,
                tick: r.tick ?? null,
                level: r.level,
                percent: r.percent,
                left: r.left,
                detail: r.detail ?? "",
                hint: r.hint ?? null,
              })),
            })),
          } : {}),
        })),
      })),
    };
  }

  exportHtml(cx) {
    if (!this.exportReady()) return;
    const now = new Date();
    const prefs = effectivePrefs(savedPrefs(), props());
    const lang = prefs.language ?? "en";
    const s = tr(lang);
    const t = theme();
    const c = tokens(t);
    const dark = isDarkTheme(c);
    const foldIds = ["section:subscriptions", "section:plans", "section:stats", "section:models", "section:agents", "section:projects"];
    const folded = foldIds.filter((id) => this.sectionFolded(id));
    const presenter = this.presenterPath();
    const store = this.storePath();
    const nodeBinary = this.nodeBinary;
    const userHome = home();
    const herdrHome = appHome();
    this.exporting = true;
    cx.notify();
    this.exportTask = cx.spawn(async (exportCx) => {
      let failure = null;
      let savedPath = null;
      try {
        const folder = await pickFolder({ prompt: s("exportBtn") });
        if (!folder || this.closed) return;
        const base = String(folder).replace(/[\\/]+$/, "");
        savedPath = `${base}/usage-monitor-${exportStamp(now)}.html`;
        const exportOptions = {
          exportedAt: now.toISOString(),
          limits: this.exportLimitsSnapshot(prefs),
          initial: {
            lang,
            dark,
            includeCache: this.dashboard?.includeCache ?? (this.snapshot?.config?.includeCache !== false),
            folded,
            today: this.dashboard?.today ?? this.today(),
            selectedDay: this.selectedDay,
            period: this.period,
            heatmapMode: this.heatmapMode,
            modelMetric: this.modelMetric,
            filters: { ...this.filters },
            machineFilter: this.machineFilter ?? "all",
            modelMachineFilter: this.modelMachineFilter ?? "all",
            agentMachineFilter: this.agentMachineFilter ?? "all",
            agentPeriod: this.agentPeriod,
            agentMetric: this.agentMetric,
            agentProjectFilter: this.agentProjectFilter,
            agent: this.agent ?? this.dashboard?.agents?.selected ?? null,
            projectMachineFilter: this.projectMachineFilter ?? "all",
            projectPeriod: this.projectPeriod,
            projectMetric: this.projectMetric,
            projectAgentFilter: this.projectAgentFilter,
            project: this.project ?? this.dashboard?.projects?.selected ?? null,
            theme: {
              canvas: c.canvas,
              card: c.card,
              secondary: c.secondary,
              muted: c.muted,
              subtle: c.subtle,
              selected: c.selected,
              popover: c.popover,
              border: c.border,
              text: c.text,
              mutedForeground: c.mutedForeground,
              dim: c.dim,
              accent: c.accent,
              done: c.done,
              warn: t.ansi3 ?? c.accent,
              destructive: c.destructive,
            },
          },
        };
        const result = await exec(nodeBinary, [
          presenter,
          "export-html",
          "--store",
          store,
          "--home",
          userHome,
          "--app-home",
          herdrHome,
          "--out",
          savedPath,
          "--options",
          JSON.stringify(exportOptions),
        ]);
        if (result.code !== 0) throw new Error(resultError(result));
      } catch (error) {
        failure = error;
      } finally {
        if (!this.closed) {
          this.exporting = false;
          this.exportTask = null;
          if (failure) {
            notify({
              title: lang === "zh" ? "导出 Usage Monitor HTML 失败" : "Could not export Usage Monitor HTML",
              body: sanitizeError(failure),
              level: "error",
            });
          } else if (savedPath) {
            notify({
              title: lang === "zh" ? "Usage Monitor HTML 已导出" : "Usage Monitor HTML exported",
              body: savedPath,
              level: "success",
            });
          }
          exportCx.notify();
        }
      }
    });
  }

  applyRemoteContext(snapshot, cx, request, currentSettings) {
    if (request < this.remoteAppliedRequest) return false;
    this.remoteAppliedRequest = request;
    if (currentSettings) {
      if (Array.isArray(snapshot.remoteDisabled)) this.remoteDisabled = snapshot.remoteDisabled;
      this.remoteWarnings = Array.isArray(snapshot.remoteWarnings) ? snapshot.remoteWarnings : [];
    }
    const timeZone = isTimeZoneId(snapshot.remoteTimeZone) ? snapshot.remoteTimeZone : null;
    if ((this.remoteTimeZone ?? null) === timeZone) return true;
    // Old work may finish writing to its own timezone's directory.
    for (const entry of this.remote.values()) {
      try { entry.timer?.cancel(); } catch { /* already gone */ }
    }
    this.remote.clear();
    this.remoteTimeZone = timeZone;
    this.syncRemotes(cx);
    return true;
  }

  applySnapshot(payload, cx, {
    remoteSettingsGeneration = this.remoteSettingsGeneration, remoteRequest = ++this.remoteRequest,
  } = {}) {
    if (!isPresentation(payload)) throw new Error("The presentation helper returned an unexpected dashboard payload.");
    const snapshot = payload.snapshot;
    this.cancelDashboardWork();
    this.takeZone(payload.zone);
    this.snapshot = snapshot;
    const currentRemoteSettings = !this.remoteSettingsTask && remoteSettingsGeneration === this.remoteSettingsGeneration;
    const currentRemoteContext = this.applyRemoteContext(snapshot, cx, remoteRequest, currentRemoteSettings);
    const savedConfig = normalizeConfig(snapshot.config);
    const today = this.today();
    const years = Array.isArray(payload.dashboard?.years) && payload.dashboard.years.length
      ? payload.dashboard.years
      : [Number(today.slice(0, 4))];
    this.years = years;
    if (!Number.isInteger(this.year) || !years.includes(this.year)) this.year = years[0] ?? Number(today.slice(0, 4));
    if (!isDay(this.selectedDay)) this.selectedDay = today;

    this.dataRevision = (this.dataRevision ?? 0) + 1;
    this.configRevision = (this.configRevision ?? 0) + 1;
    for (const sec of DASHBOARD_SECTIONS) this.sectionCache[sec]?.clear();

    // Publish the compact dashboard before editor and input host work so an
    // interruption there can never bring back a permanent Preparing screen.
    const optionsNow = this.dashboardOptions();
    if (currentRemoteSettings && currentRemoteContext && payload.dashboard && sameOptions(payload.options, optionsNow)) {
      const d = payload.dashboard;
      const populated = {
        plans: { config: d.config, includeCache: d.includeCache, planUsage: d.planUsage },
        stats: {
          config: d.config, machines: d.machines, remoteTimeZone: d.remoteTimeZone, years: d.years,
          heatmapMode: d.heatmapMode, includeCache: d.includeCache, today: d.today,
          lifetime: d.lifetime, peak: d.peak, streaks: d.streaks,
          selectedDay: d.selectedDay, selectedTotals: d.selectedTotals,
          selectedTop: d.selectedTop, lifetimeTop: d.lifetimeTop,
          selectedTopAgent: d.selectedTopAgent, lifetimeTopAgent: d.lifetimeTopAgent,
          dayDetails: d.dayDetails, selectedRowCount: d.selectedRowCount, rowCount: d.rowCount,
          heatmap: d.heatmap, overviewQuick: d.overviewQuick,
        },
        models: {
          config: d.config, machines: d.machines, remoteTimeZone: d.remoteTimeZone, years: d.years,
          filters: d.filters, period: d.period, year: d.year, modelMetric: d.modelMetric,
          leaderboardGroup: d.leaderboardGroup, includeCache: d.includeCache, today: d.today,
          range: d.range, totals: d.totals, facets: d.facets, modelSeries: d.modelSeries, leaders: d.leaders,
        },
        agents: {
          config: d.config, machines: d.machines, remoteTimeZone: d.remoteTimeZone,
          includeCache: d.includeCache, today: d.today, agents: d.agents,
        },
        projects: {
          config: d.config, machines: d.machines, remoteTimeZone: d.remoteTimeZone,
          includeCache: d.includeCache, today: d.today, projects: d.projects,
        },
      };
      for (const sec of DASHBOARD_SECTIONS) {
        const sKey = this.sectionKey(sec);
        this.sectionData[sec] = populated[sec];
        this.sectionKeys[sec] = sKey;
        this.sectionErrors[sec] = null;
        this.rememberSection(sec, sKey, populated[sec]);
      }
      this.rebuildMergedDashboard();
      this.dashboardError = payload.error ? sanitizeError(payload.error) : null;
    } else {
      for (const sec of DASHBOARD_SECTIONS) {
        this.sectionData[sec] = null;
        this.sectionKeys[sec] = null;
        this.sectionErrors[sec] = null;
      }
      this.dashboard = null;
      this.dashboardKey = null;
      this.dashboardError = payload.error ? sanitizeError(payload.error) : null;
    }
    this.schedule(cx);
    if (!this.dashboard) this.scheduleAllSections(cx, { force: true });

    if (!this.configDirty && !this.editorDirty) {
      this.configDraft = deepClone(savedConfig);
      this.configText = prettyJson(this.configDraft);
    }

    // Only compact metadata and the prepared dashboard are applied here. The
    // native settings controls are created or synced by a separate Task after
    // this notification, so they can never interrupt the first dashboard frame.
    this.scheduleScanContinue(cx);
    cx.notify();
    if (this.showSettings) this.scheduleSettingsSync(cx);
  }

  draftConfig(fallback) {
    const base = this.configDraft ?? fallback ?? this.snapshot?.config ?? {};
    if (this.editorDirty && this.configEditor) {
      try {
        const parsed = JSON.parse(this.configEditor.value());
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return normalizeConfig(parsed);
      } catch {
        // Invalid JSON keeps the last valid draft alive during background refreshes.
      }
    }
    return normalizeConfig(base);
  }

  setEditorText(text) {
    this.configText = text;
    if (!this.configEditor) return;
    this.syncingEditor = true;
    try {
      this.configEditor.set_value(text);
    } finally {
      this.syncingEditor = false;
    }
  }

  syncRefreshInput(config) {
    if (this.refreshDirty || !this.refreshInput) return;
    this.syncingInputs = true;
    try {
      this.refreshInput.set_value(String(config.refreshSeconds));
    } finally {
      this.syncingInputs = false;
    }
  }

  ensureSourceInputs(config = normalizeConfig(this.snapshot?.config ?? {})) {
    const next = new Map();
    const sources = config.sources ?? [];
    for (let index = 0; index < sources.length; index += 1) {
      const source = sources[index] ?? {};
      const key = sourceKey(source, index);
      let state = this.sourceInputs.get(key);
      if (!state) {
        state = InputState.new({ value: rootsText(source), placeholder: "~/.harness/sessions" });
        state.on("change", () => {
          if (this.syncingInputs) return;
          this.rootsDirty = true;
          this.configDirty = true;
          this.saveMessage = null;
        });
        state.on("blur", (_event, notifyCx) => notifyCx.notify());
        state.on("submit", (_event, submitCx) => this.saveConfig(submitCx));
      }
      next.set(key, state);
    }
    for (const [key, state] of this.sourceInputs) {
      if (next.has(key)) continue;
      try { state.release(); } catch { /* already released */ }
    }
    this.sourceInputs = next;
  }

  syncSourceInputs(config) {
    if (this.rootsDirty) return;
    this.syncingInputs = true;
    try {
      const sources = config.sources ?? [];
      for (let index = 0; index < sources.length; index += 1) {
        const source = sources[index] ?? {};
        const state = this.sourceInputs.get(sourceKey(source, index));
        if (state) state.set_value(rootsText(source));
      }
    } finally {
      this.syncingInputs = false;
    }
  }

  applyEditorDraft() {
    if (!this.editorDirty) return;
    try {
      const parsed = JSON.parse(this.configEditor.value());
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      this.configDraft = parsed;
      const config = normalizeConfig(parsed);
      this.ensureSourceInputs(config);
      this.syncSourceInputs(config);
      this.syncRefreshInput(config);
    } catch {
      // Saving reports the parse error; keep the editor text untouched.
    }
  }

  updateDraft(mutator) {
    let base = this.configDraft;
    if (this.editorDirty) {
      try {
        const parsed = JSON.parse(this.configEditor.value());
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) base = parsed;
      } catch {
        // Keep the last valid draft when the editor is mid-edit or invalid.
      }
    }
    this.configDraft = deepClone(base ?? normalizeConfig(this.snapshot?.config ?? {}));
    mutator(this.configDraft);
    this.configDirty = true;
    this.editorDirty = false;
    this.saveMessage = null;
    this.setEditorText(prettyJson(this.configDraft));
    const config = normalizeConfig(this.configDraft);
    this.ensureSourceInputs(config);
    this.syncSourceInputs(config);
    this.syncRefreshInput(config);
  }

  buildConfigForSave() {
    let config;
    if (this.editorDirty) {
      let parsed;
      try {
        parsed = JSON.parse(this.configEditor.value());
      } catch (error) {
        throw new Error(`Configuration JSON is invalid: ${sanitizeError(error)}`, { cause: error });
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Configuration must be a JSON object.");
      }
      config = parsed;
    } else {
      config = deepClone(this.configDraft ?? normalizeConfig(this.snapshot?.config ?? {}));
    }

    if (!Array.isArray(config.sources)) config.sources = [];
    if (this.rootsDirty || !this.editorDirty) {
      for (let index = 0; index < config.sources.length; index += 1) {
        const source = config.sources[index];
        if (!source || typeof source !== "object") continue;
        const state = this.sourceInputs.get(sourceKey(source, index));
        if (state) source.roots = splitRoots(state.value());
      }
    }

    if (this.refreshDirty || !this.editorDirty) {
      const current = this.refreshInput ? Number(this.refreshInput.value()) : Number(config.refreshSeconds);
      if (Number.isFinite(current)) config.refreshSeconds = clampRefreshSeconds(current);
    }
    config.refreshSeconds = clampRefreshSeconds(config.refreshSeconds);
    if (config.includeCache === undefined) config.includeCache = true;
    return config;
  }

  draftSignature() {
    return JSON.stringify({
      draft: this.configDraft,
      editor: this.configEditor?.value() ?? this.configText,
      roots: Array.from(this.sourceInputs ?? [], ([key, input]) => [key, input.value()]),
      refresh: this.refreshInput?.value(),
    });
  }

  saveConfig(cx) {
    if (this.closed || !this.runtimeReady) return;
    if (this.runtimeError) {
      this.saveError = this.runtimeError;
      cx.notify();
      return;
    }
    if (this.busy()) return;
    let config;
    try {
      config = this.buildConfigForSave();
    } catch (error) {
      this.saveError = sanitizeError(error);
      this.saveMessage = null;
      cx.notify();
      return;
    }
    const generation = (this.activityGeneration ?? 0) + 1;
    this.activityGeneration = generation;
    const draftSignature = this.draftSignature();
    this.saving = true;
    this.saveError = null;
    this.saveMessage = null;
    cx.notify();
    this.armWatchdog("save", cx);
    const presenter = this.presenterPath();
    const store = this.storePath();
    const options = this.dashboardOptions();
    const remoteSettingsGeneration = this.remoteSettingsGeneration;
    const remoteRequest = ++this.remoteRequest;
    this.activityTask = cx.spawn(async (saveCx) => {
      let payload = null;
      let failure = null;
      try {
        const result = await exec(this.nodeBinary, [
          presenter,
          "configure",
          "--store",
          store,
          "--home",
          home(),
          "--config",
          JSON.stringify(config),
          "--options",
          JSON.stringify(options),
        ]);
        if (result.code !== 0) throw new Error(resultError(result));
        payload = parseSnapshot(result.stdout);
      } catch (error) {
        failure = error;
      } finally {
        if (generation === this.activityGeneration) {
          this.activityTask = null;
          this.saving = false;
          this.cancelWatchdog("save");
          if (failure) this.saveError = sanitizeError(failure);
          saveCx.notify();
        }
      }
      if (!payload || generation !== this.activityGeneration) return;
      const draftUnchanged = this.draftSignature() === draftSignature;
      if (draftUnchanged) {
        this.configDirty = false;
        this.editorDirty = false;
        this.rootsDirty = false;
        this.refreshDirty = false;
      } else {
        this.configDirty = true;
      }
      this.error = null;
      this.saveError = null;
      try {
        this.applySnapshot(payload, saveCx, { remoteSettingsGeneration, remoteRequest });
        const s = tr(this.lang());
        this.saveMessage = draftUnchanged ? s("configSaved") : s("configSavedUnsaved");
        if (!checking()) syncSharedStatsSettings().catch(() => {});
      } catch (error) {
        this.saveError = sanitizeError(error);
      }
      saveCx.notify();
    });
  }

  resetConfigDraft(cx) {
    if (!this.snapshot) return;
    const config = normalizeConfig(this.snapshot.config);
    this.configDirty = false;
    this.editorDirty = false;
    this.rootsDirty = false;
    this.refreshDirty = false;
    this.configDraft = deepClone(config);
    this.setEditorText(prettyJson(this.configDraft));
    this.ensureSourceInputs(config);
    this.syncSourceInputs(config);
    this.syncRefreshInput(config);
    this.saveError = null;
    this.saveMessage = tr(this.lang())("configReset");
    cx.notify();
  }

  formatConfigEditor(cx) {
    try {
      const parsed = JSON.parse(this.configEditor.value());
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Configuration must be a JSON object.");
      }
      this.configDraft = parsed;
      this.editorDirty = true;
      this.configDirty = true;
      this.setEditorText(prettyJson(parsed));
      this.applyEditorDraft();
      this.saveError = null;
      this.saveMessage = tr(this.lang())("configFormatted");
    } catch (error) {
      this.saveError = sanitizeError(error);
      this.saveMessage = null;
    }
    cx.notify();
  }

  ensureSyncConfigLoaded(cx) {
    if (checking() || this.syncInputs || this.syncLoading) return;
    this.syncLoading = true;
    cx.spawn(async (later) => {
      const cfg = (await readWebdavSyncConfig()) ?? { enabled: false, url: "", username: "", password: "", machine: "" };
      this.syncLoading = false;
      if (this.closed) return;
      this.syncConfig = cfg;
      const password = InputState.new({ value: cfg.password || "", placeholder: "WebDAV password" });
      password.set_masked(true);
      this.syncInputs = {
        password,
        passwordRevealed: false,
        url: InputState.new({ value: cfg.url || "", placeholder: "https://example.com/webdav/herdr-usage" }),
        username: InputState.new({ value: cfg.username || "", placeholder: "WebDAV username" }),
        machine: InputState.new({ value: cfg.machine || "", placeholder: "e.g. macbook-pro" }),
      };
      later.notify();
    });
  }

  get providers() {
    if (this._frame?.providers) return this._frame.providers;
    return withApiAccounts(this.providerCatalog, shared(KEY_API_ACCOUNTS));
  }

  currentPrefs() {
    if (this._frame?.prefs) return this._frame.prefs;
    return effectivePrefs(savedPrefs(), this._frame ? this._frame.props : props());
  }

  apiKeyField(name = "", adding = false) {
    const input = InputState.new();
    input.set_masked(true);
    const nameInput = InputState.new({ value: name });
    return { input, nameInput, saved: adding ? false : null, adding, editing: adding, revealed: false, busy: false, message: null };
  }

  loadProviderKeys(cx) {
    if (checking()) return;
    const pending = [];
    for (const p of this.providers.filter(isApiQuota)) {
      if (!this.providerKeys.has(p.id)) this.providerKeys.set(p.id, this.apiKeyField(p.accountName));
      const field = this.providerKeys.get(p.id);
      if (field.saved === null && !field.busy && !field.loading) pending.push([p.id, field]);
    }
    if (pending.length === 0) return;
    for (const [, field] of pending) field.loading = true;
    cx.spawn(async (later) => {
      for (const [id, field] of pending) {
        const key = await readSavedProviderKey(id);
        if (this.closed) return;
        field.loading = false;
        if (field.busy || field.saved !== null) continue;
        field.saved = Boolean(key);
        if (key && !field.input.value()) field.input.set_value(key);
      }
      later.notify();
    });
  }

  setProviderKeyVisible(field, visible) {
    if (field.revealed === visible) return;
    field.revealed = visible;
    field.input.set_masked(!visible);
  }

  maskProviderKeys() {
    for (const field of this.providerKeys.values()) this.setProviderKeyVisible(field, false);
    if (this.syncInputs?.passwordRevealed) {
      this.syncInputs.passwordRevealed = false;
      this.syncInputs.password.set_masked(true);
    }
  }

  chooseApiProvider(vendor, cx) {
    if (this.apiDraft || !this.providerCatalog.some((p) => p.id === vendor && isApiQuota(p))) return;
    const id = `api-${vendor}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const used = this.providers.filter((p) => apiVendorOf(p) === vendor &&
      (p.id !== vendor || this.providerKeys.get(vendor)?.saved || limitStates()[vendor]?.report?.keySource));
    const names = new Set(used.map((p) => p.accountName));
    let number = used.length + 1;
    while (names.has(`Key ${number}`)) number++;
    const name = `Key ${number}`;
    this.apiDraft = { id, vendor, name };
    this.providerKeys.set(id, this.apiKeyField(name, true));
    cx.notify();
  }

  editApiProvider(id, cx) {
    const p = this.providers.find((entry) => entry.id === id && isApiQuota(entry));
    if (!p) return;
    this.loadProviderKeys(cx);
    const field = this.providerKeys.get(id);
    if (!field || field.busy) return;
    field.nameInput.set_value(p.accountName ?? "");
    field.editing = true;
    field.message = null;
    cx.notify();
  }

  cancelApiProvider(id, cx) {
    const field = this.providerKeys.get(id);
    if (!field || field.busy) return;
    if (this.apiDraft?.id === id) {
      const config = shared(KEY_API_ACCOUNTS);
      if (config?.entries?.[id]) setShared(KEY_API_ACCOUNTS, removeApiAccount(config, id));
      this.apiDraft = null;
      field.input.release();
      field.nameInput.release();
      this.providerKeys.delete(id);
    } else {
      field.editing = false;
      field.message = null;
      field.saved = null;
      this.setProviderKeyVisible(field, false);
      field.input.set_value("");
      if (cx) this.loadProviderKeys(cx);
    }
    cx?.notify();
  }

  // "add", an account id, or null. Closing a popover drops whatever it was editing;
  // a save in flight keeps it open.
  setSubHover(key, on, cx) {
    const next = on ? key : (this.subHover === key ? null : this.subHover);
    if (next === this.subHover) return;
    this.subHover = next;
    cx.notify();
  }

  startSubDrag(list, id, ids, cx) {
    this.setApiPopover(null, cx);
    this.subDrag = { list, id, ids: [...ids], start: [...ids], bounds: {} };
    cx.notify();
  }

  trackSubDrag(id, bounds) {
    if (this.subDrag && bounds) this.subDrag.bounds[id] = bounds;
  }

  // Live reorder: the dragged item takes the slot after every other item
  // whose middle is above the pointer. Rows swap only as the pointer crosses
  // a neighbour's middle, so different heights never make them flicker.
  moveSubDrag(event, cx) {
    const drag = this.subDrag;
    if (!drag) return;
    if (event.pressed_button !== "left") {
      this.subDrag = null;
      cx.notify();
      return;
    }
    const others = drag.ids.filter((id) => id !== drag.id);
    if (others.some((id) => !drag.bounds[id])) return;
    const y = event.position.y;
    const at = others.filter((id) => drag.bounds[id].y + drag.bounds[id].height / 2 < y).length;
    const next = [...others.slice(0, at), drag.id, ...others.slice(at)];
    if (next.join("\n") === drag.ids.join("\n")) return;
    drag.ids = next;
    cx.notify();
  }

  endSubDrag(cx) {
    const drag = this.subDrag;
    this.subDrag = null;
    if (drag && drag.ids.join("\n") !== drag.start.join("\n")) {
      if (drag.list === "sections") this.limitsAct.setSectionOrder(drag.ids);
      else this.limitsAct.setOrder(drag.ids);
    }
    cx.notify();
  }

  loadAgyAccounts(cx, force = false) {
    if (checking() || this.agyAccountsLoading) return;
    if (!force && this.agyAccounts != null) return;
    this.agyAccountsLoading = true;
    cx.spawn(async (later) => {
      const res = await listAgyAccounts();
      if (this.closed) return;
      this.agyAccountsLoading = false;
      if (res?.ok) {
        this.agyAccounts = res;
      }
      later.notify();
    });
  }

  setApiPopover(next, cx) {
    const current = this.apiPopover;
    if (current === next) return;
    if (current === "webdav") this.resetSyncInputs();
    else if (current === "agy-accounts" || current === "zone") {
      // Non-API popovers need no draft cleanup.
    } else if (current) {
      const id = current === "add" ? this.apiDraft?.id : current;
      if (id && this.providerKeys.get(id)?.busy) return;
      if (id) this.cancelApiProvider(id, cx);
    }
    this.apiPopover = next;
    if (next === "agy-accounts") {
      this.agyAccountError = null;
      if (cx) this.loadAgyAccounts(cx, true);
    } else if (next && next !== "add" && next !== "webdav" && next !== "zone") {
      this.editApiProvider(next, cx);
    }
    cx?.notify();
  }

  saveProviderKey(id, remove, cx) {
    const field = this.providerKeys.get(id);
    if (!field || field.busy || checking()) return;
    const account = this.providers.find((p) => p.id === id && isApiQuota(p));
    const draftAccount = this.apiDraft?.id === id ? this.apiDraft : null;
    const vendor = draftAccount?.vendor ?? (account && apiVendorOf(account));
    if (!vendor) return;
    const draft = field.input.value();
    const key = remove ? "" : draft.trim();
    const environment = !key && id === vendor && limitStates()[id]?.report?.keySource === "environment";
    if (!remove && !environment && (!key || key.length > 4096 || /\s/.test(key))) {
      field.message = "providerKeyRequired";
      cx.notify();
      return;
    }
    field.busy = true;
    field.message = null;
    const name = field.nameInput.value().replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64) || draftAccount?.name || "";
    // Register a new ID before writing its key so an interrupted save can be
    // recovered through that same entry on the next app launch.
    if (draftAccount) setShared(KEY_API_ACCOUNTS, saveApiAccount(shared(KEY_API_ACCOUNTS), id, vendor, name));
    cx.spawn(async (later) => {
      const changed = remove || (!environment && key !== await readSavedProviderKey(id));
      const saved = !changed || await writeProviderKey(id, key);
      if (saved) {
        const config = shared(KEY_API_ACCOUNTS);
        setShared(KEY_API_ACCOUNTS, remove ? removeApiAccount(config, id) : saveApiAccount(config, id, vendor, name));
        if (changed) providerKeyChanged(id);
      }
      if (this.closed) return;
      field.busy = false;
      field.message = saved ? (remove ? "providerKeyRemoved" : "providerKeySaved") : "saveFailed";
      if (saved && (this.apiPopover === id || (draftAccount && this.apiPopover === "add"))) this.apiPopover = null;
      if (saved && remove && id !== vendor) {
        field.input.release();
        field.nameInput.release();
        this.providerKeys.delete(id);
        later.notify();
        return;
      }
      if (saved) {
        field.saved = !remove && !environment;
        field.adding = false;
        field.editing = false;
        if (draftAccount) this.apiDraft = null;
        this.setProviderKeyVisible(field, false);
        if (field.input.value() === draft) field.input.set_value(key);
      }
      later.notify();
    });
    cx.notify();
  }

  // Closing the WebDAV form without saving puts the saved values back.
  resetSyncInputs() {
    const cfg = this.syncConfig;
    const inputs = this.syncInputs;
    if (!cfg || !inputs) return;
    inputs.url.set_value(cfg.url || "");
    inputs.username.set_value(cfg.username || "");
    inputs.password.set_value(cfg.password || "");
    inputs.machine.set_value(cfg.machine || "");
    if (inputs.passwordRevealed) {
      inputs.passwordRevealed = false;
      inputs.password.set_masked(true);
    }
  }

  currentSyncDraft() {
    const base = this.syncConfig ?? { enabled: false, url: "", username: "", password: "", machine: "", machineId: null };
    if (!this.syncInputs) return base;
    return {
      enabled: base.enabled === true,
      url: String(this.syncInputs.url.value() ?? "").trim(),
      username: String(this.syncInputs.username.value() ?? "").trim(),
      password: String(this.syncInputs.password.value() ?? ""),
      machine: String(this.syncInputs.machine.value() ?? "").trim(),
      machineId: base.machineId || null,
    };
  }

  toggleWebdavEnabled(cx) {
    const draft = this.currentSyncDraft();
    draft.enabled = !draft.enabled;
    this.syncConfig = draft;
    this.syncSavedNote = null;
    cx.spawn(async (later) => {
      const saved = await writeWebdavSyncConfig(draft);
      if (saved && !this.closed) this.syncConfig = saved;
      later.notify();
    });
    cx.notify();
  }

  saveWebdavConfig(cx) {
    const s = tr(this.lang());
    const draft = this.currentSyncDraft();
    this.syncConfig = draft;
    this.syncSavedNote = s("saving");
    cx.spawn(async (later) => {
      const saved = await writeWebdavSyncConfig(draft);
      if (this.closed) return;
      if (saved) this.syncConfig = saved;
      if (saved && this.apiPopover === "webdav") {
        this.apiPopover = null;
        this.resetSyncInputs();
      }
      const done = tr(this.lang());
      this.syncSavedNote = saved ? done("saved") : done("saveFailed");
      later.notify();
    });
    cx.notify();
  }

  syncWebdavNow(cx) {
    if (checking() || this.syncBusy) return;
    const draft = this.currentSyncDraft();
    this.syncConfig = draft;
    this.syncBusy = true;
    this.syncSavedNote = null;
    cx.spawn(async (later) => {
      const saved = await writeWebdavSyncConfig(draft);
      if (saved && !this.closed) this.syncConfig = saved;
      const result = await runWebdavSync({ force: true });
      this.syncBusy = false;
      if (this.closed) return;
      const at = Date.now();
      this.seenSyncAt = at;
      setShared(KEY_SYNC_STATUS, { ...result, at });
      if (result?.zone) this.takeZone(result.zone);
      if (result?.ok) {
        setShared(KEY_REFRESH, Date.now());
        this.refreshAll(later);
      }
      later.notify();
    });
    cx.notify();
  }

  setSettingsView(open) {
    if (open !== this.showSettings) {
      this.setApiPopover(null);
      this.maskProviderKeys();
    }
    this.showSettings = open;
  }

  openSettings(cx) {
    this.setSettingsView(true);
    this.syncSettingsControls();
    this.ensureSyncConfigLoaded(cx);
    if (this.settingsSection === "subscriptions") {
      this.loadProviderKeys(cx);
      this.loadAgyAccounts(cx);
    }
    cx.notify();
  }

  // "Today" is the statistics time zone's day (see shared/zone.js).
  today() {
    useZone();
    return todayKey();
  }

  // A helper reported the zone. When it moved, a selected "today" follows.
  takeZone(zone) {
    const before = this.today();
    if (!rememberZone(zone)) return;
    this.seenZoneKey = zoneKey(zone);
    if (this.selectedDay === before) this.selectedDay = this.today();
  }

  setPeriod(period, cx) {
    this.period = ["day", "week", "month", "all"].includes(period) ? period : "all";
    const config = normalizeConfig(this.snapshot?.config ?? {});
    const today = this.today();
    this.selectedDay = periodRange(this.period, { today, weekStartsOn: config.weekStartsOn }).end;
    this.scheduleSections(["models"], cx, { force: true });
  }

  setYear(delta, cx) {
    const today = this.today();
    const years = this.years?.length ? this.years : [Number(today.slice(0, 4))];
    const current = Math.max(0, years.indexOf(this.year));
    const next = Math.min(years.length - 1, Math.max(0, current + delta));
    this.year = years[next] ?? Number(today.slice(0, 4));
    const config = normalizeConfig(this.snapshot?.config ?? {});
    this.selectedDay = periodRange("year", { today, weekStartsOn: config.weekStartsOn, year: this.year }).end;
    this.scheduleSections(["models", "stats"], cx, { force: true });
  }

  render(cx) {
    if (this.toolbarMode) return this.toolbar();
    // Another view changed the statistics time zone: re-bucket everything.
    const zone = useZone();
    if (zone && this.seenZoneKey !== zoneKey(zone)) {
      const first = this.seenZoneKey === undefined;
      this.seenZoneKey = zoneKey(zone);
      if (!first && this.snapshot) this.refreshAll(cx);
    }
    const syncSt = syncStatusState();
    if (syncSt?.at && syncSt.at !== this.seenSyncAt) {
      this.seenSyncAt = syncSt.at;
      const pulledChanges = syncSt.ok && (
        syncSt.insertedCalls > 0
        || syncSt.mergedRollups > 0
        || syncSt.pulledShards > 0
        || syncSt.rehydratedEvents > 0
        || syncSt.removedPeers > 0
        || syncSt.mergedQuotas > 0
        || syncSt.rehydratedQuotas > 0
        || syncSt.manualMarksChanged
        || syncSt.settingsChanged
        || syncSt.timeZoneChanged
      );
      if (pulledChanges && this.snapshot && !this.busy()) {
        cx.spawn(async (later) => {
          if (!this.closed && !this.busy()) this.refreshAll(later);
        });
      }
    }
    const nav = shared(KEY_NAV);
    if (nav?.seq && nav.seq !== this.seenNavSeq) {
      this.seenNavSeq = nav.seq;
      this.setSettingsView(nav.view === "settings");
      if (this.showSettings) this.syncSettingsControls();
    }
    if (this.showSettings) this.ensureSyncConfigLoaded(cx);

    const frameProps = props();
    const frameTheme = theme();
    this._frame = {
      props: frameProps,
      theme: frameTheme,
      prefs: effectivePrefs(savedPrefs(), frameProps),
      providers: withApiAccounts(this.providerCatalog, shared(KEY_API_ACCOUNTS)),
    };
    try {
      const c = tokens(frameTheme);
      const width = this.width || 960;
      const padding = width < 620 ? G.md : width < 900 ? G.lg : G.xl;
      // The title, actions and (in Settings) the section tabs stay pinned; only
      // the content below them scrolls, so switching views never moves the controls.
      const top = [this.header(c)];
      const entries = [];
      if (this.showSettings) {
        const settingsParts = this.settingsView(c);
        top.push(settingsParts.bar);
        entries.push({ key: "settings", element: settingsParts.body });
      } else {
        entries.push(...this.dashboardSections(c, cx));
      }

      this.sectionIndices = new Map();
      const scrollChildren = entries.map((entry, index) => {
        if (entry.key) this.sectionIndices.set(entry.key, index);
        return h_flex().w_full().flex_none().justify_center().px(padding)
          .when(index === 0, (el) => el.pt(G.md))
          .when(index === entries.length - 1, (el) => el.pb(padding))
          .child(v_flex().w_full().max_w(1180).child(entry.element));
      });

      const column = (children, gap = G.lg) => h_flex().w_full().justify_center().px(padding)
        .child(v_flex().w_full().max_w(1180).gap(gap).children(children));
      const zoom = Number(settings().zoom) > 0 ? Number(settings().zoom) : 1;
      // Hover labels are drawn by the page (stats/hint.js), never by the
      // window's tooltip layer, which would take the wheel while it is up.
      return hintHost(v_flex().id("stats-root").size_full().min_h(0).bg(c.canvas).text_color(c.text), this)
        .on_size_change((size, sizeCx) => {
          // Sizes arrive in window pixels; layout values (w, h, size) are scaled by
          // the person's app zoom, so convert back before deriving any layout from
          // them. Without this, zoom < 1 underestimates the width (the heatmap
          // overflows and clips its newest weeks) and zoom > 1 overestimates it.
          const zoom = Number(settings().zoom) > 0 ? Number(settings().zoom) : 1;
          const width = size.width / zoom;
          const changed = Math.abs((this.width || 0) - width) >= 1;
          this.width = width;
          if (changed) sizeCx.notify();
        })
        .child(div().w_full().flex_none().pt(G.lg).pb(G.sm).border_b(1).border_color(c.border).child(column(top, G.md)))
        .child(v_flex().id("stats-scroll").w_full().flex_1().min_h(0).gap(G.lg).overflow_y_scrollbar()
          .when(Boolean(this.scrollHandle), (el) => el.track_scroll(this.scrollHandle))
          .children(scrollChildren))
        .children([hintLayer(this, c, { zoom, textSize: T.small })].filter(Boolean));
    } finally {
      this._frame = null;
    }
  }

  toolbar() {
    const t = theme();
    const s = tr(this.lang());
    return h_flex().size_full().pr(10).items_center()
      .bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().id("stats-open").h(26).px(8).gap(5).flex_none()
        .items_center().rounded(6).text_size(12).bg(t.chrome).text_color(t.muted)
        .hover((style) => style.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
        .on_click(() => showStats())
        .child(svg(`mods/${MOD}/icons/stats.svg`).size(14))
        .child(s("modeStats")));
  }

  lang() {
    return this.currentPrefs().language;
  }

  header(c) {
    const lang = this.lang();
    const s = tr(lang);
    const { scan, lastCompletedScanAt, lastScanAt, generatedAt } = this.snapshot ?? {};
    const lastUpdatedAt = lastCompletedScanAt || lastScanAt || generatedAt;
    const updated = formatTimestamp(lastUpdatedAt, { lang });
    const age = updated ? localizeLimitStatus(`updated ${ago(new Date(lastUpdatedAt).getTime() / 1000, nowS())}`, lang) : "";
    const preparing = !this.hasAnySectionData() && this.anySectionPending();
    const scanning = this.scanStatusLabel(scan);
    const status = this.loading ? s("refreshing")
      : this.saving ? s("saving")
        : preparing ? s("preparing")
          : this.error ? (this.snapshot ? s("showingLastSnapshot") : s("unavailable"))
            : this.dashboardError ? s("couldNotPrepare")
              : scanning || age;
    const statusError = Boolean(this.error || this.dashboardError);
    return h_flex().w_full().flex_wrap().gap(G.md).items_center().justify_between()
      .child(pageTitle(this.showSettings ? s("settings") : s("appTitle"), c))
      .child(h_flex().flex_wrap().gap(G.sm).items_center()
        .when(!this.showSettings && Boolean(status), (el) => el.child(div().text_size(T.small)
          .text_color(statusError ? c.destructive : c.dim)
          .when(status === age, (label) => label.hint(`${s("updatedPrefix")} ${updated}`))
          .child(status)))
        .when(!this.showSettings, (el) => el.child(button(
          "stats-export",
          this.exporting ? s("exporting") : s("exportBtn"),
          (_event, clickCx) => this.exportHtml(clickCx),
          c,
          { disabled: !this.exportReady(), variant: "outline" },
        )))
        .child(button("stats-refresh", s("refresh"), (_event, clickCx) => {
          setShared(KEY_REFRESH, Date.now());
          this.refreshAll(clickCx);
        }, c, {
          disabled: this.busy(),
          variant: "outline",
        }))
        .child(button(
          this.showSettings ? "stats-back" : "stats-settings",
          this.showSettings ? s("backBtn") : s("settings"),
          (_event, clickCx) => {
            if (this.showSettings) {
              this.setSettingsView(false);
              clickCx.notify();
            } else {
              this.openSettings(clickCx);
            }
          },
          c,
          { variant: "outline" },
        )));
  }

  errorBanner(c) {
    const s = tr(this.lang());
    return notice(c, {
      title: s("couldNotRefresh"),
      body: this.error,
      action: button("stats-retry", s("retry"), (_event, clickCx) => this.refresh(clickCx), c, {
        disabled: this.busy(),
        variant: "outline",
      }),
    });
  }

  initialState(c) {
    const s = tr(this.lang());
    const loading = this.loading || !this.runtimeReady;
    const progress = this.scanProgress;
    const total = Number(progress?.total) || 0;
    const processed = Number(progress?.processed) || 0;
    const file = typeof progress?.file === "string" ? progress.file : "";
    const decodedBytes = Number(progress?.decodedBytes ?? progress?.bytes) || 0;
    return stateCard(c, {
      tone: loading ? c.accent : c.destructive,
      title: loading ? s("loadingLocal") : s("needsCollector"),
      body: loading
        ? [
          total > 0 ? `Scanning ${formatInt(processed)} of ${formatInt(total)} files` : null,
          decodedBytes > 0 ? `${formatBytes(decodedBytes)} decoded` : null,
        ].filter(Boolean).join(" · ") || null
        : (this.error || "The collector did not return a snapshot yet."),
      detail: loading && file ? file : null,
      action: loading || this.busy() ? null : button("stats-initial-retry", s("retry"), (_event, clickCx) => this.refresh(clickCx), c, {
        variant: "primary",
      }),
    });
  }

  dashboardErrorBanner(c) {
    const s = tr(this.lang());
    return notice(c, {
      title: s("couldNotPrepareTitle"),
      body: this.dashboardError,
      action: button("stats-dashboard-retry", s("retry"), (_event, clickCx) => {
        this.scheduleDashboard(clickCx, { force: true });
        clickCx.notify();
      }, c, { disabled: Boolean(this.dashboardPending), variant: "outline" }),
    });
  }

  jumpToSection(foldId, cx) {
    if (!foldId) return;
    if (this.sectionFolded(foldId)) this.limitsAct.fold(foldId, cx);
    try { this.scrollTimer?.cancel(); } catch { /* already gone */ }
    this.scrollTimer = null;
    const scrollNow = () => {
      const idx = this.sectionIndices?.get(foldId);
      if (Number.isInteger(idx) && this.scrollHandle) {
        try { this.scrollHandle.scroll_to_item(idx); } catch { /* handle released */ }
      }
    };
    scrollNow();
    if (cx?.notify) cx.notify();
    if (cx?.timer?.after) {
      this.scrollTimer = cx.timer.after(48, () => {
        this.scrollTimer = null;
        if (!this.closed) scrollNow();
      });
    }
  }

  openModel(name, cx) {
    if (!name) return;
    this.openFilter = null;
    this.openOptions = null;
    this.filters = { source: "all", provider: "all", model: name };
    this.leaderboardPage = 0;
    this.jumpToSection("section:models", cx);
    this.scheduleSections(["models"], cx, { force: true });
  }

  openProject(key, cx) {
    if (!key) return;
    this.openFilter = null;
    this.openOptions = null;
    this.project = key;
    this.projectAgentsPage = 0;
    this.projectModelsPage = 0;
    this.projectSessionAgent = "all";
    this.projectSessionsPage = 0;
    const idx = (this.dashboard?.projects?.list ?? []).findIndex((p) => p.key === key);
    if (idx >= 0) this.projectsPage = Math.floor(idx / PROJECTS_PAGE_SIZE);
    if (this.projectAgentFilter !== "all") {
      this.projectAgentFilter = "all";
      this.projectsPage = 0;
    }
    this.jumpToSection("section:projects", cx);
    this.scheduleSections(["projects"], cx, { force: true });
  }

  openAgent(id, cx) {
    if (!id) return;
    this.openFilter = null;
    this.openOptions = null;
    this.agent = id;
    this.agentProjectsPage = 0;
    this.agentModelsPage = 0;
    this.agentSessionsPage = 0;
    this.agentSessionProject = "all";
    const idx = (this.dashboard?.agents?.list ?? []).findIndex((a) => a.id === id);
    if (idx >= 0) this.agentsPage = Math.floor(idx / AGENTS_PAGE_SIZE);
    if (this.agentProjectFilter !== "all") {
      this.agentProjectFilter = "all";
      this.agentsPage = 0;
    }
    this.jumpToSection("section:agents", cx);
    this.scheduleSections(["agents"], cx, { force: true });
  }

  ensureSectionLoaded(sec, cx) {
    if (checking() || !cx || !this.runtimeReady || !this.nodeBinary || this.runtimeError || this.remoteSettingsTask) return;
    const foldId = SECTION_FOLD_IDS[sec];
    if (this.sectionFolded(foldId)) return;
    if (this.pendingRowWave?.sections?.includes(sec)) return;
    const wantedKey = this.sectionKey(sec);
    if (this.sectionKeys[sec] === wantedKey && this.sectionData[sec]) return;
    if (this.sectionPending[sec] || this.sectionTasks[sec] || this.sectionErrors[sec]) return;
    this.scheduleSection(sec, cx, { force: false });
  }

  sectionLoadingBox(c, sec, title, foldId, trailing) {
    const s = tr(this.lang());
    if (this.sectionFolded(foldId)) return this.sectionHeader(title, c, trailing, foldId);
    const err = this.sectionErrors[sec];
    const body = err
      ? notice(c, {
        title: s("couldNotPrepareTitle"),
        body: err,
        action: button(`stats-sec-retry-${sec}`, s("retry"), (_event, clickCx) => {
          this.sectionErrors[sec] = null;
          this.scheduleSection(sec, clickCx, { force: true });
          clickCx.notify();
        }, c, { disabled: Boolean(this.sectionPending[sec]), variant: "outline" }),
      })
      : card(c, G.md, G.sm).w_full()
        .child(h_flex().items_center().gap(8)
          .child(div().size(6).rounded_full().bg(c.accent))
          .child(mutedText(s("loadingSection"), c, T.small)));
    return v_flex().w_full().gap(G.md)
      .child(this.sectionHeader(title, c, trailing, foldId))
      .child(body);
  }

  hasMachineSwitcher() {
    return this.machineList().length > 1
      || this.machineFilter !== "all"
      || this.projectMachineFilter !== "all"
      || this.agentMachineFilter !== "all"
      || this.modelMachineFilter !== "all";
  }

  dashboardSections(c, cx = null) {
    const s = tr(this.lang());
    const sections = [{ key: "section:subscriptions", element: this.liveLimitsSection(c) }];
    if (this.error && (this.snapshot || this.hasAnySectionData())) {
      sections.push({ key: "error", element: this.errorBanner(c) });
    }
    if (this.dashboardError && this.snapshot) {
      sections.push({ key: "dashboardError", element: this.dashboardErrorBanner(c) });
    }
    if (!this.runtimeReady || (this.runtimeError && !this.hasAnySectionData()) || (this.error && !this.snapshot && !this.hasAnySectionData())) {
      sections.push({ key: "initial", element: this.initialState(c) });
      return sections;
    }

    const showMachines = this.hasMachineSwitcher();
    const plansData = this.sectionData.plans;
    const statsData = this.sectionData.stats;
    const modelsData = this.sectionData.models;
    const agentsData = this.sectionData.agents;
    const projectsData = this.sectionData.projects;

    if (statsData && statsData.rowCount === 0 && !this.loading) {
      sections.push({ key: "empty", element: this.emptyNotice(c, statsData.config ?? normalizeConfig(this.snapshot?.config ?? {})) });
    }

    // Render each section independently as soon as its own data resolves.
    this.ensureSectionLoaded("plans", cx);
    if (plansData?.planUsage) {
      sections.push({
        key: "section:plans",
        element: this.planUsageSection(c, plansData.planUsage, Boolean(plansData.includeCache ?? plansData.config?.includeCache ?? true)),
      });
    } else {
      sections.push({
        key: "section:plans",
        element: this.sectionLoadingBox(c, "plans", s("sectionPlanUsage"), "section:plans", null),
      });
    }

    this.ensureSectionLoaded("stats", cx);
    if (statsData) {
      const { config, lifetime, peak, streaks } = statsData;
      sections.push({
        key: "section:stats",
        element: v_flex().w_full().gap(G.md)
          .child(this.sectionHeader(s("sectionTokenUsage"), c, showMachines ? this.machineSwitcher(c, "stats") : null, "section:stats"))
          .when(!this.sectionFolded("section:stats"), (el) => el
            .child(this.metricStrip(c, lifetime, peak, streaks))
            .child(this.heatmapCardWithDetail(c, config, statsData))
            .when(Boolean(statsData.overviewQuick), (inner) => inner.child(this.overviewQuickCards(c, statsData.overviewQuick)))),
      });
    } else {
      sections.push({
        key: "section:stats",
        element: this.sectionLoadingBox(c, "stats", s("sectionTokenUsage"), "section:stats", showMachines ? this.machineSwitcher(c, "stats") : null),
      });
    }

    this.ensureSectionLoaded("models", cx);
    if (modelsData) {
      const { config, range, leaders, years } = modelsData;
      sections.push({
        key: "section:models",
        element: v_flex().w_full().gap(G.md)
          .child(this.sectionHeader(s("sectionModelUsage"), c, showMachines ? this.machineSwitcher(c, "models") : null, "section:models"))
          .when(!this.sectionFolded("section:models"), (el) => el
            .child(this.filtersBar(c, config, range, modelsData.facets, years))
            .when(Boolean(modelsData.modelSeries?.weeks?.length), (inner) => inner.child(this.modelChartCard(c, modelsData.modelSeries)))
            .child(this.leaderboardCard(c, leaders, range, modelsData.modelSeries))),
      });
    } else {
      sections.push({
        key: "section:models",
        element: this.sectionLoadingBox(c, "models", s("sectionModelUsage"), "section:models", showMachines ? this.machineSwitcher(c, "models") : null),
      });
    }

    this.ensureSectionLoaded("agents", cx);
    if (agentsData?.agents) {
      sections.push({ key: "section:agents", element: this.agentsSection(c, agentsData.agents, showMachines) });
    } else {
      sections.push({
        key: "section:agents",
        element: this.sectionLoadingBox(c, "agents", s("sectionAgents"), "section:agents", showMachines ? this.machineSwitcher(c, "agents") : null),
      });
    }

    this.ensureSectionLoaded("projects", cx);
    if (projectsData?.projects) {
      sections.push({ key: "section:projects", element: this.projectsSection(c, projectsData.projects, showMachines) });
    } else {
      sections.push({
        key: "section:projects",
        element: this.sectionLoadingBox(c, "projects", s("sectionProjects"), "section:projects", showMachines ? this.machineSwitcher(c, "projects") : null),
      });
    }
    return sections;
  }

  overviewQuickCards(c, quick) {
    if (!quick) return null;
    const lang = this.lang();
    const s = tr(lang);
    const ROW_H = 28;
    const ROW_GAP = 2;
    const LIST_H = 5 * ROW_H + 4 * ROW_GAP;

    const topModels = quick.topModels ?? [];
    const topProjects = quick.topProjects ?? [];
    const topAgents = quick.topAgents ?? [];
    const modelColors = modelColorMap(topModels.map((m) => m.name));
    const projectColors = projectColorMap(topProjects.map((p) => p.key));
    const agentColors = agentColorMap(topAgents.map((a) => a.id));

    const summaryCard = ({
      id,
      title,
      subtitle,
      targetFoldId,
      targetSectionName,
      totalTokens,
      items,
      colorFor,
      leadingFor,
      labelFor,
      tooltipFor,
      onClickItem,
      emptyText,
    }) => {
      const shownTokens = items.reduce((sum, item) => sum + (item.tokens || 0), 0);
      const otherTokens = Math.max(0, (totalTokens || 0) - shownTokens);
      const nonZero = items.filter((item) => item.tokens > 0);
      const jumpTip = lang === "zh"
        ? `跳转到「${targetSectionName}」板块`
        : `Jump to ${targetSectionName} section`;

      return card(c, G.md, G.sm).flex_1().min_w(0).justify_between()
        .child(v_flex().w_full().gap(G.sm)
          .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
            .child(cardHeader(title, subtitle, c))
            // A quiet text link, not a button: it leads on, it doesn't act.
            .child(Button.new(`${id}-jump`).h(20).flex_none().items_center().gap(2).cursor_pointer()
              .text_color(c.mutedForeground)
              .hover((st) => st.text_color(c.text))
              .accessibility_label(jumpTip)
              .hint(jumpTip)
              .on_click((_e, cx) => this.jumpToSection(targetFoldId, cx))
              .child(div().text_size(T.label).whitespace_nowrap().child(s("viewAllLink")))
              .child(div().text_size(12).child("›"))))
          .child(h_flex().w_full().h(7).flex_none().gap(2).rounded_full().overflow_hidden().bg(c.muted)
            .children(nonZero.map((item) => div().h_full().flex_grow(Math.max(0.001, item.tokens))
              .bg(colorFor(item))
              .cursor_pointer()
              .hover((st) => st.opacity(0.85))
              .hint(tooltipFor(item))
              .on_click((_e, cx) => onClickItem(item, cx))))
            .when(otherTokens > 0, (el) => el.child(div().h_full().flex_grow(otherTokens)
              .bg(OTHER_CHART_COLOR)
              .hint(`${s("otherModel")} · ${formatTooltipNumber(otherTokens, lang)} ${s("unitTokens")} (${sharePct(otherTokens / totalTokens)})`))))
          .child(v_flex().w_full().h(LIST_H).flex_none().gap(ROW_GAP)
            .when(!items.length, (el) => el.items_center().justify_center()
              .child(mutedText(emptyText, c, T.small)))
            .when(items.length > 0, (el) => el.children(items.map((item, idx) => h_flex()
              .id(`${id}-row-${idx}`).w_full().h(ROW_H).flex_none().items_center().gap(6).px(6)
              .rounded(R.control).cursor_pointer().hover((st) => st.bg(c.subtle))
              .hint(tooltipFor(item))
              .on_click((_e, cx) => onClickItem(item, cx))
              .child(leadingFor(item))
              .child(div().flex_1().min_w(0).truncate().text_size(T.body).text_color(c.text).child(labelFor(item)))
              .child(div().w(52).flex_none().text_right().text_size(T.body).font_medium().text_color(c.text).truncate()
                .child(formatCompact(item.tokens, lang)))
              .child(div().w(34).flex_none().text_right().text_size(T.label).text_color(c.dim).truncate()
                .child(sharePct(item.share)))
              .child(div().w(8).flex_none().text_right().text_size(11).text_color(c.dim).child("›")))))));
    };

    const modelsCard = summaryCard({
      id: "ins-ov-models",
      title: s("overviewTopModels"),
      subtitle: `${formatInt(quick.modelCount)} ${s("unitModels")} · ${formatCompact(quick.totalModelTokens, lang)}`,
      targetFoldId: "section:models",
      targetSectionName: s("sectionModelUsage"),
      totalTokens: quick.totalModelTokens,
      items: topModels,
      colorFor: (m) => modelColors.get(m.name) ?? OTHER_CHART_COLOR,
      leadingFor: (m) => {
        const logo = usageLogo(m.name, m.provider);
        return h_flex().flex_none().items_center().gap(5)
          .child(div().size(7).flex_none().rounded_full().bg(modelColors.get(m.name) ?? OTHER_CHART_COLOR))
          .when(Boolean(logo), (el) => el.child(svg(`mods/${MOD}/logos/${logo}`).size(12).flex_none().text_color(c.mutedForeground)));
      },
      labelFor: (m) => modelDisplayName(m.name, lang),
      tooltipFor: (m) => `${modelDisplayName(m.name, lang)} · ${formatTooltipNumber(m.tokens, lang)} ${s("unitTokens")} (${sharePct(m.share)}) · ${formatCost(m.cost)}`,
      onClickItem: (m, cx) => this.openModel(m.name, cx),
      emptyText: s("noModelUsage"),
    });

    const projectsCard = summaryCard({
      id: "ins-ov-projects",
      title: s("overviewTopProjects"),
      subtitle: `${formatInt(quick.projectCount)} ${s("unitProjects")} · ${formatCompact(quick.totalProjectTokens, lang)}`,
      targetFoldId: "section:projects",
      targetSectionName: s("sectionProjects"),
      totalTokens: quick.totalProjectTokens,
      items: topProjects,
      colorFor: (p) => projectColors.get(p.key) ?? OTHER_CHART_COLOR,
      leadingFor: (p) => div().size(7).flex_none().rounded_full().bg(projectColors.get(p.key) ?? OTHER_CHART_COLOR),
      labelFor: (p) => projectDisplayLabel(p, lang),
      tooltipFor: (p) => `${projectDisplayLabel(p, lang)} · ${formatTooltipNumber(p.tokens, lang)} ${s("unitTokens")} (${sharePct(p.share)}) · ${formatCost(p.cost)} · ${formatInt(p.sessions)} ${s("unitSessions")}\n${s("projClickProjectTip")}`,
      onClickItem: (p, cx) => this.openProject(p.key, cx),
      emptyText: s("projNone"),
    });

    const agentsCard = summaryCard({
      id: "ins-ov-agents",
      title: s("overviewAgentDist"),
      subtitle: `${formatInt(quick.agentCount)} ${s("unitAgents")} · ${formatCompact(quick.totalAgentTokens, lang)}`,
      targetFoldId: "section:agents",
      targetSectionName: s("sectionAgents"),
      totalTokens: quick.totalAgentTokens,
      items: topAgents,
      colorFor: (a) => agentColors.get(a.id) ?? agentColor(a.id),
      leadingFor: (a) => h_flex().flex_none().items_center().gap(5)
        .child(div().size(7).flex_none().rounded_full().bg(agentColors.get(a.id) ?? agentColor(a.id)))
        .child(agentIcon(a.id, 13, c)),
      labelFor: (a) => agentDisplayName(a.id, lang),
      tooltipFor: (a) => `${agentDisplayName(a.id, lang)} · ${formatTooltipNumber(a.tokens, lang)} ${s("unitTokens")} (${sharePct(a.share)}) · ${formatCost(a.cost)} · ${formatInt(a.requests)} ${s("unitRequests")}\n${s("projClickAgentTip")}`,
      onClickItem: (a, cx) => this.openAgent(a.id, cx),
      emptyText: s("agentNone"),
    });

    // Three columns while each card keeps room for its rows; below that one
    // per row, never a lone third card under two.
    const threeUp = (this.width || 960) >= QUICK_THREE_UP_MIN_W;
    return (threeUp ? h_flex() : v_flex()).w_full().gap(G.md).items_stretch()
      .child(modelsCard)
      .child(agentsCard)
      .child(projectsCard);
  }

  customFilterMenu(id, field, label, value, activeLabel, buildOptions, c, onPick) {
    const active = value !== "all";
    const trigger = menuTrigger(`${id}-trigger`, label, activeLabel, active, c);
    const menu = Popover.new(id).trigger(trigger)
      .open(this.openFilter === id)
      .on_open_change((open, changeCx) => {
        this.openFilter = open ? id : null;
        this.openOptions = open ? buildOptions() : null;
        changeCx.notify();
      });
    if (this.openFilter === id && this.openOptions) {
      menu.content(this.filterMenuContent(field, value, this.openOptions, c, onPick));
    }
    return menu;
  }

  projectsSection(c, projects, showMachines) {
    const lang = this.lang();
    const s = tr(lang);
    const foldId = "section:projects";
    const trailing = showMachines ? this.machineSwitcher(c, "projects") : null;
    if (this.sectionFolded(foldId)) return this.sectionHeader(s("sectionProjects"), c, trailing, foldId);

    const agentOpts = projects?.agentOptions ?? [];
    const activeAgentLabel = this.projectAgentFilter === "all"
      ? s("allAgents")
      : agentDisplayName(this.projectAgentFilter, lang);
    const buildAgentMenu = () => ({
      truncated: false,
      options: [
        { value: "all", label: s("allAgents"), meta: formatInt(agentOpts.length) },
        ...agentOpts.map((entry) => ({
          value: entry.id,
          label: agentDisplayName(entry.id, lang),
          meta: formatCompact(entry.tokens, lang),
          tooltip: `${formatTooltipNumber(entry.tokens, lang)} ${s("unitTokens")} · ${formatInt(entry.sessions)} ${s("unitSessions")}`,
        })),
      ],
    });

    const toolbar = h_flex().w_full().flex_wrap().gap(G.sm).items_center()
      .child(segmented("ins-project-period", [
        { key: "all", label: s("periodAll") },
        { key: "month", label: s("periodMonth") },
        { key: "week", label: s("periodWeek") },
        { key: "day", label: s("periodToday") },
      ], this.projectPeriod, (key, changeCx) => {
        this.projectPeriod = key;
        this.projectsPage = 0;
        this.projectAgentsPage = 0;
        this.projectModelsPage = 0;
        this.projectSessionsPage = 0;
        this.scheduleSections(["projects"], changeCx, { force: true });
      }, c))
      .child(this.customFilterMenu(
        "ins-project-agent-filter",
        "proj-agent",
        s("filterAgent"),
        this.projectAgentFilter,
        activeAgentLabel,
        buildAgentMenu,
        c,
        (picked, pickCx) => {
          this.projectAgentFilter = picked;
          this.projectsPage = 0;
          this.projectAgentsPage = 0;
          this.projectModelsPage = 0;
          this.projectSessionsPage = 0;
          this.scheduleSections(["projects"], pickCx, { force: true });
        },
      ))
      .when(this.projectAgentFilter !== "all", (el) => el.child(button("ins-proj-clear", s("clearFilters"), (_e, clickCx) => {
        this.projectAgentFilter = "all";
        this.projectsPage = 0;
        this.projectAgentsPage = 0;
        this.projectModelsPage = 0;
        this.projectSessionsPage = 0;
        this.scheduleSections(["projects"], clickCx, { force: true });
        clickCx.notify();
      }, c, { variant: "ghost" })))
      .child(div().flex_1())
      .child(segmented("ins-project-metric", [
        { key: "tokens", label: s("metricTokens") },
        { key: "cost", label: s("metricCost") },
        { key: "requests", label: s("metricTurns") },
        { key: "active", label: s("metricActive") },
      ], this.projectMetric, (key, changeCx) => {
        this.projectMetric = key;
        this.projectsPage = 0;
        this.projectAgentsPage = 0;
        this.projectModelsPage = 0;
        this.scheduleSections(["projects"], changeCx, { force: true });
      }, c));

    return v_flex().w_full().gap(G.md)
      .child(this.sectionHeader(s("sectionProjects"), c, trailing, foldId))
      .child(toolbar)
      .child(projectsBody(projects, {
        c,
        lang,
        width: this.width || 960,
        projectsPage: this.projectsPage,
        setProjectsPage: (page, clickCx) => {
          this.projectsPage = page;
          clickCx.notify();
        },
        detailView: this.projectDetailView,
        setDetailView: (view, clickCx) => {
          this.projectDetailView = view;
          clickCx.notify();
        },
        agentsPage: this.projectAgentsPage,
        setAgentsPage: (page, clickCx) => {
          this.projectAgentsPage = page;
          clickCx.notify();
        },
        modelsPage: this.projectModelsPage,
        setModelsPage: (page, clickCx) => {
          this.projectModelsPage = page;
          clickCx.notify();
        },
        sessionAgentFilter: this.projectSessionAgent,
        setSessionAgentFilter: (id, clickCx) => {
          this.projectSessionAgent = id;
          this.projectSessionsPage = 0;
          clickCx.notify();
        },
        sessionsPage: this.projectSessionsPage,
        setSessionsPage: (page, clickCx) => {
          this.projectSessionsPage = page;
          clickCx.notify();
        },
        selectedKey: this.project,
        select: (key, clickCx) => {
          const current = this.project && (projects.list ?? []).some((p) => p.key === this.project)
            ? this.project
            : projects.selected;
          if (current === key) return;
          this.project = key;
          this.projectAgentsPage = 0;
          this.projectModelsPage = 0;
          this.projectSessionAgent = "all";
          this.projectSessionsPage = 0;
          const idx = (projects.list ?? []).findIndex((p) => p.key === key);
          if (idx >= 0) this.projectsPage = Math.floor(idx / PROJECTS_PAGE_SIZE);
          this.scheduleSections(["projects"], clickCx, { force: true });
          clickCx.notify();
        },
        openAgent: (id, clickCx) => this.openAgent(id, clickCx),
        logo: (model, tintColor = null) => {
          const file = modelLogo(model);
          return file ? svg(`mods/${MOD}/logos/${file}`).size(12).flex_none().text_color(tintColor || c.mutedForeground) : null;
        },
      }));
  }

  agentsSection(c, agents, showMachines) {
    const lang = this.lang();
    const s = tr(lang);
    const foldId = "section:agents";
    const trailing = showMachines ? this.machineSwitcher(c, "agents") : null;
    if (this.sectionFolded(foldId)) return this.sectionHeader(s("sectionAgents"), c, trailing, foldId);

    const projOpts = agents?.projectOptions ?? [];
    const selectedProjOpt = projOpts.find((p) => p.key === this.agentProjectFilter);
    const activeProjLabel = this.agentProjectFilter === "all"
      ? s("allProjects")
      : projectDisplayLabel(selectedProjOpt ?? { key: this.agentProjectFilter, name: this.agentProjectFilter }, lang);
    const buildProjMenu = () => ({
      truncated: false,
      options: [
        { value: "all", label: s("allProjects"), meta: formatInt(projOpts.length) },
        ...projOpts.map((entry) => ({
          value: entry.key,
          label: projectDisplayLabel(entry, lang),
          meta: formatCompact(entry.tokens, lang),
          tooltip: `${formatTooltipNumber(entry.tokens, lang)} ${s("unitTokens")} · ${formatInt(entry.sessions)} ${s("unitSessions")}`,
        })),
      ],
    });

    const toolbar = h_flex().w_full().flex_wrap().gap(G.sm).items_center()
      .child(segmented("ins-agent-period", [
        { key: "all", label: s("periodAll") },
        { key: "month", label: s("periodMonth") },
        { key: "week", label: s("periodWeek") },
        { key: "day", label: s("periodToday") },
      ], this.agentPeriod, (key, changeCx) => {
        this.agentPeriod = key;
        this.agentsPage = 0;
        this.agentProjectsPage = 0;
        this.agentModelsPage = 0;
        this.agentSessionsPage = 0;
        this.agentSessionProject = "all";
        this.scheduleSections(["agents"], changeCx, { force: true });
      }, c))
      .child(this.customFilterMenu(
        "ins-agent-project-filter",
        "agent-proj",
        s("filterProject"),
        this.agentProjectFilter,
        activeProjLabel,
        buildProjMenu,
        c,
        (picked, pickCx) => {
          this.agentProjectFilter = picked;
          this.agentsPage = 0;
          this.agentProjectsPage = 0;
          this.agentModelsPage = 0;
          this.agentSessionsPage = 0;
          this.agentSessionProject = "all";
          this.scheduleSections(["agents"], pickCx, { force: true });
        },
      ))
      .when(this.agentProjectFilter !== "all", (el) => el.child(button("ins-agent-clear", s("clearFilters"), (_e, clickCx) => {
        this.agentProjectFilter = "all";
        this.agentsPage = 0;
        this.agentProjectsPage = 0;
        this.agentModelsPage = 0;
        this.agentSessionsPage = 0;
        this.agentSessionProject = "all";
        this.scheduleSections(["agents"], clickCx, { force: true });
        clickCx.notify();
      }, c, { variant: "ghost" })))
      .child(div().flex_1())
      .child(segmented("ins-agent-metric", [
        { key: "tokens", label: s("metricTokens") },
        { key: "cost", label: s("metricCost") },
        { key: "requests", label: s("metricRequests") },
        { key: "active", label: s("metricActive") },
      ], this.agentMetric, (key, changeCx) => {
        this.agentMetric = key;
        this.agentsPage = 0;
        this.agentProjectsPage = 0;
        this.agentModelsPage = 0;
        this.scheduleSections(["agents"], changeCx, { force: true });
      }, c));

    return v_flex().w_full().gap(G.md)
      .child(this.sectionHeader(s("sectionAgents"), c, trailing, foldId))
      .child(toolbar)
      .child(agentsBody(agents, {
        c,
        lang,
        width: this.width || 960,
        agentsPage: this.agentsPage,
        setAgentsPage: (page, clickCx) => {
          this.agentsPage = page;
          clickCx.notify();
        },
        detailView: this.agentDetailView,
        setDetailView: (view, clickCx) => {
          this.agentDetailView = view;
          clickCx.notify();
        },
        projectsPage: this.agentProjectsPage,
        setProjectsPage: (page, clickCx) => {
          this.agentProjectsPage = page;
          clickCx.notify();
        },
        modelsPage: this.agentModelsPage,
        setModelsPage: (page, clickCx) => {
          this.agentModelsPage = page;
          clickCx.notify();
        },
        sessionsPage: this.agentSessionsPage,
        setSessionsPage: (page, clickCx) => {
          this.agentSessionsPage = page;
          clickCx.notify();
        },
        sessionProjectFilter: this.agentSessionProject,
        setSessionProjectFilter: (key, clickCx) => {
          this.agentSessionProject = key;
          this.agentSessionsPage = 0;
          clickCx.notify();
        },
        selectedId: this.agent,
        select: (id, clickCx) => {
          const current = this.agent && (agents.list ?? []).some((a) => a.id === this.agent)
            ? this.agent
            : agents.selected;
          if (current === id) return;
          this.agent = id;
          this.agentProjectsPage = 0;
          this.agentModelsPage = 0;
          this.agentSessionsPage = 0;
          this.agentSessionProject = "all";
          const idx = (agents.list ?? []).findIndex((a) => a.id === id);
          if (idx >= 0) this.agentsPage = Math.floor(idx / AGENTS_PAGE_SIZE);
          this.scheduleSections(["agents"], clickCx, { force: true });
          clickCx.notify();
        },
        openProject: (key, clickCx) => this.openProject(key, clickCx),
        logo: (model, tintColor = null) => {
          const file = modelLogo(model);
          return file ? svg(`mods/${MOD}/logos/${file}`).size(12).flex_none().text_color(tintColor || c.mutedForeground) : null;
        },
      }));
  }

  planAccountSummaries() {
    const planUsage = this.sectionData?.plans?.planUsage ?? this.dashboard?.planUsage ?? null;
    if (planUsage) {
      if (this._planAccountsSource !== planUsage) {
        this._planAccountsSource = planUsage;
        this._planAccountsCache = summarizePlanAccounts(planUsage);
      }
      return this._planAccountsCache;
    }
    return statsState()?.planAccounts ?? [];
  }

  liveLimitsSection(c) {
    const t = this._frame?.theme ?? theme();
    const prefs = this.currentPrefs();
    const lang = prefs.language ?? "en";
    const s = tr(lang);
    const model = cardModel(limitStates(), nowS(), this.providers, prefs, null);

    const foldId = "section:subscriptions";
    if (this.sectionFolded(foldId)) return this.sectionHeader(s("sectionLiveLimits"), c, null, foldId);
    if (model.groups.length === 0) {
      return v_flex().w_full().gap(G.md)
        .child(this.sectionHeader(s("sectionLiveLimits"), c, null, foldId))
        .child(h_flex().w_full().items_center().justify_between().gap(G.md)
          .px(G.lg).py(G.md).rounded(R.card).bg(c.card).border_1().border_color(c.border)
          .child(mutedText(s("noLimitsEnabled"), c))
          .child(button("ins-limits-empty-settings", s("openSettingsBtn"), (_event, clickCx) => this.openSettings(clickCx), c, { variant: "outline" })));
    }

    const width = this.width || 960;
    const pagePad = (width < 620 ? G.md : width < 900 ? G.lg : G.xl) * 2;
    const containerW = Math.min(1180, Math.max(360, width - pagePad));
    const includeCache = this.dashboard?.config?.includeCache !== undefined
      ? Boolean(this.dashboard.config.includeCache)
      : (statsState()?.includeCache !== false);
    const panelCtx = {
      t,
      prefs,
      act: this.limitsAct,
      agyBusy: agyBusyState(),
      planAccounts: this.planAccountSummaries(),
      includeCache,
    };

    return v_flex().w_full().gap(G.md)
      .child(this.sectionHeader(s("sectionLiveLimits"), c, null, foldId))
      .children(quotaSections(model.groups, prefs).map(({ label, cards }) => {
        const count = cards.length;
        const gap = count >= 4 ? G.sm : G.md;
        const padX = count >= 4 ? 12 : 14;
        const cardOuterW = (containerW - gap * (count - 1)) / count;
        const colW = cardOuterW - padX * 2;
        const barW = Math.max(40, Math.min(110, Math.round((colW - 116) * 0.55)));
        const flyoutW = Math.max(320, Math.min(400, Math.round(cardOuterW)));
        const flyoutH = Math.max(86, Math.round(this.dashLimitCardH?.[label] ?? 90));
        return v_flex().id(`ins-limits-${label}`).w_full().gap(G.sm)
          .child(div().text_size(T.small).font_medium().text_color(c.mutedForeground).child(s(label)))
          .child(h_flex().w_full().gap(gap).items_stretch()
            .on_size_change((size) => {
              const zoom = Number(settings().zoom) > 0 ? Number(settings().zoom) : 1;
              const h = size.height / zoom;
              if (!(h > 0)) return;
              if (!this.dashLimitCardH) this.dashLimitCardH = {};
              const prev = this.dashLimitCardH[label];
              if (prev == null || Math.abs(prev - h) > 0.5) {
                this.dashLimitCardH[label] = h;
              }
            })
            .children(cards.map((g, cardIdx) => {
              const opensLeft = count > 1 && cardIdx >= Math.ceil(count / 2);
              const hoverAnchor = count <= 1 ? "top_right" : (opensLeft ? "right_center" : "left_center");
              return v_flex().id(`ins-limit-card-${g.providerId}`)
                .flex_1().min_w(0).px(padX).py(12).rounded(R.card).bg(c.card).border_1().border_color(c.border)
                .text_size(12).text_color(t.foreground)
                .child(g.kind === "spend"
                  ? spendCard(g, t, lang, "dash-ul")
                  : limitsGroup(g, model.arrows, panelCtx, {
                    barW,
                    idPrefix: "dash-ul",
                    hoverAnchor,
                    hoverWidth: flyoutW,
                    hoverHeight: flyoutH,
                    hoverBridgePad: padX + 10,
                  }));
            })));
      }));
  }

  livePlanLimits() {
    const all = limitStates();
    const out = {};
    for (const [id, entry] of Object.entries(all ?? {})) {
      if (!(id === "claude" || id.startsWith("claude-") || id === "codex" || id === "agy" || id === "antigravity")) continue;
      const rep = entry?.report?.status === "ok"
        ? entry.report
        : (entry?.lastGood?.status === "ok" ? entry.lastGood : null);
      if (!rep) continue;
      const mapWin = (w) => ({
        id: w.id,
        percent: w.percent,
        resetsAt: w.resetsAt,
        durationSec: w.durationSec,
      });
      if (Array.isArray(rep.accounts) && rep.accounts.length > 0) {
        const accounts = rep.accounts
          .filter((a) => a && a.status === "ok" && Array.isArray(a.windows) && a.windows.length > 0)
          .map((a) => ({
            id: a.id ?? "",
            email: a.email ?? null,
            label: a.label ?? null,
            status: a.status,
            observedAt: a.observedAt ?? rep.observedAt ?? 0,
            windows: a.windows.map(mapWin),
          }));
        if (accounts.length > 0) {
          out[id] = {
            report: {
              status: "ok",
              plan: rep.plan ?? null,
              observedAt: rep.observedAt ?? 0,
              accounts,
            },
          };
          continue;
        }
      }
      if (!Array.isArray(rep.windows) || rep.windows.length === 0) continue;
      out[id] = {
        report: {
          status: "ok",
          plan: rep.plan ?? null,
          account: rep.account ?? null,
          observedAt: rep.observedAt ?? 0,
          windows: rep.windows.map(mapWin),
        },
      };
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  togglePlanManualExhausted(spec, cx) {
    if (checking() || this.planManualBusy || !spec?.accountId || !spec?.resetsAtMs) return;
    this.planManualBusy = true;
    cx?.notify();
    cx.spawn(async (later) => {
      try {
        await setManualExhaustedCycle(spec);
        if (this.closed) return;
        this.planRevision = (this.planRevision ?? 0) + 1;
        this.scheduleSections(["plans"], later, { force: true });
      } finally {
        this.planManualBusy = false;
        if (!this.closed) later.notify();
      }
    });
  }

  planUsageSection(c, planUsage, includeCache) {
    const lang = this.lang();
    const s = tr(lang);
    const foldId = "section:plans";
    if (this.sectionFolded(foldId)) return this.sectionHeader(s("sectionPlanUsage"), c, null, foldId);

    const accounts = planUsage?.accounts ?? [];
    const selected = accounts.find((a) => a.id === this.planAccount) ?? accounts[0] ?? null;
    const shortBrand = (a) => {
      if (!a.accountLabel) return a.name;
      if (a.harness === "claude") return `Claude · ${a.accountLabel}`;
      if (a.harness === "antigravity") return `AGY · ${a.accountLabel}`;
      return `${a.name} · ${a.accountLabel}`;
    };

    const selectedPool = selected ? (selected.pools?.[selected.defaultPool] ?? null) : null;
    // Samples of the plan the account is on now, by name once it has had another.
    const samplesText = (a) => {
      const pool = a.pools?.[a.defaultPool];
      const n = pool?.calibration?.["7d"]?.sampleCount ?? 0;
      const plans = new Set((pool?.windows7d ?? []).map((w) => w.plan));
      return [
        plans.size > 1 ? planLabel(a.harness, pool.windows7d[0].plan) : null,
        n > 0 ? s("planQualBadge").replace("{n}", formatInt(n)) : s("planQualNoneBadge"),
      ].filter(Boolean).join(" · ");
    };
    const hasQual = (selectedPool?.calibration?.["7d"]?.sampleCount ?? 0) > 0;
    const qualColor = hasQual ? c.done : c.mutedForeground;

    const accountItems = accounts.map((a) => {
      const tipParts = [
        a.email ? `${a.name} (${a.email})` : (a.accountLabel ? `${a.name} · ${a.accountLabel}` : a.name),
        planLabel(a.harness, a.plan)?.toUpperCase(),
        samplesText(a),
      ].filter(Boolean);
      return {
        key: a.id,
        label: shortBrand(a),
        icon: agentIcon(a.harness, 13, c, { tinted: true }),
        tooltip: tipParts.join(" · "),
      };
    });

    const toolbar = h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.sm)
      .child(h_flex().flex_wrap().items_center().gap(G.sm)
        .when(accountItems.length > 0, (el) => el.child(
          segmented("ins-plan-accounts", accountItems, selected?.id ?? "", (key, changeCx) => {
            this.planAccount = key;
            this.plan7dIndex = null;
            this.planCycleMenuOpen = false;
            changeCx.notify();
          }, c),
        ))
        .when(Boolean(selected?.plan), (el) => el.child(
          div().px(7).py(2).rounded_full().bg(c.secondary).border_1().border_color(c.border)
            .text_size(T.label).font_semibold().text_color(c.mutedForeground)
            .child(planLabel(selected.harness, selected.plan).toUpperCase()),
        )))
      .when(Boolean(selectedPool), (el) => el.child(
        h_flex().items_center().gap(5).px(8).py(3).rounded_full()
          .bg(hasQual ? `${c.done.slice(0, 7)}1c` : c.secondary)
          .border_1().border_color(hasQual ? `${c.done.slice(0, 7)}4d` : c.border)
          .hint(s("planQualFilterTip"))
          .child(div().size(5).rounded_full().bg(qualColor))
          .child(div().text_size(T.label).font_medium().text_color(qualColor).whitespace_nowrap().child(samplesText(selected))),
      ));

    return v_flex().w_full().gap(G.md)
      .child(this.sectionHeader(s("sectionPlanUsage"), c, null, foldId))
      .child(toolbar)
      .child(planUsageBody(planUsage, {
        c,
        lang,
        width: this.width || 960,
        selectedAccount: selected?.id ?? null,
        summaryTab: this.planSummaryTab,
        selected7dIndex: this.plan7dIndex,
        cycleMenuOpen: this.planCycleMenuOpen,
        includeCache,
        manualBusy: this.planManualBusy,
        logo: (model, tintColor = null) => {
          const file = modelLogo(model);
          return file ? svg(`mods/${MOD}/logos/${file}`).size(12).flex_none().text_color(tintColor || c.mutedForeground) : null;
        },
        onSelectSummaryTab: (tabId, clickCx) => {
          this.planSummaryTab = tabId;
          this.planCycleMenuOpen = false;
          clickCx.notify();
        },
        onSelect7d: (idx, clickCx) => {
          this.plan7dIndex = idx;
          this.planSummaryTab = "current";
          clickCx.notify();
        },
        onToggleCycleMenu: (open, changeCx) => {
          this.planCycleMenuOpen = Boolean(open);
          changeCx.notify();
        },
        onToggleManualExhausted: (spec, clickCx) => this.togglePlanManualExhausted(spec, clickCx),
      }));
  }

  // This computer, then every remote seen in saved data or live this session.
  machineList() {
    const list = Array.isArray(this.dashboard?.machines) ? [...this.dashboard.machines] : [];
    if (!list.some((machine) => machine?.name === null)) list.unshift({ name: null });
    const known = new Set(list.map((machine) => machine?.name));
    for (const name of this.remote?.keys() ?? []) {
      if (!known.has(name) && !(this.remoteDisabled ?? []).includes(name)) list.push({ name, status: "error", fetchedAt: null, error: null });
    }
    return list;
  }

  machineSwitcher(c, slot = "stats") {
    const lang = this.lang();
    const s = tr(lang);
    const remotes = this.machineList().filter((machine) => machine?.name);
    const key = slot === "models"
      ? "modelMachineFilter"
      : slot === "projects"
        ? "projectMachineFilter"
        : slot === "agents"
          ? "agentMachineFilter"
          : "machineFilter";
    const value = this[key] ?? "all";
    const items = [
      { key: "all", label: s("periodAll") },
      { key: THIS_COMPUTER, label: machineLabel(THIS_COMPUTER, lang) },
      ...remotes.map((machine) => ({
        key: machineFilterValue(machine.name),
        label: machine.name,
      })),
    ];
    const onPickMachine = (picked, pickCx) => {
      this[key] = picked;
      if (slot === "projects") {
        this.projectsPage = 0;
        this.projectAgentsPage = 0;
        this.projectModelsPage = 0;
        this.projectSessionsPage = 0;
      } else if (slot === "agents") {
        this.agentsPage = 0;
        this.agentProjectsPage = 0;
        this.agentModelsPage = 0;
        this.agentSessionsPage = 0;
        this.agentSessionProject = "all";
      } else if (slot === "models") {
        this.leaderboardPage = 0;
      }
      this.scheduleSections([slot], pickCx, { force: true });
      pickCx.notify();
    };
    if (items.length <= 5) {
      return segmented(`ins-machine-tabs-${slot}`, items, value, onPickMachine, c);
    }
    const id = `ins-machine-filter-${slot}`;
    const menu = Popover.new(id).trigger(menuTrigger(`ins-machine-trigger-${slot}`, s("filterMachine"), machineLabel(value, lang), value !== "all", c))
      .open(this.openFilter === id)
      .on_open_change((open, changeCx) => {
        this.openFilter = open ? id : null;
        this.openOptions = open ? {
          truncated: false,
          options: [
            { value: "all", label: machineLabel("all", lang) },
            { value: THIS_COMPUTER, label: machineLabel(THIS_COMPUTER, lang) },
            ...remotes.map((machine) => ({
              value: machineFilterValue(machine.name),
              label: machine.name,
              detail: machine.source === "webdav" ? "WebDAV" : machineStatusText(machine, this.remoteView(machine.name)),
            })),
          ],
        } : null;
        changeCx.notify();
      });
    if (this.openFilter === id && this.openOptions) {
      menu.content(this.filterMenuContent(`machine-${slot}`, value, this.openOptions, c, onPickMachine));
    }
    return menu;
  }

  sectionFolded(foldId) {
    if (!foldId) return false;
    const override = (this._frame ? this._frame.props : props())?.foldedOverride;
    if (Array.isArray(override)) return override.includes(foldId);
    return isFolded(this.currentPrefs(), foldId);
  }

  // With `foldId`, the title and its rule are one toggle that folds the whole
  // section; the choice is kept in prefs, so it survives reopening.
  sectionHeader(title, c, trailing = null, foldId = null) {
    const folded = this.sectionFolded(foldId);
    const label = h_flex().flex_1().min_w(0).items_center().gap(G.md)
      .child(h_flex().flex_none().items_center().gap(6)
        .when(Boolean(foldId), (el) => el.child(svg(`mods/${MOD}/icons/chevron-${folded ? "right" : "down"}.svg`).size(13).flex_none().text_color(c.dim)))
        .child(div().text_size(T.card).font_semibold().text_color(c.text).child(title)))
      .child(div().flex_1().h(1).bg(c.border));
    // One fixed height whether or not a switch sits on the right, and the switch
    // stays while folded: folding changes only what is below, never this line.
    return h_flex().w_full().h(SECTION_HEADER_H).flex_none().items_center().gap(G.md).mt(G.xs)
      .child(foldId
        ? label.id(`ins-section-${foldId}`).cursor_pointer().on_click((_event, clickCx) => this.limitsAct.fold(foldId, clickCx))
        : label)
      .when(Boolean(trailing), (el) => el.child(trailing));
  }

  filtersBar(c, config, _range, facets, years) {
    const s = tr(this.lang());
    const active = Object.values(this.filters).some((value) => value !== "all");

    // A plain toolbar row: period first, then Agent / Provider / Model facet filters.
    return h_flex().w_full().flex_wrap().gap(G.sm).items_center()
      .child(segmented("ins-period", [
        { key: "all", label: s("periodAll") },
        { key: "month", label: s("periodMonth") },
        { key: "week", label: s("periodWeek") },
        { key: "day", label: s("periodToday") },
      ], this.period, (key, changeCx) => { this.leaderboardPage = 0; this.setPeriod(key, changeCx); }, c))
      .child(this.filterMenu("source", s("filterAgent"), this.filters.source, facets.source, config, c, (value, pickCx) => { this.filters.source = value; this.leaderboardPage = 0; this.scheduleSections(["models"], pickCx, { force: true }); }))
      .child(this.filterMenu("provider", s("filterProvider"), this.filters.provider, facets.provider, config, c, (value, pickCx) => { this.filters.provider = value; this.leaderboardPage = 0; this.scheduleSections(["models"], pickCx, { force: true }); }))
      .child(this.filterMenu("model", s("filterModel"), this.filters.model, facets.model, config, c, (value, pickCx) => { this.filters.model = value; this.leaderboardPage = 0; this.scheduleSections(["models"], pickCx, { force: true }); }))
      .when(active, (el) => el.child(button("ins-clear-filters", s("clearFilters"), (_event, clickCx) => {
        this.filters = { source: "all", provider: "all", model: "all" };
        this.leaderboardPage = 0;
        this.scheduleSections(["models"], clickCx, { force: true });
        clickCx.notify();
      }, c, { variant: "ghost" })))
      // The metric drives both the chart and the ranking, so it lives with the
      // other model filters instead of inside one card.
      .child(div().flex_1())
      .child(segmented("ins-model-metric", [
        { key: "tokens", label: s("metricTokens") },
        { key: "requests", label: s("metricRequests") },
        { key: "cost", label: s("metricCost") },
      ], this.modelMetric, (key, changeCx) => {
        this.modelMetric = key;
        this.leaderboardPage = 0;
        this.scheduleSections(["models"], changeCx, { force: true });
      }, c));
  }

  filterMenu(field, label, value, facet, config, c, onPick) {
    const lang = this.lang();
    const selected = selectedFacet(facet, value, field, config, lang);
    const id = `ins-${field}-filter`;
    const active = value !== "all";
    const trigger = menuTrigger(`ins-${field}-trigger`, label, selected.label, active, c);

    const menu = Popover.new(id).trigger(trigger)
      .open(this.openFilter === id)
      .on_open_change((open, changeCx) => {
        this.openFilter = open ? id : null;
        // Menu data is prepared in this event, never in the 50 ms render pass.
        this.openOptions = open ? buildFacetOptions(field, facet, config, lang) : null;
        changeCx.notify();
      });
    // Closed menus build no option elements; only the trigger is rendered.
    if (this.openFilter === id && this.openOptions) {
      menu.content(this.filterMenuContent(field, value, this.openOptions, c, onPick));
    }
    return menu;
  }

  filterMenuContent(field, value, options, c, onPick) {
    const lang = this.lang();
    return v_flex().w(240).max_h(320).overflow_y_scrollbar().p(G.xs).gap(2).rounded(R.card)
      .bg(c.popover).border_1().border_color(c.border)
      .children(options.options.map((option, index) => {
        const selected = option.value === value;
        return Button.new(`ins-${field}-option-${index}`)
          .h(28).px(8).gap(G.sm).items_center().rounded(R.control)
          .selected(selected)
          .set_position(index + 1, options.options.length)
          .cursor_pointer()
          .when(selected, (el) => el.bg(c.selected))
          .when(!selected, (el) => el.hover((style) => style.bg(c.subtle)))
          .focus((style) => style.bg(c.selected))
          .accessibility_label(option.label)
          .on_click((_event, clickCx) => {
            this.openFilter = null;
            this.openOptions = null;
            onPick(option.value, clickCx);
            clickCx.notify();
          })
          .child(div().w(12).text_size(10).text_color(c.accent).child(selected ? "✓" : ""))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().text_size(T.body).text_color(c.text).truncate().hint(option.tooltip || option.label).child(option.label))
            .when(Boolean(option.detail), (el) => el.child(div().text_size(T.label).text_color(c.dim).truncate().child(option.detail))))
          .child(div().text_size(T.label).text_color(c.dim).child(option.meta ?? ""));
      }))
      .when(options.truncated, (el) => el.child(div().p(G.sm).text_size(T.label).text_color(c.dim)
        .child(lang === "zh" ? `按 Token 排序，显示前 ${MAX_FACET_OPTIONS} 项。` : `Showing top ${MAX_FACET_OPTIONS} by tokens.`)));
  }

  emptyNotice(c, config) {
    const s = tr(this.lang());
    const roots = [];
    for (const source of config.sources ?? []) {
      if (source?.enabled === false) continue;
      for (const root of source.roots ?? []) roots.push(root);
    }
    return card(c).gap(G.sm)
      .child(h_flex().items_center().gap(G.sm)
        .child(div().size(8).flex_none().rounded_full().bg(c.accent))
        .child(div().text_size(T.card).font_semibold().text_color(c.text).child(s("noUsageYetTitle"))))
      .child(bodyText(s("noUsageYetBody"), c))
      .when(roots.length > 0, (el) => el.child(v_flex().gap(2)
        .children(roots.slice(0, 4).map((root) => mutedText(root, c)))))
      .child(h_flex().pt(G.xs)
        .child(button("ins-empty-settings", s("openSettingsBtn"), (_event, clickCx) => this.openSettings(clickCx), c, { variant: "outline" })));
  }

  metricStrip(c, lifetime, peak, streaks) {
    const lang = this.lang();
    const requests = Number(lifetime.messages) || 0;
    const cost = Number(lifetime.cost) || 0;
    const s = tr(lang);
    const streakText = (days) => (lang === "zh" ? `${formatInt(days)}天` : `${formatInt(days)}D`);
    const stats = [
      {
        label: s("lifetimeTokens"),
        value: formatCompact(lifetime.total, lang),
        note: `${formatCompact(lifetime.sessions, lang)} ${s("unitSessions")} · ${s("allTime")}`,
        tooltip: `${formatTooltipNumber(lifetime.total, lang)} ${s("unitTokens")} · ${s("inShort")} ${formatTooltipNumber(lifetime.input, lang)} · ${s("outShort")} ${formatTooltipNumber(lifetime.output, lang)}${lifetime.reasoning ? ` · ${formatTooltipNumber(lifetime.reasoning, lang)} ${s("reasoningInsideOutput")}` : ""}`,
      },
      {
        label: s("totalCost"),
        value: formatCost(cost),
        note: requests > 0 ? `${formatCost(cost / requests)} ${s("perReq")}` : s("allTime"),
        tooltip: `${formatCost(cost)} · ${s("allTime")}`,
      },
      {
        label: s("requests"),
        value: formatCompact(requests, lang),
        note: s("allTime"),
        tooltip: `${formatTooltipNumber(requests, lang)} ${s("unitRequests")} · ${formatTooltipNumber(lifetime.sessions, lang)} ${s("unitSessions")}`,
      },
      {
        label: s("peakDay"),
        value: peak.day ? formatCompact(peak.tokens, lang) : "—",
        note: peak.day ? dayLabel(peak.day, { lang }) : s("noRequests"),
        tooltip: peak.day ? `${formatTooltipNumber(peak.tokens, lang)} ${s("unitTokens")} · ${dayLabel(peak.day, { lang })}` : s("noRequests"),
      },
      {
        label: s("longestTask"),
        value: formatDuration(lifetime.longestTaskMs, lang),
        note: lifetime.longestTaskMs > 0 ? s("observedSpan") : "—",
        tooltip: lifetime.longestTaskMs > 0 ? `${formatInt(lifetime.longestTaskMs)} ms` : "—",
      },
      {
        label: s("longestStreak"),
        value: streakText(streaks.longest),
        tooltip: streakText(streaks.longest),
      },
      {
        label: s("currentStreak"),
        value: streakText(streaks.current),
        color: streaks.current > 0 ? c.accent : c.text,
        tooltip: streakText(streaks.current),
      },
    ];

    const width = this.width || 960;
    const singleRow = width >= 720;
    const compact = singleRow && width < 980;
    const metricSize = compact ? 18 : 20;
    const colPadL = compact ? G.sm : G.lg;
    const colPadR = compact ? G.xs : G.sm;

    // One summary band with hairline dividers instead of separate boxes.
    const stat = (item, divided, isLast) => v_flex().flex_1().min_w(0).gap(2)
      .when(divided, (el) => el.border_l(1).border_color(c.border).pl(colPadL))
      .when(!isLast, (el) => el.pr(colPadR))
      .child(metaLabel(item.label, c).truncate())
      .child(div().text_size(metricSize).font_semibold().text_color(item.color ?? c.text).truncate()
        .hint(item.tooltip).child(item.value))
      .when(Boolean(item.note), (el) => el.child(mutedText(item.note, c).truncate()));
    const row = (items) => h_flex().w_full().items_start()
      .children(items.map((item, index) => stat(item, index > 0, index === items.length - 1)));

    if (singleRow) return card(c, G.md).child(row(stats));
    const perRow = width >= 480 ? 4 : 2;
    const band = card(c);
    for (let start = 0; start < stats.length; start += perRow) {
      if (start > 0) band.child(div().w_full().h(1).bg(c.border));
      band.child(row(stats.slice(start, start + perRow)));
    }
    return band;
  }

  // The day breakdown sits inside the same card, right under the grid: picking
  // a day shows its numbers where the eye already is.
  // The detail under the heatmap shows the day under the pointer, and today
  // (or, for a past year, that year's last day) when the pointer is elsewhere.
  // Hovering only changes which precomputed day is read, so it needs no
  // round trip to the helper and draws nothing in a layer above the page.
  heatmapCardWithDetail(c, config, derived) {
    const { heatmap, selectedDay } = derived;
    const days = new Set((heatmap.weeks ?? []).flatMap((week) => week.days ?? []).filter((d) => !d.future).map((d) => d.date));
    const hovered = this.hoveredHeatCell && days.has(this.hoveredHeatCell) ? this.hoveredHeatCell : null;
    const shownDay = hovered ?? selectedDay;
    const fromDetails = dayDetailOf(derived.dayDetails, shownDay);
    // The default day also comes with the helper's own figures, which a
    // payload written before per-day details existed still carries.
    const useSelected = !hovered && !derived.dayDetails;
    const detail = this.tokenDetailCard(c, shownDay, derived.today,
      useSelected ? derived.selectedTotals : fromDetails.totals,
      useSelected ? derived.selectedTop : fromDetails.top,
      useSelected ? derived.selectedTopAgent : fromDetails.agent,
      derived.lifetime, derived.lifetimeTop, derived.lifetimeTopAgent);
    return this.heatmapCard(c, config, heatmap, shownDay, detail);
  }

  heatmapCard(c, config, heatmap, selectedDay, detail = null) {
    const lang = this.lang();
    const s = tr(lang);
    const dark = isDarkTheme(c);
    const palette = PALETTES.includes(config.palette) ? config.palette : "blue";
    const metrics = heatmapMetrics(this.width, heatmap.weeks.length, Number(settings().zoom) || 1, this.heatmapRowPx);
    const cell = metrics.cell;
    const weekWidth = metrics.weekWidth;
    // Too narrow for every week: draw only the newest ones that fit, rather than
    // overflowing the row (an overflowing flex child is not reliably end-aligned,
    // which hid the current week).
    const shown = fitHeatmapWeeks(heatmap, metrics.fitWeeks);
    const contentWidth = metrics.contentWidth - (heatmap.weeks.length - shown.weeks.length) * weekWidth;
    // A one-week leading partial month is narrow, so keep the span but omit text that would wrap.
    const months = shown.months.map((month) => div().w(month.span * weekWidth).flex_none()
      .text_size(9.5).text_color(c.dim)
      .when(month.span >= 2, (el) => el.whitespace_nowrap().child(
        month.month ? monthLabel(`${month.month}-01`, lang) : month.label,
      )));
    const weekLabels = weekdayLabels(heatmap.weekStartsOn, lang).map((label) => div().h(cell).text_size(9)
      .text_color(c.dim).child(label));

    const cellRadius = Math.max(4, Math.round(cell * 0.34));
    const cellElement = (dayCell) => {
      const color = dayCell.future
        ? c.muted
        : dayCell.level > 0 ? heatColor(dayCell.level, palette, dark) : c.muted;
      // Entering a day shows it below; leaving a day does nothing, so the
      // gaps between cells don't flash back to today. Leaving the whole grid
      // (its own on_hover below) does.
      return div().id(`ins-cell-${dayCell.date}`).size(cell).flex_none().rounded(cellRadius).bg(color)
        .opacity(dayCell.future ? 0.3 : 1)
        .when(!dayCell.future, (el) => el
          .hover((style) => style.opacity(0.8))
          .on_hover((on, hoverCx) => {
            if (on && this.hoveredHeatCell !== dayCell.date) {
              this.hoveredHeatCell = dayCell.date;
              hoverCx.notify();
            }
          }))
        .when(dayCell.date === selectedDay, (el) => el.border_1().border_color(c.ring));
    };
    const weekElements = shown.weeks.map((week) => v_flex().gap(CELL_GAP).children(week.days.map(cellElement)));
    const grid = v_flex().flex_none().gap(G.xs)
      .child(h_flex().h(15).children([
        div().w(DAY_LABEL_WIDTH + CELL_GAP).flex_none(),
        ...months,
      ]))
      .child(h_flex().gap(CELL_GAP).items_start()
        .child(v_flex().w(DAY_LABEL_WIDTH).flex_none().gap(CELL_GAP).children(weekLabels))
        .child(h_flex().id("ins-heat-days").gap(CELL_GAP).children(weekElements)
          .on_hover((on, hoverCx) => {
            if (!on && this.hoveredHeatCell) {
              this.hoveredHeatCell = null;
              hoverCx.notify();
            }
          })));

    // The legend spans the card's inner width, the same as the grid's row, so
    // its measured width is what the grid is fitted to.
    const legend = h_flex().id("ins-heat-legend").w_full().flex_wrap().gap(G.sm).items_center().justify_end()
      .on_size_change((size, sizeCx) => {
        if (Math.abs((this.heatmapRowPx || 0) - size.width) < 1) return;
        this.heatmapRowPx = size.width;
        sizeCx.notify();
      })
      .child(mutedText(s("less"), c))
      .children([0, 1, 2, 3, 4].map((level) => div().size(11).rounded(4)
        .bg(level === 0 ? c.muted : heatColor(level, palette, dark))))
      .child(mutedText(s("more"), c))
      .child(mutedText(windowTotalLabel(heatmap.windowTotal, lang), c));

    return card(c).gap(G.md)
      .child(h_flex().w_full().flex_wrap().gap(G.sm).items_center().justify_between()
        .child(cardHeader(s("tokensHistory"), null, c))
        .child(segmented("ins-heat-mode", [
          { key: "daily", label: s("heatDaily") },
          { key: "weekly", label: s("heatWeekly") },
          { key: "cumulative", label: s("heatCumulative") },
        ], this.heatmapMode, (key, changeCx) => {
          this.heatmapMode = key;
          this.scheduleSections(["stats"], changeCx, { force: true });
        }, c)))
      // The latest data matters most: a narrow view draws only the newest weeks
      // (fitHeatmapWeeks), so the grid always fits and is simply centered.
      .child(h_flex().w_full().overflow_hidden().justify_center().child(grid))
      .child(legend)
      .when(Boolean(detail), (el) => el.child(div().w_full().h(1).bg(c.border)).child(detail));
  }

  tokenDetailCard(c, selectedDay, today, selectedTotals, selectedTop, selectedAgent, lifetime, lifetimeTop, lifetimeAgent) {
    const lang = this.lang();
    const s = tr(lang);
    const column = (label, totals, top, agentId) => {
      const parts = [
        { key: "input", label: s("input"), value: totals?.input ?? 0, color: TOKEN_PART_COLORS.input },
        { key: "output", label: s("output"), value: totals?.output ?? 0, color: TOKEN_PART_COLORS.output },
        { key: "cacheWrite", label: s("cacheWriteLabel"), value: totals?.cacheWrite ?? 0, color: TOKEN_PART_COLORS.cacheWrite },
        { key: "cacheRead", label: s("cacheReadLabel"), value: totals?.cacheRead ?? 0, color: TOKEN_PART_COLORS.cacheRead },
      ];
      const sum = parts.reduce((acc, part) => acc + part.value, 0);
      const logo = top ? usageLogo(top.name, top.provider) : null;
      const hit = formatHitRate(totals?.input ?? 0, totals?.cacheRead ?? 0);
      const hitTip = `${formatTooltipNumber(totals?.cacheRead ?? 0, lang)} / ${formatTooltipNumber((totals?.input ?? 0) + (totals?.cacheRead ?? 0), lang)}`;

      // The leaders, in full: the agent as its icon, then the model's logo and name.
      const leaders = h_flex().flex_none().items_center().gap(6)
        .when(Boolean(agentId), (el) => el.child(div().flex_none()
          .hint(`${s("topAgent")} · ${agentDisplayName(agentId, lang)}`)
          .child(agentIcon(agentId, 14, c))))
        .when(Boolean(agentId && top), (el) => el.child(div().w(1).h(12).bg(c.border)))
        .when(Boolean(top), (el) => el.child(h_flex().flex_none().items_center().gap(5)
          .hint(`${s("topModel")} · ${modelDisplayName(top.name, lang)} · ${top.sublabel}`)
          .when(Boolean(logo), (row) => row.child(svg(`mods/${MOD}/logos/${logo}`).size(12).flex_none().text_color(c.mutedForeground)))
          .child(div().text_size(T.small).font_medium().text_color(c.text).whitespace_nowrap().child(modelDisplayName(top.name, lang)))))
        .when(!top && !agentId, (el) => el.child(mutedText("—", c)));

      return v_flex().flex_1().min_w(0).gap(8)
        .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap_x(G.md).gap_y(4)
          .child(h_flex().items_center().gap(6)
            .child(metaLabel(label, c))
            .child(div().text_size(T.body).font_semibold().text_color(c.text)
              .hint(`${formatTooltipNumber(totals?.total ?? 0, lang)} ${s("unitTokens")}`)
              .child(formatCompact(totals?.total ?? 0, lang)))
            .child(div().text_size(T.label).text_color(c.dim).hint(hitTip).child(`${s("cacheHit")} ${hit}`)))
          .child(leaders))
        .child(h_flex().w_full().h(8).flex_none().gap(2).rounded_full().overflow_hidden().bg(c.muted)
          .children(parts.filter((part) => part.value > 0).map((part) => div().h_full()
            .flex_grow(Math.max(0.001, part.value)).bg(part.color)
            .hint(`${part.label} · ${formatTooltipNumber(part.value, lang)} (${sharePct(sum > 0 ? part.value / sum : 0)})`))))
        .child(h_flex().w_full().flex_wrap().gap_x(G.md).gap_y(2).items_center()
          .children(parts.map((part) => h_flex().items_center().gap(4)
            .hint(`${part.label}: ${formatTooltipNumber(part.value, lang)} ${s("unitTokens")}`)
            .child(div().size(6).flex_none().rounded_full().bg(part.color))
            .child(div().text_size(T.label).text_color(c.mutedForeground).child(part.label))
            .child(div().text_size(T.label).font_medium().text_color(c.text).child(formatCompact(part.value, lang)))
            .child(div().text_size(T.label).text_color(c.dim).child(sharePct(sum > 0 ? part.value / sum : 0))))));
    };

    const dayHeading = selectedDay === today ? s("periodToday") : dayLabel(selectedDay, { weekday: true, lang });
    const wide = (this.width || 960) >= QUICK_THREE_UP_MIN_W;
    const left = column(s("allTime"), lifetime, lifetimeTop, lifetimeAgent);
    const right = column(dayHeading, selectedTotals, selectedTop, selectedAgent);
    return wide
      ? h_flex().w_full().items_start().gap(G.lg)
        .child(left)
        .child(div().w(1).self_stretch().flex_none().bg(c.border))
        .child(right)
      : v_flex().w_full().gap(G.md)
        .child(left)
        .child(div().w_full().h(1).bg(c.border))
        .child(right);
  }

  modelChartCard(c, series) {
    const lang = this.lang();
    const s = tr(lang);
    const metric = series.metric ?? this.modelMetric ?? "tokens";
    const weeks = series.weeks;
    const maxTotal = series.maxTotal || 0;
    const colors = modelColorMap(series.models);
    const axisWidth = metric === "cost" ? 42 : lang === "zh" ? 40 : 28;
    const formatAxis = (value) => (metric === "cost" ? formatCostCompact(value, lang) : formatCompact(value, lang));
    const formatAmount = (value) => (metric === "cost"
      ? formatCost(value)
      : metric === "requests"
        ? `${formatCompact(value, lang)} ${s("unitRequests")}`
        : `${formatCompact(value, lang)} ${s("unitTokens")}`);
    const scopeLabel = series.period && series.period !== "all"
      ? rangeLabel(series.period, lang)
      : weeksSpanLabel(weeks.length, lang);
    const subtitle = metric === "cost"
      ? `${scopeLabel} · ${formatCost(series.windowTotal)}`
      : metric === "requests"
        ? `${scopeLabel} · ${formatCompact(series.windowTotal, lang)} ${s("unitRequests")}`
        : `${scopeLabel} · ${formatCompact(series.windowTotal, lang)} ${s("unitTokens")} · ${series.includeCache ? s("cacheIncluded") : s("cacheExcluded")}`;

    const bar = (week) => v_flex().flex_1().min_w(0).h(CHART_HEIGHT).justify_end()
      .hint(`${chartBucketTitle(week, series.granularity, lang)} · ${formatAmount(week.total)}`)
      .when(week.total > 0 && maxTotal > 0, (el) => el.child(
        v_flex().w_full().flex_none().h(Math.max(2, Math.round((week.total / maxTotal) * CHART_HEIGHT)))
          .children(week.segments.map((segment) => {
            const amount = segment.value ?? segment.tokens ?? 0;
            return div().w_full().flex_grow(Math.max(0.001, amount))
              .bg(colors.get(segment.name) ?? OTHER_CHART_COLOR)
              .hint(`${modelDisplayName(segment.name, lang)} · ${formatAmount(amount)}`);
          })),
      ));

    const axisLabel = (text) => div().text_size(9).text_color(c.dim).whitespace_nowrap().child(text);
    const legend = h_flex().w_full().flex_wrap().gap_x(G.lg).gap_y(G.xs).items_center()
      .children(series.models.map((name) => {
        const display = modelDisplayName(name, lang);
        return h_flex().items_center().gap(G.xs)
          .child(div().size(8).flex_none().rounded_full().bg(colors.get(name) ?? OTHER_CHART_COLOR))
          .child(div().max_w(180).truncate().text_size(T.label).text_color(c.mutedForeground).hint(display).child(display));
      }));

    return card(c).gap(G.md)
      .child(cardHeader(s("topModels"), subtitle, c))
      .when(maxTotal === 0, (el) => el.child(div().py(G.lg).text_size(T.body).text_color(c.mutedForeground)
        .child(s("noModelUsageWindow"))))
      .when(maxTotal > 0, (el) => el.child(v_flex().w_full().gap(G.sm)
        .child(h_flex().w_full().gap(G.sm).items_end()
          .child(v_flex().w(axisWidth).flex_none().h(CHART_HEIGHT).justify_between().children([
            axisLabel(formatAxis(maxTotal)),
            axisLabel(formatAxis(maxTotal / 2)),
            axisLabel(metric === "cost" ? "$0" : "0"),
          ]))
          .child(h_flex().flex_1().min_w(0).gap(CELL_GAP).items_end().children(weeks.map(bar))))
        .child(h_flex().w_full().gap(G.sm)
          .child(div().w(axisWidth).flex_none())
          .child(h_flex().flex_1().min_w(0).gap(CELL_GAP).children(weeks.map((week, index) => div()
            .flex_1().min_w(0).text_size(9).text_color(c.dim).whitespace_nowrap()
            .child(chartXLabel(weeks, index, series.granularity, lang))))))
        .child(legend)));
  }

  leaderboardCard(c, leaders, range, series = null) {
    const lang = this.lang();
    const s = tr(lang);
    const metric = leaders.metric ?? this.modelMetric ?? "tokens";
    const rawEntries = leaders.entries ?? [];
    const sortBy = this.leaderboardSort === "ttft" || this.leaderboardSort === "speed" ? this.leaderboardSort : "default";
    const allEntries = sortBy === "default"
      ? rawEntries
      : [...rawEntries].sort((a, b) => {
        if (sortBy === "ttft") {
          const av = a.timing?.ttftP50Ms ?? Infinity;
          const bv = b.timing?.ttftP50Ms ?? Infinity;
          return av - bv || a.rank - b.rank;
        }
        const av = a.timing?.tokensPerSec ?? -1;
        const bv = b.timing?.tokensPerSec ?? -1;
        return bv - av || a.rank - b.rank;
      });
    const PAGE_SIZE = 5;
    const ROW_H = 34;
    const paged = paginate(allEntries, this.leaderboardPage, PAGE_SIZE);
    const entries = paged.items;
    // Chart colors first, so a model matches its band in the chart above.
    const chartColors = modelColorMap(series?.models ?? []);
    const allColors = modelColorMap(allEntries.map((entry) => entry.name));
    const colorOf = (name) => chartColors.get(name) ?? allColors.get(name) ?? OTHER_CHART_COLOR;
    const sparks = leaders.groupBy === "model" ? series?.sparks ?? null : null;
    const buckets = series?.weeks ?? [];

    const changeLabel = (entry) => {
      if (entry.change.kind === "none") return "";
      if (entry.change.kind === "new") return s("newBadge");
      if (entry.change.kind === "up") return `↑${entry.change.label}`;
      if (entry.change.kind === "down") return `↓${entry.change.label}`;
      return entry.change.label;
    };

    const primaryTextOf = (value) => (metric === "cost"
      ? formatCost(value)
      : `${formatCompact(value, lang)} ${s(metric === "requests" ? "unitRequests" : "unitTokens")}`);
    const primaryShort = (entry) => (metric === "cost"
      ? formatCost(entry.cost ?? entry.value ?? 0)
      : formatCompact(metric === "requests" ? entry.requests ?? entry.messages ?? 0 : entry.tokens, lang));
    const primaryTooltip = (entry) => {
      if (metric === "cost") return formatCost(entry.cost ?? entry.value ?? 0);
      if (metric === "requests") return `${formatTooltipNumber(entry.requests ?? entry.messages ?? 0, lang)} ${s("unitRequests")}`;
      return `${formatTooltipNumber(entry.tokens, lang)} ${s("unitTokens")}`;
    };
    const previousTooltip = (entry) => {
      if (entry.change.kind === "none") return s("noPreviousPeriod");
      if (metric === "cost") return `${s("previousPrefix")} ${formatCost(entry.previous ?? 0)}`;
      if (metric === "requests") return `${s("previousPrefix")} ${formatTooltipNumber(entry.previous ?? 0, lang)} ${s("unitRequests")}`;
      return `${s("previousPrefix")} ${formatTooltipNumber(entry.previous ?? 0, lang)} ${s("unitTokens")}`;
    };
    const ttftTooltip = (tm) => {
      if (!tm || tm.ttftP50Ms == null) return null;
      const lines = [
        s("ttftDetailTip")
          .replace("{p50}", formatLatencyMs(tm.ttftP50Ms))
          .replace("{p95}", formatLatencyMs(tm.ttftP95Ms))
          .replace("{avg}", formatLatencyMs(tm.ttftAvgMs))
          .replace("{n}", formatInt(tm.ttftSamples)),
      ];
      if (tm.avgLatencyMs > 0) {
        lines.push(s("avgLatencyNote").replace("{lat}", formatLatencyMs(tm.avgLatencyMs)));
      }
      return lines.join("\n");
    };
    const speedTooltip = (tm) => {
      if (!tm || tm.tokensPerSec == null) return null;
      const tpsText = formatTps(tm.tokensPerSec, { estimated: tm.tpsEstimated });
      const key = tm.tpsEstimated ? "speedEstDetailTip" : "speedDetailTip";
      const lines = [
        s(key)
          .replace("{tps}", tpsText)
          .replace("{out}", formatCompact(tm.tpsOutTokens, lang))
          .replace("{dur}", formatDuration(tm.tpsDurationMs, lang))
          .replace("{n}", formatInt(tm.tpsSamples)),
      ];
      if (tm.avgLatencyMs > 0) {
        lines.push(s("avgLatencyNote").replace("{lat}", formatLatencyMs(tm.avgLatencyMs)));
      }
      return lines.join("\n");
    };

    const rLabel = rangeLabel(range.period, lang);
    const overallTimingParts = [];
    if (leaders.timing?.ttftP50Ms != null) {
      overallTimingParts.push(`${s("modelColTtft")} ${formatLatencyMs(leaders.timing.ttftP50Ms)}`);
    }
    if (leaders.timing?.tokensPerSec != null) {
      overallTimingParts.push(formatTps(leaders.timing.tokensPerSec, { estimated: leaders.timing.tpsEstimated }));
    }
    const timingSuffix = overallTimingParts.length > 0 ? ` · ${overallTimingParts.join(" · ")}` : "";
    const headerSummary = (metric === "cost"
      ? `${rLabel} · ${formatCost(leaders.totalCost ?? leaders.totalValue ?? 0)} · ${formatCompact(leaders.totalSessions, lang)} ${s("unitSessions")}`
      : metric === "requests"
        ? `${rLabel} · ${formatCompact(leaders.totalRequests ?? leaders.totalValue ?? 0, lang)} ${s("unitRequests")} · ${formatCompact(leaders.totalSessions, lang)} ${s("unitSessions")}`
        : `${rLabel} · ${formatCompact(leaders.totalTokens, lang)} ${s("unitTokens")} · ${formatCompact(leaders.totalSessions, lang)} ${s("unitSessions")}`)
      + timingSuffix;

    // One row per model: who, its own-scale trend, then the numbers that
    // compare across rows (amount, share, cost, cost per million tokens,
    // cache hit, TTFT, output speed), the agents that used it and the change
    // from last period.
    const nameW = (this.width || 960) < 920 ? 184 : 216;
    const COL = { value: 70, share: 42, cost: 58, unit: 54, hit: 42, ttft: 52, speed: 62, agents: 48, change: 48 };
    const colHead = (text, w, tip = null, sortKey = null) => {
      const active = sortKey != null && sortBy === sortKey;
      const suffix = active ? (sortKey === "ttft" ? " ↑" : " ↓") : "";
      const el = div().w(w).flex_none().text_right().text_size(T.label)
        .text_color(active ? c.accent : c.dim)
        .when(active, (e) => e.font_medium())
        .when(Boolean(tip), (e) => e.hint(tip));
      if (sortKey) {
        return el.id(`ins-leader-sort-${sortKey}`).cursor_pointer()
          .hover((st) => st.text_color(c.text))
          .on_click((_e, clickCx) => {
            this.leaderboardSort = this.leaderboardSort === sortKey ? "default" : sortKey;
            this.leaderboardPage = 0;
            clickCx.notify();
          })
          .child(`${text}${suffix}`);
      }
      return el.child(text);
    };
    const primaryHead = div().id("ins-leader-sort-default").w(COL.value).flex_none().text_right().text_size(T.label)
      .text_color(sortBy === "default" ? c.dim : c.mutedForeground)
      .when(sortBy !== "default", (e) => e.cursor_pointer().hover((st) => st.text_color(c.text))
        .on_click((_e, clickCx) => {
          this.leaderboardSort = "default";
          this.leaderboardPage = 0;
          clickCx.notify();
        }))
      .child(s(metric === "cost" ? "projColCost" : metric === "requests" ? "requests" : "projColTokens"));
    const head = h_flex().w_full().h(20).items_center().gap(G.sm).border_b(1).border_color(c.border)
      .child(div().w(nameW).flex_none().child(metaLabel(s("modelColModel"), c)))
      .child(div().flex_1().min_w(0).child(metaLabel(s("trendOwnScale"), c)))
      .child(primaryHead)
      .child(colHead(s("trendShare"), COL.share))
      .child(colHead(s("projColCost"), COL.cost))
      .child(colHead(s("modelColUnit"), COL.unit, s("modelColUnitTip")))
      .child(colHead(s("hitShort"), COL.hit))
      .child(colHead(s("modelColTtft"), COL.ttft, s("modelColTtftTip"), "ttft"))
      .child(colHead(s("modelColSpeed"), COL.speed, s("modelColSpeedTip"), "speed"))
      .child(colHead("Agent", COL.agents))
      .child(colHead(s("modelColChange"), COL.change));

    const bucketTitles = buckets.map((b) => chartBucketTitle(b, series.granularity, lang));
    const row = (entry, idx) => {
      const logo = usageLogo(entry.name, entry.provider);
      const color = colorOf(entry.name);
      const values = sparks?.[entry.name] ?? null;
      const unit = entry.tokens > 0 ? entry.cost / (entry.tokens / 1e6) : null;
      const tm = entry.timing ?? null;
      const ttftVal = formatLatencyMs(tm?.ttftP50Ms);
      const speedVal = formatTps(tm?.tokensPerSec, { estimated: tm?.tpsEstimated, short: true });
      const ttftTip = ttftTooltip(tm);
      const speedTip = speedTooltip(tm);
      const displayRank = sortBy === "default" ? entry.rank : (paged.start + idx + 1);
      return h_flex().id(`ins-leader-${paged.start + idx}`).w_full().h(ROW_H).flex_none().items_center().gap(G.sm)
        .border_b(1).border_color(c.border)
        .child(h_flex().w(nameW).flex_none().min_w(0).items_center().gap(8)
          .child(div().w(20).flex_none().text_size(T.label).text_color(c.dim).child(`${displayRank}`))
          .child(h_flex().size(22).flex_none().rounded(R.control).bg(c.secondary).border_1().border_color(c.border)
            .items_center().justify_center()
            .child(logo
              ? svg(`mods/${MOD}/logos/${logo}`).size(12).text_color(c.mutedForeground)
              : div().text_size(8).font_semibold().text_color(c.mutedForeground).child(initials(entry.name))))
          .child(div().size(7).flex_none().rounded_full().bg(color))
          .child(div().min_w(0).truncate().text_size(T.small).font_medium().text_color(c.text)
            .hint(`${modelDisplayName(entry.name, lang)} · ${entry.sublabel}`).child(modelDisplayName(entry.name, lang))))
        .child(values
          ? sparkline({
            id: `ins-leader-spark-${paged.start + idx}`, values, color, c, height: ROW_H - 12,
            tipFor: (i) => `${entry.name} · ${bucketTitles[i]} · ${primaryTextOf(values[i])}`,
          })
          : div().flex_1().min_w(0))
        .child(div().w(COL.value).flex_none().text_right().text_size(T.small).font_semibold().text_color(c.text)
          .hint(primaryTooltip(entry)).child(primaryShort(entry)))
        .child(div().w(COL.share).flex_none().text_right().text_size(T.label).text_color(c.mutedForeground).child(sharePct(entry.share)))
        .child(div().w(COL.cost).flex_none().text_right().text_size(T.label).text_color(c.mutedForeground).child(formatCost(entry.cost)))
        .child(div().w(COL.unit).flex_none().text_right().text_size(T.label).text_color(c.mutedForeground)
          .child(unit === null ? "—" : formatCost(unit)))
        .child(div().w(COL.hit).flex_none().text_right().text_size(T.label).text_color(c.mutedForeground)
          .child(entry.cacheHitRate == null ? "—" : sharePct(entry.cacheHitRate)))
        .child(div().w(COL.ttft).flex_none().text_right().text_size(T.label).whitespace_nowrap()
          .text_color(ttftVal === "—" ? c.dim : (sortBy === "ttft" ? c.text : c.mutedForeground))
          .when(sortBy === "ttft" && ttftVal !== "—", (e) => e.font_medium())
          .when(Boolean(ttftTip), (e) => e.hint(ttftTip))
          .child(ttftVal))
        .child(div().w(COL.speed).flex_none().text_right().text_size(T.label).whitespace_nowrap()
          .text_color(speedVal === "—" ? c.dim : (sortBy === "speed" ? c.text : c.mutedForeground))
          .when(sortBy === "speed" && speedVal !== "—", (e) => e.font_medium())
          .when(Boolean(speedTip), (e) => e.hint(speedTip))
          .child(speedVal))
        .child(h_flex().w(COL.agents).flex_none().justify_end().gap(3)
          .children((entry.agents ?? []).slice(0, 3).map((id) => div().id(`ins-leader-agent-${paged.start + idx}-${id}`)
            .hint(agentDisplayName(id, lang)).child(agentIcon(id, 12, c)))))
        .child(div().w(COL.change).flex_none().text_right().text_size(T.label)
          .text_color(entry.change.kind === "none" ? c.dim : changeColor(entry.change, c))
          .hint(previousTooltip(entry))
          .child(entry.change.kind === "none" ? "—" : changeLabel(entry)));
    };

    const empty = v_flex().w_full().h(PAGE_SIZE * ROW_H).items_center().justify_center().gap(G.sm)
      .child(div().text_size(12).font_medium().text_color(c.text).child(s("noModelUsageRange")))
      .child(button("ins-leaders-all", s("rangeAll"), (_event, clickCx) => {
        this.leaderboardPage = 0;
        this.setPeriod("all", clickCx);
        clickCx.notify();
      }, c, { variant: "outline" }));

    return card(c, G.md, G.sm)
      .child(cardHeader(s("leaderboardTitle"), headerSummary, c))
      .when(allEntries.length === 0, (el) => el.child(empty))
      .when(allEntries.length > 0, (el) => el.child(v_flex().w_full().min_h(PAGE_SIZE * ROW_H + 20)
        .child(head)
        .children(entries.map(row))))
      .child(pagerBar({
        id: "ins-leaders-pager",
        paged,
        onPage: (page, clickCx) => {
          this.leaderboardPage = page;
          clickCx.notify();
        },
        c,
        lang,
        totalLabel: leaders.totalGroups,
      }));
  }

  statusCard(c, snapshot, config) {
    const lang = this.lang();
    const s = tr(lang);
    const stats = snapshot.stats && typeof snapshot.stats === "object" ? snapshot.stats : null;
    const errors = stats && Number.isFinite(Number(stats.errors)) ? Number(stats.errors) : null;
    const snapshotWarnings = Array.isArray(snapshot.warnings) ? snapshot.warnings : [];
    const localCount = Math.max(0, snapshotWarnings.length - (snapshot.remoteWarnings?.length ?? 0));
    const warnings = [...snapshotWarnings.slice(0, localCount), ...(this.remoteWarnings ?? [])].map(warningText).filter(Boolean);
    const genTime = formatTimestamp(snapshot.generatedAt, { lang }) || "—";
    const scanTime = formatTimestamp(snapshot.lastScanAt, { lang }) || "—";
    const statusSubtitle = lang === "zh"
      ? `生成于 ${genTime} · 上次扫描 ${scanTime}`
      : `Generated ${genTime} · last scan ${scanTime}`;
    const errText = errors === null
      ? s("noScanStats")
      : errors > 0
        ? (lang === "zh" ? `${formatInt(errors)} 个错误` : `${formatInt(errors)} errors`)
        : s("noScanErrors");
    return card(c).gap(G.md)
      .child(h_flex().w_full().flex_wrap().gap(G.sm).items_center().justify_between()
        .child(cardHeader(s("scanStatusTitle"), statusSubtitle, c))
        .child(div().text_size(T.small).text_color(errors > 0 ? c.destructive : errors === 0 ? c.done : c.dim)
          .child(errText)))
      // Status rows follow the same top-aligned contract if a note is added.
      .child(h_flex().w_full().flex_wrap().gap_x(G.lg).gap_y(G.md).items_start()
        .child(statCell(s("filesLabel"), statCount(stats?.files), c, { tooltip: stats?.files === undefined ? s("noScanStats") : `${formatInt(stats.files)} ${s("filesLabel")}` }))
        .child(statCell(s("readLabel"), statCount(stats?.filesRead), c, { tooltip: stats?.filesRead === undefined ? s("noScanStats") : `${formatInt(stats.filesRead)} ${s("readLabel")}` }))
        .child(statCell(s("unchangedLabel"), statCount(stats?.unchangedFiles), c, { tooltip: stats?.unchangedFiles === undefined ? s("noScanStats") : `${formatInt(stats.unchangedFiles)} ${s("unchangedLabel")}` }))
        .child(statCell(s("bytesLabel"), statBytes(stats?.bytesRead), c, { tooltip: stats?.bytesRead === undefined ? s("noScanStats") : `${formatInt(stats.bytesRead)} B` })))
      // Per-source status lives on each source's row above; warnings show only when there are some.
      .when(warnings.length > 0, (el) => el.child(v_flex().w_full().gap(G.xs)
        .child(metaLabel(s("warningsLabel"), c))
        .children(warnings.slice(0, 6).map((warning) => h_flex().w_full().gap(G.sm).items_start()
          .child(div().text_size(10).text_color(c.destructive).child("!"))
          .child(div().flex_1().min_w(0).text_size(T.small).text_color(c.mutedForeground).child(warning))))
        .when(warnings.length > 6, (el) => el.child(mutedText(
          lang === "zh" ? `另有 ${warnings.length - 6} 条警告` : `+${warnings.length - 6} more warnings`, c)))));
  }

  settingsView(c) {
    const config = normalizeConfig(this.configDraft ?? this.snapshot?.config ?? {});
    const prefs = effectivePrefs(savedPrefs(), props());
    const textInput = (state) => controlInput(Input.new(state).w_full(), c);

    const s = tr(prefs.language);
    // One line per source: switch, name, then its folders, in a single list.
    const sourceRows = (config.sources ?? []).map((source, index) => {
      const key = sourceKey(source, index);
      const state = this.sourceInputs.get(key);
      const name = source?.label || source?.adapter || `Source ${index + 1}`;
      return h_flex().w_full().items_center().gap(G.md).px(12).py(8)
        .when(index > 0, (el) => el.border_t(1).border_color(c.border))
        .child(toggleSwitch(`ins-source-${index}`, source?.enabled !== false, (checked) => this.updateDraft((draft) => {
          const target = (draft.sources ?? []).find((item, itemIndex) => sourceKey(item, itemIndex) === key);
          if (target) target.enabled = checked;
        }), c, { label: `${name} enabled` }))
        .child(h_flex().w(132).flex_none().min_w(0).items_center().gap(G.sm)
          .when(Boolean(this.snapshot), (el) => {
            const entry = sourceStatEntry(this.snapshot, source);
            const status = entry?.status || (source?.enabled === false ? "disabled" : "enabled");
            const detail = [
              sourceStatusLabel(status, prefs.language),
              status === "disabled" ? "" : sourceStatsText(entry, prefs.language),
            ].filter(Boolean).join(" · ");
            return el.child(div().size(6).flex_none().rounded_full().bg(sourceStatusColor(status, c)).hint(detail));
          })
          .child(div().min_w(0).truncate().child(fieldLabel(name, c))))
        .child(div().flex_1().min_w(0)
          .when(Boolean(state), (el) => el.child(textInput(state)))
          .when(!state, (el) => el.child(mutedText(rootsText(source) || s("noRoots"), c).truncate())));
    });

    const sourcesCard = card(c).gap(G.sm)
      .child(cardHeader(s("cardSourcesTitle"), s("cardSourcesDesc"), c))
      .when(sourceRows.length === 0, (el) => el.child(mutedText(s("noSources"), c)))
      .when(sourceRows.length > 0, (el) => el.child(v_flex().w_full().rounded(R.control).bg(c.muted)
        .border_1().border_color(c.border).children(sourceRows)));

    const scanCard = this.snapshot ? this.statusCard(c, this.snapshot, config) : null;

    return renderUnifiedSettings({
      c,
      section: this.settingsSection,
      onSelectSection: (key, cx) => {
        if (key !== "subscriptions") this.setApiPopover(null, cx);
        if (key !== this.settingsSection) this.maskProviderKeys();
        this.settingsSection = key;
        if (key === "sync") {
          this.ensureSyncConfigLoaded(cx);
        }
        if (key === "subscriptions") {
          this.loadProviderKeys(cx);
          this.loadAgyAccounts(cx);
        }
        cx.notify();
      },
      prefs,
      providers: this.providers,
      agyAccounts: this.agyAccounts,
      agyAccountsLoading: this.agyAccountsLoading,
      agyAccountError: this.agyAccountError,
      agyBusy: agyBusyState(),
      apiCatalog: this.providerCatalog.filter(isApiQuota),
      apiDraft: this.apiDraft,
      apiPopover: this.apiPopover,
      setApiPopover: (next, cx) => this.setApiPopover(next, cx),
      subHover: this.subHover,
      subDrag: this.subDrag,
      reorder: {
        hover: (key, on, cx) => this.setSubHover(key, on, cx),
        start: (list, id, ids, cx) => this.startSubDrag(list, id, ids, cx),
        track: (id, bounds) => this.trackSubDrag(id, bounds),
        move: (event, cx) => this.moveSubDrag(event, cx),
        end: (cx) => this.endSubDrag(cx),
      },
      providerStates: limitStates(),
      providerKeys: this.providerKeys,
      chooseApiProvider: (id, cx) => this.chooseApiProvider(id, cx),
      editApiProvider: (id, cx) => this.editApiProvider(id, cx),
      cancelApiProvider: (id, cx) => this.cancelApiProvider(id, cx),
      defaultApiProvider: (id, cx) => {
        const p = this.providers.find((entry) => entry.id === id && isApiQuota(entry));
        if (!p) return;
        setShared(KEY_API_ACCOUNTS, setDefaultApiAccount(shared(KEY_API_ACCOUNTS), apiVendorOf(p), id));
        cx.notify();
      },
      saveProviderKey: (id, remove, cx) => this.saveProviderKey(id, remove, cx),
      toggleProviderKey: (id, cx) => {
        const field = this.providerKeys.get(id);
        if (!field) return;
        this.setProviderKeyVisible(field, !field.revealed);
        cx.notify();
      },
      limitsAct: this.limitsAct,
      config,
      refreshInput: this.refreshInput,
      configEditor: this.configEditor,
      configDirty: this.configDirty,
      saving: this.saving,
      busy: this.busy(),
      saveError: this.saveError,
      saveMessage: this.saveMessage,
      statsAct: {
        setPref: (mutator, cx) => {
          this.updateDraft(mutator);
          if (!this.busy() && this.snapshot) this.saveConfig(cx);
          else if (cx) cx.notify();
        },
        save: (cx) => this.saveConfig(cx),
        format: (cx) => this.formatConfigEditor(cx),
        reset: (cx) => this.resetConfigDraft(cx),
      },
      sync: {
        config: this.syncConfig,
        inputs: this.syncInputs,
        busy: this.syncBusy,
        status: syncStatusState(),
        savedNote: this.syncSavedNote,
      },
      syncAct: {
        toggleEnabled: (cx) => this.toggleWebdavEnabled(cx),
        save: (cx) => this.saveWebdavConfig(cx),
        syncNow: (cx) => this.syncWebdavNow(cx),
        togglePassword: (cx) => {
          if (!this.syncInputs) return;
          this.syncInputs.passwordRevealed = !this.syncInputs.passwordRevealed;
          this.syncInputs.password.set_masked(!this.syncInputs.passwordRevealed);
          cx.notify();
        },
      },
      sourcesCard,
      scanCard,
    });
  }
}
