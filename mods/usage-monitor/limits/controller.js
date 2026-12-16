import { agents, checking, focused, theme, props, settings, shared, setShared } from "herdr";
import { activeAccountId, claudeConfigDirs, marksActiveAccount, providersFor } from "./providers/index.js";
import {
  KEY_AGY_REV,
  KEY_PROVIDER_KEYS,
  KEY_REFRESH,
  KEY_STATE,
  KEY_STATS,
  KEY_SYNC_STATUS,
  agyBusyState,
  nowS,
  refreshCooling,
  savedPrefs,
  states,
  statsState,
  viewActions,
} from "./actions.js";
import {
  readAgentActivity,
  readStatsUsage,
  readTerminalSession,
  recordLiveQuotaSnapshot,
  runProviderHelper,
  runWebdavSync,
} from "./io/helpers.js";
import { PANEL, cardModel, wanted } from "./lib/view.js";
import { compactLivePlanLimits } from "./lib/account-cycle.js";
import { effectivePrefs, inPanel } from "./lib/prefs.js";
import { sessionView } from "./lib/session.js";
import { NEVER_FETCHED, crashedState, fetchedState } from "./lib/fetch-state.js";
import { isApiQuota } from "./lib/quota-groups.js";
import { activityRootsById, confirmedStates, dueAgents, tracksActivity, wokeFromSleep } from "./lib/activity.js";
import { KEY_API_ACCOUNTS, withApiAccounts } from "./lib/api-accounts.js";
import { formatCompact } from "../stats/analytics.js";
import { focusBar } from "./ui/focus.js";
import { focusModels, tabAgent } from "./lib/focus.js";
import { limitsPanel, statsPanel } from "./ui/panel.js";
import { MOD } from "../shared/mod.js";
import { KEY_MENUBAR, KEY_MENUBAR_POINTER, KEY_MENUBAR_POPUP, KEY_MENUBAR_SIZE } from "../shared/nav.js";
import { rememberZone, useZone } from "../shared/zone.js";

const zoneKey = (zone) => `${zone?.id ?? ""}|${zone?.setting ?? ""}|${zone?.updatedMs ?? 0}`;

const KEY_LAST_AGENT = "usage-monitor.lastAgent";
const FETCH_EVERY_S = 5 * 60;
const NOT_INSTALLED_FETCH_EVERY_S = 60 * 60;
const TICK_MS = 60 * 1000;
const STATS_COOLDOWN_MS = 30 * 1000;
const WEBDAV_SYNC_EVERY_MS = 5 * 60 * 1000;

const sessionWanted = (prefs) => inPanel(prefs, "session") || prefs.sessionOnBar.length > 0;

export default class LimitsController {
  init(initProps, cx) {
    const modProps = initProps ?? props();
    const isPanel = modProps?.mode === "panel";
    Object.assign(this, {
      isPanel, width: 0, panel: modProps?.panel === PANEL.STATS ? PANEL.STATS : PANEL.LIMITS, pendingPanel: null, open: false, hovered: null,
      providerCatalog: providersFor(modProps), activeAccount: null, lastAgent: null,
      terminal: null, session: null, sessionReadAtMs: 0, sessionBusy: false, sessionChoices: null,
      sessionChoosing: false, sessionManual: false, sessionRevision: 0,
      statsBusy: false, statsReadAtMs: 0, statsMachine: "all",
      syncBusy: false, lastSyncAtMs: 0, lastTickAtMs: null,
      lastFetchAtS: {}, fetching: {}, unwanted: {}, activityBusy: false,
      panelMinH: 0, panelH: 0, ulItemHeights: {}, menubarContentH: 0, menubarFooterH: 0,
      menubarWin: null, statsPlotSize: null,
      accountMenu: null, accountTriggerHovered: null, accountPopupHovered: null, accountMenuTimer: null,
    });
    this.act = viewActions(this);
    this.sessionWas = sessionWanted(this.prefs());
    this.seenRefresh = shared(KEY_REFRESH) ?? 0;
    this.seenProviderKeys = shared(KEY_PROVIDER_KEYS) ?? {};
    if (isPanel) {
      // Reuse shared state kept fresh by the status bar; only bootstrap if empty.
      if (Object.keys(states()).length === 0) this.tick(cx, true);
      else if (statsState() == null) this.readStats(cx, false);
      cx.timer.every(TICK_MS, (next) => next.notify());
    } else {
      this.tick(cx, true);
      cx.timer.every(TICK_MS, (next) => this.tick(next, false));
    }
  }

