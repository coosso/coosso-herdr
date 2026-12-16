import { checking, notify, run, setShared, shared } from "herdr";
import {
  addAgyAccount,
  importCurrentAgyAccount,
  removeAgyAccount,
  runProviderHelper,
  setStatsTimeZone,
  switchAgyAccount,
} from "./io/helpers.js";
import agy, { optimisticSwitchAgyState } from "./providers/agy.js";
import { NEVER_FETCHED, crashedState, fetchedState } from "./lib/fetch-state.js";
import { tr } from "../shared/i18n.js";
import { rememberZone } from "../shared/zone.js";
import { PANEL, hoveredAfter } from "./lib/view.js";
import { KEY_BINDINGS } from "./lib/session-binding.js";
import { openMenubarWindow, openUnifiedTab } from "../shared/nav.js";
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
export const KEY_AGY_BUSY = "usage-monitor.agyBusy";
export const KEY_AGY_REV = "usage-monitor.agyRevision";
const REFRESH_COOLDOWN_S = 30;
const SESSION_REREAD_ON_OPEN_MS = 10 * 1000;
const AGY_BUSY_MAX_MS = { switch: 35_000, remove: 35_000, import: 35_000, add: 200_000 };

export const nowS = () => Math.floor(Date.now() / 1000);
export const states = () => shared(KEY_STATE) ?? {};
export const savedPrefs = () => shared(KEY_PREFS) ?? shared(KEY_LEGACY_PREFS) ?? null;
export const statsState = () => shared(KEY_STATS) ?? null;
export const syncStatusState = () => shared(KEY_SYNC_STATUS) ?? null;
export const refreshCooling = () => nowS() - Math.floor((shared(KEY_REFRESH) ?? 0) / 1000) < REFRESH_COOLDOWN_S;

export function agyBusyState() {
  const raw = shared(KEY_AGY_BUSY);
  if (!raw || typeof raw !== "object") return null;
  const maxMs = AGY_BUSY_MAX_MS[raw.kind] ?? 35_000;
  if (!Number.isFinite(raw.startedAt) || Date.now() - raw.startedAt > maxMs) return null;
  return raw;
}

function bumpAgyRevision() {
  const next = (shared(KEY_AGY_REV) ?? 0) + 1;
  setShared(KEY_AGY_REV, next);
  return next;
}

function optimisticRemoveAgyState(prevState, accountId) {
  if (!prevState || !accountId) return prevState;
  const prune = (report) => {
    if (!report || !Array.isArray(report.accounts)) return report;
    const accounts = report.accounts.filter((a) => a.id !== accountId);
    const active = accounts.find((a) => a.active) ?? null;
    const primary = (active?.status === "ok" ? active : null) ?? accounts.find((a) => a.status === "ok") ?? null;
    return {
      ...report,
      accounts,
      activeAccountId: active?.id ?? null,
      activeAccountLabel: active?.label ?? primary?.label ?? null,
      ...(primary?.windows ? { windows: primary.windows } : {}),
    };
  };
  return { ...prevState, report: prune(prevState.report), lastGood: prune(prevState.lastGood) };
}

