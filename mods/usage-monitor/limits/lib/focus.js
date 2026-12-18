// The bar: which provider the current tab's agent uses, and its 5-hour and
// weekly windows, one row per group of limits (Antigravity has two). Kept
// free of `herdr` imports so it can be tested.
import { timeLeft, level, pace, tokens } from "./format.js";
import { apiOnBar, byOrder, isAlwaysShown, isShown, isWindowShown, sectionOrder } from "./prefs.js";
import { isApiQuota } from "./quota-groups.js";
import { quotaUnavailable } from "./report.js";
import { apiVendorOf, defaultApiAccounts } from "./api-accounts.js";

const HOUR_S = 3600;
const FIVE_HOURS_S = 5 * HOUR_S;
const WEEK_S = 7 * 24 * HOUR_S;
const NO_READING = "–";

// An agent's provider, from what it reports (`app`) or the program it runs.
const MATCHERS = [
  [/claude/, "claude"],
  [/codex/, "codex"],
  [/antigravity|\bagy\b|gemini/, "agy"],
];

export function providerIdFor(agent) {
  if (!agent) return null;
  const names = [agent.app, agent.program?.key, agent.program?.name].filter(Boolean).map((s) => String(s).toLowerCase());
  for (const name of names) {
    const hit = MATCHERS.find(([re]) => re.test(name));
    if (hit) return hit[1];
  }
  return null;
}

/** The agent the ring follows: the focused one if it's in the current tab, else the tab's first. */
export function tabAgent(agents, focus) {
  if (!focus?.tab) return null;
  const inTab = (agents ?? []).filter((a) => a.tab === focus.tab);
  return inTab.find((a) => a.address === focus.agent || a.address === focus.terminal || a.focused) ?? inTab[0] ?? null;
}

const live = (w, now) => w && w.percent != null && !(w.resetsAt != null && w.resetsAt <= now);

// A provider's own 5-hour and weekly windows, not a per-model or extra limit:
// those carry a prefix in `short` ("Opus", "gpt-5 wk").
const plain = (w) => !String(w.short ?? "").includes(" ") && !String(w.id ?? "").includes("scoped");

function pick(windows, durationSec, short) {
  const all = windows ?? [];
  return all.find((w) => w.durationSec === durationSec && plain(w))
    ?? all.find((w) => w.short === short)
    ?? all.find((w) => w.durationSec === durationSec)
    ?? null;
}

// A line of the bar. By default the share used fills the bar and the tick marks
// how much time is left; with `remaining`, the share left fills it and the tick
// marks how much of the window has passed, so the bar drains with use. The
// level (color) follows the share used either way.
function half(w, now, remaining = false) {
  if (!live(w, now)) return { fill: 0, level: "ok", left: NO_READING, percent: null, tick: null };
  const used = Math.min(100, Math.max(0, w.percent));
  const shown = remaining ? 100 - used : used;
  const elapsed = pace(w, now)?.elapsed ?? null;
  return {
    fill: shown / 100,
    level: level(w.percent),
    left: w.resetsAt != null ? timeLeft(w.resetsAt - now) : NO_READING,
    percent: shown,
    tick: elapsed == null ? null : remaining ? elapsed : 1 - elapsed,
  };
}

// Antigravity's limits come in groups: its own models' ("5h", "wk") and the
// others' ("others 5h", "others wk"), one row each, its own first.
function groups(id, windows) {
  if (id !== "agy") return [windows];
  const prefix = (w) => String(w.short ?? "").split(" ").slice(0, -1).join(" ");
  const names = [...new Set(windows.map(prefix))].sort((a, b) => Number(a !== "") - Number(b !== ""));
  return names.map((n) => windows.filter((w) => prefix(w) === n).map((w) => ({ ...w, short: w.short.split(" ").pop() })));
}

function row(id, windows, now, remaining, prefs) {
  const fiveWin = pick(windows, FIVE_HOURS_S, "5h");
  const weekWin = pick(windows, WEEK_S, "wk");
  const shown = (w) => !prefs || !w || isWindowShown(prefs, id, w.id, w.offBarByDefault === true);
  // Codex lists every window its plan has: a week without a 5-hour window (Pro)
  // means there is none, not that its reading is missing.
  const weekOnly = id === "codex" && Boolean(weekWin) && !fiveWin;
  const fiveHidden = weekOnly || Boolean(fiveWin && !shown(fiveWin));
  const weekHidden = Boolean(weekWin && !shown(weekWin));
  // If every window present in this group was explicitly unchecked, drop the group.
  if (prefs && windows.length > 0 && (!fiveWin || fiveHidden) && (!weekWin || weekHidden)) return null;
  return {
    five: fiveHidden ? null : half(fiveWin, now, remaining),
    week: weekHidden ? null : half(weekWin, now, remaining),
  };
}