  prefs() {
    return effectivePrefs(savedPrefs(), props());
  }

  get providers() {
    return withApiAccounts(this.providerCatalog, shared(KEY_API_ACCOUNTS));
  }

  tick(cx, force) {
    const nowMs = Date.now();
    const prevTickAtMs = this.lastTickAtMs;
    this.lastTickAtMs = nowMs;
    if (!force && wokeFromSleep(prevTickAtMs, nowMs, TICK_MS)) {
      cx.notify();
      return;
    }
    const st = states();
    const prefs = this.prefs();
    const providers = this.providers;
    const agentsDue = [];
    for (const p of providers) {
      if (!wanted(prefs, p, st, providers)) continue;
      const notInstalled = st[p.id]?.installed === false;
      const every = notInstalled ? NOT_INSTALLED_FETCH_EVERY_S : FETCH_EVERY_S;
      if (!force && nowS() - (this.lastFetchAtS[p.id] ?? 0) < every) continue;
      // API keys keep the plain interval; agent accounts wait for activity.
      if (force || notInstalled || !tracksActivity(p)) this.fetch(p, cx);
      else agentsDue.push(p);
    }
    if (agentsDue.length) this.fetchActiveAgents(agentsDue, providers, cx);
    this.readSession(cx);
    this.readStats(cx, force);
    if (force || nowMs - this.lastSyncAtMs >= WEBDAV_SYNC_EVERY_MS) {
      this.runBackgroundSync(cx);
    }
    cx.notify();
  }

  // Reads every agent's last conversation activity, then asks only the due
  // agents whose rules say their quota can have moved.
  fetchActiveAgents(due, providers, cx) {
    if (this.activityBusy) return;
    this.activityBusy = true;
    const startedAtMs = Date.now();
    cx.spawn(async (later) => {
      const activity = await readAgentActivity(activityRootsById(providers));
      this.activityBusy = false;
      // If activity couldn't be read or the machine slept mid-check (e.g. a
      // brief DarkWake), skip this round instead of polling every agent blindly.
      if (activity == null || wokeFromSleep(startedAtMs, Date.now(), TICK_MS)) return;
      const now = nowS();
      const go = dueAgents(due, activity, { now, fetchedAt: this.lastFetchAtS, every: FETCH_EVERY_S });
      for (const p of go) this.fetch(p, later);
      const confirmed = confirmedStates(due.filter((p) => !go.includes(p)), activity, states(), now);
      if (Object.keys(confirmed).length) setShared(KEY_STATE, { ...states(), ...confirmed });
      later.notify();
    });
  }

  runBackgroundSync(cx) {
    if (checking() || this.syncBusy) return;
    this.syncBusy = true;
    this.lastSyncAtMs = Date.now();
    cx.spawn(async (later) => {
      const result = await runWebdavSync({ force: false });
      this.syncBusy = false;
      if (result && !result.skipped) {
        setShared(KEY_SYNC_STATUS, { ...result, at: Date.now() });
        if (result.zone) rememberZone(result.zone);
        const pulledChanges = result.insertedCalls > 0
          || result.mergedRollups > 0
          || result.pulledShards > 0
          || result.rehydratedEvents > 0
          || result.removedPeers > 0
          || result.mergedQuotas > 0
          || result.rehydratedQuotas > 0
          || result.manualMarksChanged
          || result.settingsChanged
          || result.timeZoneChanged;
        if (result.ok && pulledChanges) {
          this.readStats(later, true);
        }
      }
      later.notify();
    });
  }

  readStats(cx, force = false) {
    if (checking() || this.statsBusy) return;
    const cached = statsState();
    if (!force && cached != null && Date.now() - this.statsReadAtMs < STATS_COOLDOWN_MS) return;
    this.statsBusy = true;
    this.statsReadAtMs = Date.now();
    const liveLimits = compactLivePlanLimits(states());
    cx.spawn(async (later) => {
      // Cold open (menubar popup or first bar tick): paint cached stats immediately
      // before running incremental log ingestion in the background.
      if (cached == null) {
        const fast = await readStatsUsage(liveLimits, { ingest: false });
        if (fast) {
          if (rememberZone(fast.zone)) this.seenZoneKey = zoneKey(fast.zone);
          setShared(KEY_STATS, fast);
          this.syncMenubar(this.formatMenubarStats(fast, this.prefs()));
          later.notify();
        }
      }
      const data = await readStatsUsage(liveLimits, { ingest: true });
      this.statsBusy = false;
      if (data) {
        // Seen first here: the other views pick the zone up from shared state.
        if (rememberZone(data.zone)) this.seenZoneKey = zoneKey(data.zone);
        setShared(KEY_STATS, data);
        this.syncMenubar(this.formatMenubarStats(data, this.prefs()));
      }
      later.notify();
    });
  }

