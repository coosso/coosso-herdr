const listOf = (p, key) => [...(p?.[key] ?? [])];
const BAR_ALIGNS = ["left", "center", "right"];
const DEFAULT_BAR_ALIGN = "left";
const INSIGHTS_PERIODS = ["day", "week", "month", "all"];
const DEFAULT_INSIGHTS_PERIOD = "day";
const INSIGHTS_METRICS = ["tokens", "requests", "cost"];
const DEFAULT_INSIGHTS_METRIC = "tokens";
const LANGUAGES = ["en", "zh"];
const DEFAULT_LANGUAGE = "en";
const clampHour = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(23, n)) : 0;
};

const normalize = (p) => ({
  hidden: listOf(p, "hidden"),
  hiddenWindows: listOf(p, "hiddenWindows"),
  shownWindows: listOf(p, "shownWindows"),
  alwaysShow: listOf(p, "alwaysShow"),
  showRemaining: p?.showRemaining === true,
  barAlign: BAR_ALIGNS.includes(p?.barAlign) ? p.barAlign : DEFAULT_BAR_ALIGN,
  sessionOnBar: listOf(p, "sessionOnBar"),
  panelHidden: listOf(p, "panelHidden"),
  folded: listOf(p, "folded"),
  spendOnBar: { ...(p?.spendOnBar ?? {}) },
  insightsPeriod: INSIGHTS_PERIODS.includes(p?.insightsPeriod) ? p.insightsPeriod : DEFAULT_INSIGHTS_PERIOD,
  insightsMetric: INSIGHTS_METRICS.includes(p?.insightsMetric) ? p.insightsMetric : DEFAULT_INSIGHTS_METRIC,
  dayStartHour: clampHour(p?.dayStartHour),
  language: LANGUAGES.includes(p?.language) ? p.language : DEFAULT_LANGUAGE,
});

export function effectivePrefs(saved, layoutPresets) {
  return normalize(saved ?? layoutPresets);
}

const windowKey = (providerId, windowId) => `${providerId}:${windowId}`;

export function isWindowShown(prefs, providerId, windowId, offBarByDefault = false) {
  const key = windowKey(providerId, windowId);
  return offBarByDefault ? (prefs.shownWindows ?? []).includes(key) : !(prefs.hiddenWindows ?? []).includes(key);
}

export function isShown(prefs, providerId, windowId, offBarByDefault = false) {
  if ((prefs.hidden ?? []).includes(providerId)) return false;
  if (windowId == null) return true;
  return isWindowShown(prefs, providerId, windowId, offBarByDefault);
}

const flip = (list, item) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

export const isAlwaysShown = (prefs, providerId) => (prefs?.alwaysShow ?? []).includes(providerId);

export function toggleAlwaysShow(prefs, providerId) {
  const n = normalize(prefs);
  return { ...n, alwaysShow: flip(n.alwaysShow, providerId) };
}

export function toggleProvider(prefs, providerId) {
  return { ...normalize(prefs), hidden: flip(prefs.hidden, providerId) };
}

export function toggleWindow(prefs, providerId, windowId, offBarByDefault = false) {
  const n = normalize(prefs);
  const key = windowKey(providerId, windowId);
  return offBarByDefault ? { ...n, shownWindows: flip(n.shownWindows, key) } : { ...n, hiddenWindows: flip(n.hiddenWindows, key) };
}

export function toggleShowRemaining(prefs) {
  return { ...normalize(prefs), showRemaining: !prefs.showRemaining };
}

export function setBarAlign(prefs, align) {
  const n = normalize(prefs);
  return { ...n, barAlign: BAR_ALIGNS.includes(align) ? align : n.barAlign };
}

export function setInsightsPeriod(prefs, period) {
  const n = normalize(prefs);
  return { ...n, insightsPeriod: INSIGHTS_PERIODS.includes(period) ? period : n.insightsPeriod };
}

export function setInsightsMetric(prefs, metric) {
  const n = normalize(prefs);
  return { ...n, insightsMetric: INSIGHTS_METRICS.includes(metric) ? metric : n.insightsMetric };
}

export function setDayStartHour(prefs, hour) {
  const n = normalize(prefs);
  return { ...n, dayStartHour: clampHour(hour) };
}

export function setLanguage(prefs, language) {
  const n = normalize(prefs);
  return { ...n, language: LANGUAGES.includes(language) ? language : n.language };
}

export const isOnBar = (prefs, row) => prefs.sessionOnBar.includes(row);

export function toggleOnBar(prefs, row) {
  return { ...normalize(prefs), sessionOnBar: flip(prefs.sessionOnBar, row) };
}

export const inPanel = (prefs, id) => !(prefs.panelHidden ?? []).includes(id);

export function togglePanel(prefs, id) {
  const n = normalize(prefs);
  return { ...n, panelHidden: flip(n.panelHidden, id) };
}

export const isFolded = (prefs, providerId) => (prefs.folded ?? []).includes(providerId);

export function toggleFolded(prefs, providerId) {
  const n = normalize(prefs);
  return { ...n, folded: flip(n.folded, providerId) };
}

export function spendOnBar(prefs, providerId, byDefault) {
  const v = prefs.spendOnBar?.[providerId];
  return typeof v === "boolean" ? v : byDefault;
}

export function toggleSpendOnBar(prefs, providerId, current) {
  const n = normalize(prefs);
  return { ...n, spendOnBar: { ...n.spendOnBar, [providerId]: !current } };
}
