import { panes, run, setShared, shared, spaces } from "herdr";
import { MOD } from "./mod.js";
import { tr } from "./i18n.js";

export const KEY_NAV = "usage-insights.nav";
export const TAB_NAME = "Usage & Insights";

/**
 * Opens or focuses the single unified Usage & Insights tab and switches it to
 * the requested view ("dashboard" or "settings").
 */
export function openUnifiedTab(view = "dashboard") {
  const targetView = view === "settings" ? "settings" : "dashboard";
  setShared(KEY_NAV, { view: targetView, seq: Date.now() });

  const allTabIds = new Set();
  for (const space of spaces() ?? []) {
    for (const tab of space.tabs ?? []) allTabIds.add(tab.id);
  }
  const existing = (panes() ?? []).find((p) => p.mod === MOD && allTabIds.has(p.tab));
  if (existing) {
    const zoomed = (panes() ?? []).find((p) => p.tab === existing.tab && p.zoomed);
    if (zoomed && zoomed.pane !== existing.pane) run("pane.zoom", { pane: zoomed.pane });
    run("tab.select", { id: existing.tab });
    run("pane.focus", { pane: existing.pane });
    return;
  }

  const lang = shared("usage-limits.prefs")?.language === "zh" ? "zh" : "en";
  run("tab.new", {
    name: tr(lang)("appTitle"),
    mod: MOD,
    props: { mode: "tab", view: targetView },
  });
}