function refreshAgyQuota(expectedRev, cx) {
  cx.spawn(async (later) => {
    const prev = states().agy ?? NEVER_FETCHED;
    const next = await runProviderHelper(agy)
      .then((r) => fetchedState(prev, agy, r, nowS()))
      .catch((e) => crashedState(prev, agy, e, nowS()));
    if ((shared(KEY_AGY_REV) ?? 0) !== expectedRev) return;
    setShared(KEY_STATE, { ...states(), agy: next });
    later.notify();
  });
}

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
  const clearAccountTimer = () => {
    try { view.accountMenuTimer?.cancel(); } catch { /* already gone */ }
    view.accountMenuTimer = null;
  };
  const closeAccountMenu = (cx) => {
    clearAccountTimer();
    view.accountTriggerHovered = null;
    view.accountPopupHovered = null;
    if (view.accountMenu != null) {
      view.accountMenu = null;
      cx?.notify();
    }
  };
  const scheduleAccountSync = (cx) => {
    clearAccountTimer();
    const target = view.accountTriggerHovered ?? view.accountPopupHovered;
    if (target) {
      if (view.accountMenu === target) return;
      const delay = view.accountMenu != null ? 55 : 110;
      view.accountMenuTimer = cx.timer.after(delay, (later) => {
        view.accountMenuTimer = null;
        const active = view.accountTriggerHovered ?? view.accountPopupHovered;
        if (active && view.accountMenu !== active) {
          view.accountMenu = active;
          later.notify();
        }
      });
    } else if (view.accountMenu != null) {
      view.accountMenuTimer = cx.timer.after(220, (later) => {
        view.accountMenuTimer = null;
        if (!view.accountTriggerHovered && !view.accountPopupHovered && view.accountMenu != null) {
          view.accountMenu = null;
          later.notify();
        }
      });
    }
  };
  return {
    // The host saw the pointer leave the menu-bar popup.
    pointerLeftWindow(cx) {
      view.hovered = null;
      closeAccountMenu(null);
      cx?.notify();
    },
    hoverSection(panel, cx) {
      view.panel = panel;
      if (Date.now() - view.sessionReadAtMs >= SESSION_REREAD_ON_OPEN_MS) view.readSession(cx);
      view.readStats(cx, false);
      cx.notify();
    },
    hoverPanel(on, cx) {
      if (!on) {
        let dirty = false;
        if (view.hovered != null) {
          view.hovered = null;
          dirty = true;
        }
        if (view.accountMenu != null || view.accountTriggerHovered != null || view.accountPopupHovered != null) {
          closeAccountMenu(null);
          dirty = true;
        }
        if (dirty) cx.notify();
      }
    },
    hoverAccountTrigger(id, on, cx) {
      view.accountTriggerHovered = on ? id : (view.accountTriggerHovered === id ? null : view.accountTriggerHovered);
      scheduleAccountSync(cx);
    },
    hoverAccountPopup(id, on, cx) {
      view.accountPopupHovered = on ? id : (view.accountPopupHovered === id ? null : view.accountPopupHovered);
      scheduleAccountSync(cx);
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
      view.accountMenu = null;
      if (panel === PANEL.STATS) view.readStats(cx, false);
      cx.notify();
    },
    openSettings(cx) {
      view.open = false;
      view.hovered = null;
      view.accountMenu = null;
      view.panel = PANEL.LIMITS;
      if (view.isPanel) openMenubarWindow("settings");
      else openUnifiedTab("settings");
      cx.notify();
    },
    openFullStats(cx) {
      view.open = false;
      view.hovered = null;
      view.accountMenu = null;
      if (view.isPanel) openMenubarWindow("dashboard");
      else openUnifiedTab("dashboard");
      cx.notify();
    },
    refresh(cx) {
      if (!refreshCooling()) setShared(KEY_REFRESH, Date.now());
      if (typeof view.readStats === "function") view.readStats(cx, true);
      cx.notify();
    },
    quitApp() {
      run("app.quit");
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

function agyAccountActions(view) {
  const s = () => tr(view.prefs?.()?.language ?? "en");
  const startBusy = (kind, accountId, cx) => {
    setShared(KEY_AGY_BUSY, { kind, accountId: accountId ?? null, startedAt: Date.now() });
    cx?.notify();
  };
  const endBusy = () => setShared(KEY_AGY_BUSY, null);

  return {
    switchAgyAccount(accountId, label, cx) {
      if (!cx || checking() || !accountId || agyBusyState()) return;
      startBusy("switch", accountId, cx);
      cx.spawn(async (later) => {
        const res = await switchAgyAccount(accountId);
        endBusy();
        const t = s();
        if (!res?.ok) {
          const msg = res?.error || t("agySwitchFailed");
          notify({ title: t("agySwitchFailed"), body: msg, level: "error", timeout: 5000 });
          view.onAgyActionResult?.({ ok: false, action: "switch", error: msg }, later);
          later.notify();
          return;
        }
        const rev = bumpAgyRevision();
        const cur = states();
        if (cur.agy) {
          setShared(KEY_STATE, { ...cur, agy: optimisticSwitchAgyState(cur.agy, accountId) });
        }
        const shown = res.label || label || accountId;
        notify({
          title: t("agySwitchedTitle").replace("{account}", shown),
          body: t("agySwitchedBody"),
          level: "success",
          timeout: 4500,
        });
        view.onAgyActionResult?.({ ok: true, action: "switch", res }, later);
        later.notify();
        refreshAgyQuota(rev, later);
      });
    },
    addAgyAccount(cx) {
      if (!cx || checking() || agyBusyState()) return;
      startBusy("add", null, cx);
      cx.spawn(async (later) => {
        const res = await addAgyAccount();
        endBusy();
        const t = s();
        if (!res?.ok) {
          const msg = res?.error || t("agyAddFailed");
          notify({ title: t("agyAddFailed"), body: msg, level: "error", timeout: 5000 });
          view.onAgyActionResult?.({ ok: false, action: "add", error: msg }, later);
          later.notify();
          return;
        }
        const rev = bumpAgyRevision();
        const shown = res.added?.label || res.added?.email || "";
        notify({
          title: shown ? t("agyAddedTitle").replace("{account}", shown) : t("agyAddedGeneric"),
          level: "success",
          timeout: 4000,
        });
        view.onAgyActionResult?.({ ok: true, action: "add", res }, later);
        later.notify();
        refreshAgyQuota(rev, later);
      });
    },
    removeAgyAccount(accountId, cx) {
      if (!cx || checking() || !accountId || agyBusyState()) return;
      startBusy("remove", accountId, cx);
      cx.spawn(async (later) => {
        const res = await removeAgyAccount(accountId);
        endBusy();
        const t = s();
        if (!res?.ok) {
          const msg = res?.error || t("agyRemoveFailed");
          notify({ title: t("agyRemoveFailed"), body: msg, level: "error", timeout: 5000 });
          view.onAgyActionResult?.({ ok: false, action: "remove", error: msg }, later);
          later.notify();
          return;
        }
        const rev = bumpAgyRevision();
        const cur = states();
        if (cur.agy) {
          setShared(KEY_STATE, { ...cur, agy: optimisticRemoveAgyState(cur.agy, accountId) });
        }
        view.onAgyActionResult?.({ ok: true, action: "remove", res }, later);
        later.notify();
        refreshAgyQuota(rev, later);
      });
    },
    importCurrentAgyAccount(cx) {
      if (!cx || checking() || agyBusyState()) return;
      startBusy("import", null, cx);
      cx.spawn(async (later) => {
        const res = await importCurrentAgyAccount();
        endBusy();
        const t = s();
        if (!res?.ok) {
          const msg = res?.error || t("agyImportFailed");
          notify({ title: t("agyImportFailed"), body: msg, level: "error", timeout: 5000 });
          view.onAgyActionResult?.({ ok: false, action: "import", error: msg }, later);
          later.notify();
          return;
        }
        const rev = bumpAgyRevision();
        view.onAgyActionResult?.({ ok: true, action: "import", res }, later);
        later.notify();
        refreshAgyQuota(rev, later);
      });
    },
  };
}

export function viewActions(view) {
  return { ...sessionActions(view), ...pointerActions(view), ...panelActions(view), ...prefsActions(view), ...agyAccountActions(view) };
}