  fetch(p, cx) {
    if (this.fetching[p.id] || ((isApiQuota(p) || p.nodeHelper) && checking())) return;
    this.fetching[p.id] = true;
    this.lastFetchAtS[p.id] = nowS();
    const keyRevision = shared(KEY_PROVIDER_KEYS)?.[p.id];
    const agyRev = p.id === "agy" ? (shared(KEY_AGY_REV) ?? 0) : null;
    cx.spawn(async (later) => {
      const prev = states()[p.id] ?? NEVER_FETCHED;
      const next = await runProviderHelper(p).then((r) => fetchedState(prev, p, r, nowS())).catch((e) => crashedState(prev, p, e, nowS()));
      this.fetching[p.id] = false;
      if (isApiQuota(p) && keyRevision !== shared(KEY_PROVIDER_KEYS)?.[p.id]) {
        const current = this.providers.find(({ id }) => id === p.id);
        if (current) this.fetch(current, later);
        return;
      }
      if (agyRev !== null && agyRev !== (shared(KEY_AGY_REV) ?? 0)) return;
      setShared(KEY_STATE, { ...states(), [p.id]: next });
      if (!checking() && !isApiQuota(p) && next?.report?.status === "ok" && Array.isArray(next.report.windows) && next.report.windows.length > 0) {
        recordLiveQuotaSnapshot(p.id, next.report).catch(() => {});
      }
      later.notify();
    });
  }

  forgetSession() {
    this.session = null;
    this.sessionChoices = null;
    this.activeAccount = null;
  }

  readSession(cx) {
    const numbers = sessionWanted(this.prefs());
    if (!numbers && !marksActiveAccount(this.providers)) return this.forgetSession();
    if (this.sessionBusy) return undefined;
    const { terminal, sessionRevision } = this;
    this.sessionReadAtMs = Date.now();
    if (!terminal) return this.forgetSession();
    this.sessionBusy = true;
    cx.spawn(async (later) => {
      const read = await readTerminalSession(terminal, { claudeDirs: claudeConfigDirs(this.providers), numbers });
      this.sessionBusy = false;
      if (terminal !== this.terminal || sessionRevision !== this.sessionRevision) return this.readSession(later);
      const keep = sessionWanted(this.prefs());
      this.session = keep ? read.session : null;
      this.sessionChoices = keep ? read.choices : null;
      this.sessionManual = read.manual;
      this.activeAccount = activeAccountId(this.providers, read.account);
      return later.notify();
    });
    return undefined;
  }

  followFocus(cx, prefs) {
    const focus = focused();
    const terminal = focus?.terminal ?? focus?.agent ?? null;
    const wantedNow = sessionWanted(prefs);
    if (terminal !== this.terminal) {
      Object.assign(this, { terminal, session: null, sessionChoices: null, sessionChoosing: false, sessionManual: false, activeAccount: null });
      this.readSession(cx);
    } else if (wantedNow && !this.sessionWas) {
      this.readSession(cx);
    }
    this.sessionWas = wantedNow;
  }

  fetchNewlyWanted(cx, prefs) {
    const st = states();
    const keys = shared(KEY_PROVIDER_KEYS) ?? {};
    const providers = this.providers;
    for (const p of providers) {
      if (isApiQuota(p) && keys[p.id] !== this.seenProviderKeys[p.id]) this.fetch(p, cx);
    }
    this.seenProviderKeys = keys;
    const want = providers.filter((p) => wanted(prefs, p, st, providers));
    for (const p of want) if (this.unwanted[p.id]) this.fetch(p, cx);
    this.unwanted = Object.fromEntries(providers.filter((p) => !want.includes(p)).map((p) => [p.id, true]));
    const asked = shared(KEY_REFRESH) ?? 0;
    if (asked === this.seenRefresh) return;
    this.seenRefresh = asked;
    for (const p of want) this.fetch(p, cx);
    this.readStats(cx, true);
  }

  formatMenubarStats(st, prefs) {
    if (!st) return null;
    const dayTokens = st?.periods?.day?.totals?.total;
    const allTokens = st?.periods?.all?.totals?.total;
    return {
      todayText: formatCompact(dayTokens ?? 0, prefs.language),
      totalText: formatCompact(allTokens ?? 0, prefs.language),
    };
  }

