const listOf = (p, key) => [...(p?.[key] ?? [])];
const BAR_ALIGNS = ["left", "center", "right"];
const DEFAULT_BAR_ALIGN = "left";
const STATS_PERIODS = ["day", "week", "month", "all"];
const DEFAULT_STATS_PERIOD = "day";
const STATS_METRICS = ["tokens", "requests", "cost"];
const DEFAULT_STATS_METRIC = "tokens";
const LANGUAGES = ["en", "zh"];
const DEFAULT_LANGUAGE = "en";
// The two blocks of subscriptions, in their default order.
export const SUB_SECTIONS = ["agents", "api"];
const sectionOrderOf = (list) => {
  const known = (Array.isArray(list) ? list : []).filter((id, i, all) => SUB_SECTIONS.includes(id) && all.indexOf(id) === i);
  return [...known, ...SUB_SECTIONS.filter((id) => !known.includes(id))];
};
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
  order: listOf(p, "order"),
  sectionOrder: sectionOrderOf(p?.sectionOrder),
  spendOnBar: { ...(p?.spendOnBar ?? {}) },
  statsPeriod: STATS_PERIODS.includes(p?.statsPeriod ?? p?.insightsPeriod) ? (p?.statsPeriod ?? p?.insightsPeriod) : DEFAULT_STATS_PERIOD,
  statsMetric: STATS_METRICS.includes(p?.statsMetric ?? p?.insightsMetric) ? (p?.statsMetric ?? p?.insightsMetric) : DEFAULT_STATS_METRIC,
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

// "Always on the bar" for an API key: a vendor's default key is on the bar
// unless hidden; any other key is pinned the way an account is.
export const apiOnBar = (prefs, id, isDefault) => (isDefault ? isShown(prefs, id) : isAlwaysShown(prefs, id));

export function toggleApiOnBar(prefs, id, isDefault) {
  return isDefault ? toggleProvider(prefs, id) : toggleAlwaysShow(prefs, id);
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

export function setStatsPeriod(prefs, period) {
  const n = normalize(prefs);
  return { ...n, statsPeriod: STATS_PERIODS.includes(period) ? period : n.statsPeriod };
}

export function setStatsMetric(prefs, metric) {
  const n = normalize(prefs);
  return { ...n, statsMetric: STATS_METRICS.includes(metric) ? metric : n.statsMetric };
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

// Items the person has placed come first, in their order; the rest keep
// their natural order after them, so a new account lands at the end.
export function byOrder(items, order, idOf = (item) => item.id) {
  const rank = new Map((order ?? []).map((id, i) => [id, i]));
  return items.map((item, i) => [item, i])
    .sort(([a, ia], [b, ib]) => (rank.get(idOf(a)) ?? Infinity) - (rank.get(idOf(b)) ?? Infinity) || ia - ib)
    .map(([item]) => item);
}

// One block's new order: its ids first, everything else placed before keeps
// its place after them (only order within a block matters).
export function setOrder(prefs, ids) {
  const n = normalize(prefs);
  return { ...n, order: [...ids, ...n.order.filter((id) => !ids.includes(id))] };
}

export function setSectionOrder(prefs, sections) {
  return { ...normalize(prefs), sectionOrder: sectionOrderOf(sections) };
}

export const sectionOrder = (prefs) => sectionOrderOf(prefs?.sectionOrder);
