import { panes, run, setShared, shared } from "herdr";
import { PANEL, hoveredAfter } from "./lib/view.js";
import { KEY_BINDINGS } from "./lib/session-binding.js";
import { MOD } from "./lib/mod.js";
import { spendBarOn } from "./lib/settings.js";
import {
  setBarAlign,
  setDayStartHour,
  setInsightsMetric,
  setInsightsPeriod,
  toggleFolded,
  toggleOnBar,
  togglePanel,
  toggleProvider,
  toggleShowRemaining,
  toggleSpendOnBar,
  toggleWindow,
} from "./lib/prefs.js";

export const KEY_STATE = "usage-limits.state";
export const KEY_PREFS = "usage-limits.prefs";
export const KEY_REFRESH = "usage-limits.refresh";
export const KEY_INSIGHTS = "usage-limits.insights";
const REFRESH_COOLDOWN_S = 30;
const SESSION_REREAD_ON_OPEN_MS = 10 * 1000;

export const nowS = () => Math.floor(Date.now() / 1000);
export const states = () => shared(KEY_STATE) ?? {};
export const insightsState = () => shared(KEY_INSIGHTS) ?? null;
export const refreshCooling = () => nowS() - Math.floor((shared(KEY_REFRESH) ?? 0) / 1000) < REFRESH_COOLDOWN_S;

function openOrSelectModTab(mod, name, tabProps) {
  const existing = (panes() ?? []).find((p) => p.mod === mod);
  if (existing?.tab) {
    run("tab.select", { id: existing.tab });
    return;
  }
  const args = { name, mod };
  if (tabProps) args.props = tabProps;
  run("tab.new", args);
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
      view.readInsights(cx, false);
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
      if (panel === PANEL.INSIGHTS) view.readInsights(cx, false);
      cx.notify();
    },
    openSettings(cx) {
      view.open = false;
      view.hovered = null;
      view.panel = PANEL.LIMITS;
      openOrSelectModTab(MOD, "Usage Limits Settings", { mode: "settings" });
      cx.notify();
    },
    openFullInsights(cx) {
      view.open = false;
      view.hovered = null;
      view.panel = PANEL.LIMITS;
      openOrSelectModTab("insights", "Insights");
      cx.notify();
    },
    refresh(cx) {
      if (!refreshCooling()) setShared(KEY_REFRESH, Date.now());
      if (typeof view.readInsights === "function") view.readInsights(cx, true);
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
    toggleProvider: (id) => save((p) => toggleProvider(p, id)),
    toggleWindow: (providerId, windowId, offBarByDefault) => save((p) => toggleWindow(p, providerId, windowId, offBarByDefault)),
    toggleSpendBar: (id) => save((p) => toggleSpendOnBar(p, id, spendBarOn(p, states(), id, view.providers))),
    toggleRemaining: () => save(toggleShowRemaining),
    setBarAlign: (align) => save((p) => setBarAlign(p, align)),
    toggleOnBar: (row) => save((p) => toggleOnBar(p, row)),
    setInsightsPeriod: (period, cx) => {
      save((p) => setInsightsPeriod(p, period));
      if (cx) cx.notify();
    },
    setInsightsMetric: (metric, cx) => {
      save((p) => setInsightsMetric(p, metric));
      if (cx) cx.notify();
    },
    setDayStartHour: (hour, cx) => {
      save((p) => setDayStartHour(p, hour));
      if (typeof view.readInsights === "function") view.readInsights(cx, true);
      if (cx) cx.notify();
    },
  };
}

export function viewActions(view) {
  return { ...sessionActions(view), ...pointerActions(view), ...panelActions(view), ...prefsActions(view) };
}
