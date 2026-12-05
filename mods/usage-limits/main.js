import { View } from "gpui-kit";
import { agents, focused, theme, props, shared, setShared } from "herdr";
import { activeAccountId, claudeConfigDirs, marksActiveAccount, providersFor } from "./providers/index.js";
import { KEY_PREFS, KEY_REFRESH, KEY_STATE, nowS, refreshCooling, states, viewActions } from "./actions.js";
import { runProviderHelper, readTerminalSession } from "./io/helpers.js";
import { PANEL, cardModel, wanted } from "./lib/view.js";
import { effectivePrefs, inPanel } from "./lib/prefs.js";
import { sessionView } from "./lib/session.js";
import { NEVER_FETCHED, crashedState, fetchedState } from "./lib/fetch-state.js";
import { focusBar } from "./ui/focus.js";
import { focusModel, tabAgent } from "./lib/focus.js";
import { limitsPanel } from "./ui/panel.js";
import { settingsPanel } from "./ui/settings.js";

const FETCH_EVERY_S = 5 * 60;
const NOT_INSTALLED_FETCH_EVERY_S = 60 * 60;
const TICK_MS = 60 * 1000;

// The reading the bar would show for the agent's provider: the latest good one.
function readingOf(st, agent, providers) {
  const model = focusModel(agent, providers, null, 0);
  const s = model?.providerId ? st[model.providerId] : null;
  return s?.report?.status === "ok" ? s.report : s?.lastGood ?? null;
}

const sessionWanted = (prefs) => inPanel(prefs, "session") || prefs.sessionOnBar.length > 0;

function panelIsEmpty(view, panel, session, prefs) {
  const sessionPending = inPanel(prefs, "session") && (view.sessionChoices || view.sessionManual);
  return panel.empty && !session && !sessionPending;
}

export default class UsageLimits extends View {
  init(_props, cx) {
    Object.assign(this, {
      width: 0, panel: PANEL.LIMITS, open: false, hovered: null,
      providers: providersFor(props()), activeAccount: null,
      terminal: null, session: null, sessionReadAtMs: 0, sessionBusy: false, sessionChoices: null,
      sessionChoosing: false, sessionManual: false, sessionRevision: 0,
      lastFetchAtS: {}, fetching: {}, unwanted: {},
    });
    this.act = viewActions(this);
    this.sessionWas = sessionWanted(this.prefs());
    this.seenRefresh = shared(KEY_REFRESH) ?? 0;
    this.tick(cx, true);
    cx.timer.every(TICK_MS, (next) => this.tick(next, false));
  }

  prefs() {
    return effectivePrefs(shared(KEY_PREFS), props());
  }

  tick(cx, force) {
    const st = states();
    const prefs = this.prefs();
    for (const p of this.providers) {
      if (!wanted(prefs, p, st, this.providers)) continue;
      const every = st[p.id]?.installed === false ? NOT_INSTALLED_FETCH_EVERY_S : FETCH_EVERY_S;
      if (force || nowS() - (this.lastFetchAtS[p.id] ?? 0) >= every) this.fetch(p, cx);
    }
    this.readSession(cx);
    cx.notify();
  }

  fetch(p, cx) {
    if (this.fetching[p.id]) return;
    this.fetching[p.id] = true;
    this.lastFetchAtS[p.id] = nowS();
    cx.spawn(async (later) => {
      const prev = states()[p.id] ?? NEVER_FETCHED;
      const next = await runProviderHelper(p).then((r) => fetchedState(prev, p, r, nowS())).catch((e) => crashedState(prev, p, e, nowS()));
      this.fetching[p.id] = false;
      setShared(KEY_STATE, { ...states(), [p.id]: next });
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
    const want = this.providers.filter((p) => wanted(prefs, p, st, this.providers));
    for (const p of want) if (this.unwanted[p.id]) this.fetch(p, cx);
    this.unwanted = Object.fromEntries(this.providers.filter((p) => !want.includes(p)).map((p) => [p.id, true]));
    const asked = shared(KEY_REFRESH) ?? 0;
    if (asked === this.seenRefresh) return;
    this.seenRefresh = asked;
    for (const p of want) this.fetch(p, cx);
  }

  drawPanel(t, prefs) {
    const st = states();
    const panel = cardModel(st, nowS(), this.providers, prefs, this.activeAccount);
    const session = inPanel(prefs, "session") ? sessionView(this.session?.data, this.session?.title) : null;
    const empty = panelIsEmpty(this, panel, session, prefs);
    if (empty) this.panel = PANEL.SETTINGS;
    const draw = {
      t, act: this.act, prefs, providers: this.providers, hovered: this.hovered, cooling: refreshCooling(),
      choosing: this.sessionChoosing, choices: this.sessionChoices, manual: this.sessionManual,
    };
    return this.panel === PANEL.SETTINGS ? settingsPanel(!empty, st, draw) : limitsPanel(panel, session, draw);
  }

  render(cx) {
    const prefs = this.prefs();
    this.followFocus(cx, prefs);
    this.fetchNewlyWanted(cx, prefs);
    const t = theme();
    // Only the current tab's agent (ui/focus.js); the hover panel keeps every provider.
    const agent = tabAgent(agents(), focused());
    const st = agent ? states() : {};
    const model = agent ? focusModel(agent, this.providers, readingOf(st, agent, this.providers), nowS(), { remaining: prefs.showRemaining, prefs }) : null;
    return focusBar({
      model, border: props()?.border, align: prefs.barAlign, open: this.open,
      panel: this.drawPanel(t, prefs), onResize: this.act.resize, onOpenChange: this.act.openChange,
    }, t);
  }
}