  syncMenubar(stats) {
    if (checking() || !stats) return;
    const title = `${stats.todayText} / ${stats.totalText}`;
    const current = shared(KEY_MENUBAR);
    if (current?.title === title && current?.mod === MOD && current?.props?.mode === "panel") return;
    setShared(KEY_MENUBAR, { title, mod: MOD, props: { mode: "panel" } });
  }

  reportMenubarHeight(height) {
    if (checking() || !(height > 0)) return;
    const rounded = Math.ceil(height);
    const size = shared(KEY_MENUBAR_SIZE) ?? {};
    if (typeof size.height === "number" && Math.abs(size.height - rounded) <= 2) return;
    setShared(KEY_MENUBAR_SIZE, { ...size, height: rounded });
  }

  // What the menu-bar panel needs to lay out a side flyout, in mod units. The
  // host opens the popup wider than the panel, with room for the cards on the
  // side facing the screen's center, and says how wide the panel is.
  menubarLayout() {
    if (!this.isPanel) return null;
    const zoom = Number(settings().zoom) > 0 ? Number(settings().zoom) : 1;
    const win = this.menubarWin;
    const popup = shared(KEY_MENUBAR_POPUP);
    const baseRaw = Number(popup?.panelWidth) > 0 ? Number(popup.panelWidth) : 0;
    return {
      side: popup?.flyoutSide === "right" ? "right" : "left",
      zoom,
      baseW: baseRaw / zoom,
      winW: (win?.w ?? 0) / zoom,
      winH: (win?.h ?? 0) / zoom,
      footerH: this.menubarFooterH / zoom,
    };
  }

  syncMenubarPanelHeight() {
    if (!this.isPanel || this.panel !== PANEL.LIMITS) return;
    if (!(this.menubarContentH > 0) || !(this.menubarFooterH > 0)) return;
    const zoom = Number(settings().zoom) > 0 ? Number(settings().zoom) : 1;
    // Outer p(12) top+bottom (24) + two gaps of 8 (16) + 1px rule + 2px cushion.
    const chrome = Math.ceil(41 * zoom) + 2;
    this.reportMenubarHeight(this.menubarContentH + this.menubarFooterH + chrome);
  }

  drawPanel(t, prefs) {
    const st = states();
    const statsData = statsState();
    const panel = cardModel(st, nowS(), this.providers, prefs, this.activeAccount);
    const session = inPanel(prefs, "session") ? sessionView(this.session?.data, this.session?.title) : null;
    const draw = {
      t, act: this.act, prefs, providers: this.providers, hovered: this.hovered, cooling: refreshCooling(),
      agyBusy: agyBusyState(), accountMenu: this.accountMenu,
      choosing: this.sessionChoosing, choices: this.sessionChoices, manual: this.sessionManual,
      stats: statsData, statsLoading: this.statsBusy,
      planAccounts: statsData?.planAccounts ?? [],
      // No text tooltips anywhere in the panel.
      tooltips: false,
      includeCache: statsData?.includeCache !== false,
      statsPeriod: prefs.statsPeriod, statsMetric: prefs.statsMetric,
      statsMachine: this.statsMachine ?? "all",
      standalone: this.isPanel,
      // The tallest the popover has been: both modes keep that height, so
      // switching Limits ↔ Stats never moves its top edge or the footer.
      minH: this.panelMinH,
      panelH: this.panelH,
      statsPlotSize: this.statsPlotSize,
      itemHeights: this.ulItemHeights,
      menubar: this.menubarLayout(),
      onStatsPlotSize: (size, cx) => {
        const zoom = Number(settings().zoom) > 0 ? Number(settings().zoom) : 1;
        const w = size.width / zoom;
        const h = size.height / zoom;
        if (!(w > 0) || !(h > 0)) return;
        const prev = this.statsPlotSize;
        if (prev && Math.abs(prev.w - w) < 0.5 && Math.abs(prev.h - h) < 0.5) return;
        this.statsPlotSize = { w, h };
        cx.notify();
      },
      onWindowSize: this.isPanel ? (size, cx) => {
        const prev = this.menubarWin;
        if (prev && Math.abs(prev.w - size.width) < 0.5 && Math.abs(prev.h - size.height) < 0.5) return;
        this.menubarWin = { w: size.width, h: size.height };
        cx.notify();
      } : null,
      onItemHeight: (key, rawH, cx) => {
        const zoom = Number(settings().zoom) > 0 ? Number(settings().zoom) : 1;
        const h = rawH / zoom;
        if (!(h > 0)) return;
        const prev = this.ulItemHeights[key];
        if (prev == null || Math.abs(prev - h) > 0.5) {
          this.ulItemHeights[key] = h;
          if (this.accountMenu != null) cx.notify();
        }
      },
      onPanelSize: this.isPanel ? null : (size, cx) => {
        const zoom = Number(settings().zoom) > 0 ? Number(settings().zoom) : 1;
        const h = size.height / zoom;
        const ceilH = Math.ceil(h);
        let dirty = false;
        if (Math.abs(this.panelH - h) > 0.5) {
          this.panelH = h;
          if (this.accountMenu != null) dirty = true;
        }
        if (ceilH > this.panelMinH + 1) {
          this.panelMinH = ceilH;
          dirty = true;
        }
        if (dirty) cx.notify();
        if (shared(KEY_MENUBAR_SIZE)?.height == null) this.reportMenubarHeight(size.height);
      },
      onContentSize: this.isPanel ? (size) => {
        this.menubarContentH = size.height;
        this.syncMenubarPanelHeight();
      } : null,
      onFooterSize: this.isPanel ? (size) => {
        this.menubarFooterH = size.height;
        this.syncMenubarPanelHeight();
      } : null,
    };
    return this.panel === PANEL.STATS ? statsPanel(draw) : limitsPanel(panel, session, draw);
  }