/**
 * What the bar shows for the current tab: null without an agent there (or when
 * the agent's provider/windows are all hidden from the bar); else the provider,
 * its icon, and a row per visible group with its 5-hour and weekly lines,
 * showing the share used, or with `remaining` the share left.
 */
export function focusModel(agent, providers, reading, now, { remaining = false, prefs = null } = {}) {
  if (!agent) return null;
  const id = providerIdFor(agent);
  if (prefs && id && !isShown(prefs, id)) return null;
  const provider = (providers ?? []).find((p) => p.id === id) ?? null;
  if (!provider) return null;
  const windows = reading?.windows ?? [];
  const rows = groups(id, windows).map((g) => row(id, g, now, remaining, prefs)).filter(Boolean);
  if (prefs && windows.length > 0 && rows.length === 0) return null;
  return {
    providerId: id,
    name: provider.name,
    icon: provider.icon ?? agent.program?.icon ?? null,
    ...(reading?.activeAccountLabel ? { accountLabel: reading.activeAccountLabel } : {}),
    rows: rows.length ? rows : [row(id, [], now, remaining, null)],
  };
}

const readingForState = (s, provider) => (
  provider?.kind === "balance" || s?.report?.status === "ok" ? s?.report : s?.lastGood ?? null
);

export function providerFocusModel(provider, reading, now, { remaining = false, prefs = null } = {}) {
  if (!provider) return null;
  if (provider.kind === "balance") {
    return {
      providerId: provider.id,
      name: provider.name,
      icon: provider.icon ?? null,
      kind: "balance",
      balance: reading?.balance ?? null,
      valueLabel: reading?.valueLabel ?? "accountBalance",
      status: reading?.message ?? null,
    };
  }
  if (provider.kind === "spend") {
    const spend = reading?.spend;
    return {
      providerId: provider.id,
      name: provider.name,
      icon: provider.icon ?? null,
      kind: "spend",
      rows: [],
      spend: spend ? { today: tokens(spend.today), week: tokens(spend.week) } : { today: NO_READING, week: NO_READING },
    };
  }
  const windows = reading?.windows ?? [];
  if (isApiQuota(provider)) {
    const shown = windows.filter((w) => !prefs || isWindowShown(prefs, provider.id, w.id, w.offBarByDefault === true));
    return {
      providerId: provider.id,
      name: provider.name,
      icon: provider.icon,
      kind: "api-plan",
      windows: shown.slice(0, 2).map((w) => ({ label: w.short, ...half(w, now, remaining) })),
      status: reading?.message ?? null,
    };
  }
  const rows = groups(provider.id, windows).map((g) => row(provider.id, g, now, remaining, prefs)).filter(Boolean);
  if (prefs && windows.length > 0 && rows.length === 0) return null;
  return {
    providerId: provider.id,
    name: provider.name,
    icon: provider.icon ?? null,
    kind: "limits",
    ...(reading?.activeAccountLabel ? { accountLabel: reading.activeAccountLabel } : {}),
    rows: rows.length ? rows : [row(provider.id, [], now, remaining, null)],
  };
}

/**
 * Pinned subscriptions and the active agent's subscription come first,
 * followed by configured API quotas. A tab without an agent uses the
 * fallback agent when there are no other readings on the bar.
 */
export function focusModels(activeAgent, providers, states, now, { remaining = false, prefs = null, fallbackAgent = null } = {}) {
  const list = [];
  const api = [];
  const included = new Set();
  const defaults = defaultApiAccounts(providers ?? [], (p) => !quotaUnavailable(states?.[p.id]) && Boolean(states?.[p.id]?.report?.keySource));
  for (const p of providers ?? []) {
    const st = states?.[p.id];
    if (quotaUnavailable(st)) continue;
    const isApi = isApiQuota(p);
    const shown = isApi
      ? st?.report?.keySource && (prefs
        ? apiOnBar(prefs, p.id, defaults.get(apiVendorOf(p)) === p.id)
        : defaults.get(apiVendorOf(p)) === p.id)
      : isAlwaysShown(prefs, p.id);
    if (!shown) continue;
    const m = providerFocusModel(p, readingForState(st, p), now, { remaining, prefs });
    if (m) {
      (isApi ? api : list).push(m);
      included.add(p.id);
    }
  }
  const follow = activeAgent ?? (list.length === 0 && api.length === 0 ? fallbackAgent : null);
  if (follow) {
    const id = providerIdFor(follow);
    if (id && !included.has(id) && !quotaUnavailable(states?.[id])) {
      const p = providers?.find((provider) => provider.id === id);
      const m = focusModel(follow, providers, readingForState(states?.[id], p), now, { remaining, prefs });
      if (m) list.push(m);
    }
  }
  const ordered = { agents: byOrder(list, prefs?.order, (m) => m.providerId), api: byOrder(api, prefs?.order, (m) => m.providerId) };
  return sectionOrder(prefs).flatMap((id) => ordered[id]);
}
