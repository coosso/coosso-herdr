import { panes, run, setShared, shared, spaces } from "herdr";
import { MOD } from "./mod.js";
import { tr } from "./i18n.js";

export const KEY_NAV = "usage-monitor.nav";
export const KEY_MENUBAR = "herdr.menubar";
export const KEY_MENUBAR_SIZE = "herdr.menubar.size";
export const KEY_MENUBAR_WINDOW = "herdr.menubar.window";
// Written by the host when the menu-bar popup opens: `{ flyoutSide }`, the
// side facing the screen's center, where the popup grows for a side flyout.
export const KEY_MENUBAR_POPUP = "herdr.menubar.popup";
// Written by the host each time the pointer enters or leaves the menu-bar
// popup: `{ inside, seq }`. A pointer leaving through the window's edge sends
// no hover event, so the panel closes its account cards on `inside: false`.
export const KEY_MENUBAR_POINTER = "herdr.menubar.pointer";
export const TAB_NAME = "Usage Monitor";

/**
 * Opens (or focuses) the standalone macOS menu-bar detail window on the
 * requested view ("dashboard" or "settings") and keeps KEY_NAV in sync so an
 * already-open window switches views immediately.
 */
export function openMenubarWindow(view = "dashboard") {
  const targetView = view === "settings" ? "settings" : "dashboard";
  const seq = Date.now();
  setShared(KEY_NAV, { view: targetView, seq });
  setShared(KEY_MENUBAR_WINDOW, { mod: MOD, view: targetView, seq });
}

/**
 * Opens a fresh Usage Monitor tab at the right end of the shown space, on the
 * requested view ("dashboard" or "settings"), and closes any it had open
 * before, wherever they were: a click never jumps to another tab or space.
 */
export function openUnifiedTab(view = "dashboard") {
  const targetView = view === "settings" ? "settings" : "dashboard";
  setShared(KEY_NAV, { view: targetView, seq: Date.now() });

  const allSpaces = spaces() ?? [];
  const shown = allSpaces.find((space) => space.active) ?? null;
  const tabOf = new Map();
  for (const space of allSpaces) {
    for (const tab of space.tabs ?? []) tabOf.set(tab.id, { space, tab });
  }
  // Taken before the new tab exists, so it is never one of them.
  const old = (panes() ?? []).filter((p) => p.mod === MOD && tabOf.has(p.tab));

  const savedPrefs = shared("usage-monitor.prefs") ?? shared("usage-limits.prefs");
  const lang = savedPrefs?.language === "zh" ? "zh" : "en";
  run("tab.new", {
    name: tr(lang)("appTitle"),
    mod: MOD,
    props: { mode: "tab", view: targetView },
    ...(shown ? { space: shown.id } : {}),
  });

  // A tab that holds only the monitor goes; in a split, only its pane does.
  // Opening first means the shown space never loses its last tab; a space
  // elsewhere that held nothing but the monitor closes with it.
  let closedHere = 0;
  const closedTabs = new Set();
  for (const p of old) {
    const { space, tab } = tabOf.get(p.tab);
    if (tab.panes > 1) {
      run("pane.close", { pane: p.pane });
      continue;
    }
    if (closedTabs.has(tab.id)) continue;
    closedTabs.add(tab.id);
    if (space.id === shown?.id) closedHere += 1;
    run("tab.close", { id: tab.id, confirmed: true });
  }

  // The new tab is the selected one; put it last in the shown space.
  if (shown) run("tab.move", { index: (shown.tabs?.length ?? 0) + 1 - closedHere });
}