  render(cx) {
    const prefs = this.prefs();
    const t = theme();
    // The statistics time zone moved (Settings or another machine via
    // WebDAV): today's totals and Pi's day window are re-read in it.
    const zone = useZone();
    if (zone && this.seenZoneKey !== zoneKey(zone)) {
      const first = this.seenZoneKey === undefined;
      this.seenZoneKey = zoneKey(zone);
      if (!first) {
        this.readStats(cx, true);
        const pi = this.providers.find((p) => p.id === "pi");
        if (pi && wanted(prefs, pi, states(), this.providers)) this.fetch(pi, cx);
      }
    }
    this.followFocus(cx, prefs);
    this.fetchNewlyWanted(cx, prefs);
    const stats = this.formatMenubarStats(statsState(), prefs);
    this.syncMenubar(stats);
    if (this.isPanel) {
      // The pointer left the popup through its edge: no hover event says so.
      const pointer = shared(KEY_MENUBAR_POINTER);
      if (pointer && pointer.seq !== this.seenPointerSeq) {
        const first = this.seenPointerSeq === undefined;
        this.seenPointerSeq = pointer.seq;
        const open = this.accountMenu != null || this.accountTriggerHovered != null || this.accountPopupHovered != null;
        // Mid-render: change the state only; this render draws it (a notify
        // here is refused).
        if (!first && pointer.inside === false && open) this.act.pointerLeftWindow(null);
      }
      if (this.panel === PANEL.STATS) {
        const zoom = Number(settings().zoom) > 0 ? Number(settings().zoom) : 1;
        const minStatsH = Math.ceil(380 * zoom);
        const curH = shared(KEY_MENUBAR_SIZE)?.height;
        if (typeof curH === "number" && curH < minStatsH) this.reportMenubarHeight(minStatsH);
      }
      return this.drawPanel(t, prefs);
    }
    // Current tab's agent, or keep the last seen agent on tabs without one.
    const list = agents();
    const current = tabAgent(list, focused());
    if (current) {
      if (this.lastAgent?.address !== current.address) {
        setShared(KEY_LAST_AGENT, { address: current.address, app: current.app, program: current.program });
      }
      this.lastAgent = current;
    } else if (!this.lastAgent) {
      this.lastAgent = shared(KEY_LAST_AGENT) ?? list[0] ?? null;
    }
    const fallbackAgent = this.lastAgent ? (list.find((a) => a.address === this.lastAgent.address) ?? this.lastAgent) : null;
    const models = focusModels(current, this.providers, states(), nowS(), {
      remaining: prefs.showRemaining, prefs, fallbackAgent,
    });
    return focusBar({
      models, stats, border: props()?.border, align: prefs.barAlign, lang: prefs.language,
      panel: this.drawPanel(t, prefs), onResize: this.act.resize,
      onHoverSection: this.act.hoverSection,
      onOpenStats: this.act.openFullStats,
    }, t);
  }
}
