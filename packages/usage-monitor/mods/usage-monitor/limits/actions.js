import { checking, setShared, shared } from "herdr";
import { setStatsTimeZone } from "./io/helpers.js";
import { rememberZone } from "../shared/zone.js";
import { PANEL, hoveredAfter } from "./lib/view.js";
import { KEY_BINDINGS } from "./lib/session-binding.js";
import { openUnifiedTab } from "../shared/nav.js";
import { spendBarOn } from "./lib/settings.js";
import {
  setBarAlign,
  setLanguage,
  setStatsMetric,
  setStatsPeriod,
  toggleAlwaysShow,
  toggleFolded,
  toggleOnBar,
  togglePanel,
  toggleApiOnBar,
  setOrder,
  setSectionOrder,
  toggleProvider,
  toggleShowRemaining,
  toggleSpendOnBar,
  toggleWindow,
} from "./lib/prefs.js";

export const KEY_STATE = "usage-monitor.state";
export const KEY_PROVIDER_KEYS = "usage-monitor.providerKeysRevision";
export const KEY_PREFS = "usage-monitor.prefs";
export const KEY_LEGACY_PREFS = "usage-limits.prefs";
export const KEY_REFRESH = "usage-monitor.refresh";
export const KEY_STATS = "usage-monitor.stats";
export const KEY_SYNC_STATUS = "usage-monitor.syncStatus";
const REFRESH_COOLDOWN_S = 30;
const SESSION_REREAD_ON_OPEN_MS = 10 * 1000;

export const nowS = () => Math.floor(Date.now() / 1000);
export const states = () => shared(KEY_STATE) ?? {};
export const savedPrefs = () => shared(KEY_PREFS) ?? shared(KEY_LEGACY_PREFS) ?? null;
export const statsState = () => shared(KEY_STATS) ?? null;
export const syncStatusState = () => shared(KEY_SYNC_STATUS) ?? null;
export const refreshCooling = () => nowS() - Math.floor((shared(KEY_REFRESH) ?? 0) / 1000) < REFRESH_COOLDOWN_S;

export function providerKeyChanged(id) {
  const revisions = shared(KEY_PROVIDER_KEYS) ?? {};
  const { [id]: _old, ...other } = states();
  setShared(KEY_PROVIDER_KEYS, { ...revisions, [id]: (revisions[id] ?? 0) + 1 });
  setShared(KEY_STATE, other);
}

function sessionActions(view) {
  const reread = (cx) => {
    view.sessionRevision += 1;
    view.readSession(cx);
    cx.notify();
  };
  return {
    togglePicker(cx) {
      view.sessionChoosing = !view.sessionChoosing;
      cx.notify();
    },
    chooseSession(row, cx) {
      const choices = view.sessionChoices;
      if (!view.terminal || !choices?.choices.includes(row)) return;
      setShared(KEY_BINDINGS, { ...(shared(KEY_BINDINGS) ?? {}), [view.terminal]: { pid: choices.pid, identity: choices.identity, id: row.id } });
      view.sessionChoices = null;
      view.sessionChoosing = false;
      reread(cx);
    },
    changeSession(cx) {
      const { [view.terminal]: _dropped, ...bindings } = shared(KEY_BINDINGS) ?? {};
      setShared(KEY_BINDINGS, bindings);
      view.session = null;
      view.sessionManual = false;
      reread(cx);
    },
  };
}

function pointerActions(view) {
  return {
    hoverSection(panel, cx) {
      view.panel = panel;
      if (Date.now() - view.sessionReadAtMs >= SESSION_REREAD_ON_OPEN_MS) view.readSession(cx);
      view.readStats(cx, false);
      cx.notify();
    },
    hoverPanel(on, cx) {
      if (!on && view.hovered != null) {
        view.hovered = null;
        cx.notify();
      }
    },
    hoverHeader(id, on, cx) {
      view.hovered = hoveredAfter(view.hovered, id, on);
      cx.notify();
    },
    resize(size, cx) {
      view.width = size.width;
      cx.notify();
    },
  };
}

function panelActions(view) {
  return {
    show(panel, cx) {
      view.panel = panel;
      if (panel === PANEL.STATS) view.readStats(cx, false);
      cx.notify();
    },
    openSettings(cx) {
      view.open = false;
      view.hovered = null;
      view.panel = PANEL.LIMITS;
      openUnifiedTab("settings");
      cx.notify();
    },
    openFullStats(cx) {
      view.open = false;
      view.hovered = null;
      openUnifiedTab("dashboard");
      cx.notify();
    },
    refresh(cx) {
      if (!refreshCooling()) setShared(KEY_REFRESH, Date.now());
      if (typeof view.readStats === "function") view.readStats(cx, true);
      cx.notify();
    },
    setStatsMachine(machine, cx) {
      view.statsMachine = machine || "all";
      cx.notify();
    },
    fold(id, cx) {
      setShared(KEY_PREFS, toggleFolded(view.prefs(), id));
      cx.notify();
    },
  };
}

function prefsActions(view) {
  const save = (change) => setShared(KEY_PREFS, change(view.prefs()));
  return {
    togglePanel: (id) => save((p) => togglePanel(p, id)),
    toggleAlwaysShow: (id) => save((p) => toggleAlwaysShow(p, id)),
    toggleProvider: (id) => save((p) => toggleProvider(p, id)),
    toggleApiOnBar: (id, isDefault) => save((p) => toggleApiOnBar(p, id, isDefault)),
    setOrder: (ids) => save((p) => setOrder(p, ids)),
    setSectionOrder: (sections) => save((p) => setSectionOrder(p, sections)),
    toggleWindow: (providerId, windowId, offBarByDefault) => save((p) => toggleWindow(p, providerId, windowId, offBarByDefault)),
    toggleSpendBar: (id) => save((p) => toggleSpendOnBar(p, id, spendBarOn(p, states(), id, view.providers))),
    toggleRemaining: () => save(toggleShowRemaining),
    setBarAlign: (align) => save((p) => setBarAlign(p, align)),
    toggleOnBar: (row) => save((p) => toggleOnBar(p, row)),
    setStatsPeriod: (period, cx) => {
      save((p) => setStatsPeriod(p, period));
      if (cx) cx.notify();
    },
    setStatsMetric: (metric, cx) => {
      save((p) => setStatsMetric(p, metric));
      if (cx) cx.notify();
    },
    // "" follows the system clock. Every view re-buckets once the helper
    // reports the new zone (shared/zone.js).
    setTimeZone: (timeZone, cx) => {
      if (!cx || checking()) return;
      cx.spawn(async (later) => {
        const result = await setStatsTimeZone(timeZone);
        if (result?.zone) rememberZone(result.zone);
        later.notify();
      });
    },
    setLanguage: (language, cx) => {
      save((p) => setLanguage(p, language));
      if (cx) cx.notify();
    },
  };
}

export function viewActions(view) {
  return { ...sessionActions(view), ...pointerActions(view), ...panelActions(view), ...prefsActions(view) };
}
