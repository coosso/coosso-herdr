// Compact per-account cycle token summaries shared by the Limits hover cards
// (Dashboard, bottom-bar popover, and menubar popup). Pure JS so both Node
// (`stats/presenter.mjs`) and QuickJS controllers can import it safely.
import { hasMultiAccountSwitcher } from "./view.js";

/** Maps a Limits provider ID to its Plan Usage harness key. */
export function providerHarness(providerId) {
  const id = String(providerId ?? "").trim().toLowerCase();
  if (!id) return null;
  if (id === "agy" || id === "antigravity") return "antigravity";
  if (id === "claude" || id.startsWith("claude-")) return "claude";
  if (id === "codex") return "codex";
  return null;
}

/** Merges model rows across thinking efforts so each model appears once. */
function mergeCycleModels(rows) {
  const byModel = new Map();
  for (const row of rows ?? []) {
    const model = String(row?.model ?? "").trim();
    if (!model) continue;
    const tokens = row.tokens ?? 0;
    const nonCacheTokens = row.nonCacheTokens ?? 0;
    if (tokens <= 0 && nonCacheTokens <= 0) continue;
    const entry = byModel.get(model) ?? { model, tokens: 0, nonCacheTokens: 0 };
    entry.tokens += tokens;
    entry.nonCacheTokens += nonCacheTokens;
    byModel.set(model, entry);
  }
  return [...byModel.values()].sort(
    (a, b) => (b.tokens - a.tokens) || (b.nonCacheTokens - a.nonCacheTokens) || a.model.localeCompare(b.model),
  );
}

function summarizeCycleWindow(win) {
  if (!win) return null;
  const actual = win.actual ?? {};
  return {
    isCurrent: Boolean(win.isCurrent),
    startMs: win.startMs ?? null,
    endMs: win.endMs ?? null,
    tokens: actual.tokens ?? 0,
    nonCacheTokens: actual.nonCacheTokens ?? 0,
    models: mergeCycleModels(win.models),
  };
}

/**
 * All-time figures for an account's default pool. Prefers the pool's
 * `cycleStats` (computed over every cycle); falls back to the visible cycles
 * for plan-usage data written before that field existed.
 */
function summarizeLifetime(pool, windows7d) {
  const st = pool?.cycleStats;
  if (st && Number.isFinite(st.cycles)) {
    return {
      cycles: st.cycles,
      tokens: st.tokens ?? 0,
      nonCacheTokens: st.nonCacheTokens ?? 0,
      peakTokens: st.peakTokens ?? 0,
      peakNonCacheTokens: st.peakNonCacheTokens ?? 0,
      sinceMs: st.sinceMs ?? null,
    };
  }
  if (windows7d.length === 0) return null;
  const out = { cycles: pool?.total7dCount ?? windows7d.length, tokens: 0, nonCacheTokens: 0, peakTokens: 0, peakNonCacheTokens: 0, sinceMs: null };
  for (const w of windows7d) {
    const tok = w?.actual?.tokens ?? 0;
    const nc = w?.actual?.nonCacheTokens ?? 0;
    out.tokens += tok;
    out.nonCacheTokens += nc;
    out.peakTokens = Math.max(out.peakTokens, tok);
    out.peakNonCacheTokens = Math.max(out.peakNonCacheTokens, nc);
    if (Number.isFinite(w?.startMs) && (out.sinceMs == null || w.startMs < out.sinceMs)) out.sinceMs = w.startMs;
  }
  return out;
}

const WEEK_MS = 7 * 24 * 3600 * 1000;

/**
 * How long the account has been subscribed, in weeks: the real time since its
 * first recorded cycle began, not the number of 7-day cycles (weeks without
 * use have no cycle). One decimal under 10 weeks, whole weeks after; null
 * without a start.
 */
export function subscriptionWeeks(sinceMs, nowMs) {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(nowMs) || nowMs <= sinceMs) return null;
  const weeks = (nowMs - sinceMs) / WEEK_MS;
  if (weeks >= 10) return Math.round(weeks);
  return Math.max(0.1, Math.round(weeks * 10) / 10);
}

/**
 * Extracts a compact per-account current-cycle summary list from `planUsage`.
 * Small enough to live in `shared.json` without affecting QuickJS render speed.
 */
export function summarizePlanAccounts(planUsage) {
  const accounts = planUsage?.accounts;
  if (!Array.isArray(accounts) || accounts.length === 0) return [];
  const out = [];
  for (const acct of accounts) {
    if (!acct?.id || !acct?.harness) continue;
    const pool = acct.pools?.[acct.defaultPool] ?? null;
    const windows7d = Array.isArray(pool?.windows7d) ? pool.windows7d : [];
    const currentWin = windows7d.find((w) => w?.isCurrent) ?? windows7d[0] ?? null;
    out.push({
      id: acct.id,
      harness: acct.harness,
      email: acct.email || null,
      accountLabel: acct.accountLabel || null,
      plan: acct.plan || null,
      cycle: summarizeCycleWindow(currentWin),
      lifetime: summarizeLifetime(pool, windows7d),
    });
  }
  return out;
}

/**
 * Compacts live provider states (`usage-monitor.state`) down to the minimal
 * window metadata accepted by `derivePlanUsageFromLedger`.
 */
export function compactLivePlanLimits(states) {
  const out = {};
  for (const [id, entry] of Object.entries(states ?? {})) {
    if (!providerHarness(id)) continue;
    const rep = entry?.report?.status === "ok"
      ? entry.report
      : (entry?.lastGood?.status === "ok" ? entry.lastGood : null);
    if (!rep) continue;
    const mapWin = (w) => ({
      id: w.id,
      percent: w.percent,
      resetsAt: w.resetsAt,
      durationSec: w.durationSec,
    });
    if (Array.isArray(rep.accounts) && rep.accounts.length > 0) {
      const accounts = rep.accounts
        .filter((a) => a && a.status === "ok" && Array.isArray(a.windows) && a.windows.length > 0)
        .map((a) => ({
          id: a.id ?? "",
          email: a.email ?? null,
          label: a.label ?? null,
          status: a.status,
          observedAt: a.observedAt ?? rep.observedAt ?? 0,
          windows: a.windows.map(mapWin),
        }));
      if (accounts.length > 0) {
        out[id] = {
          report: {
            status: "ok",
            plan: rep.plan ?? null,
            observedAt: rep.observedAt ?? 0,
            accounts,
          },
        };
        continue;
      }
    }
    if (!Array.isArray(rep.windows) || rep.windows.length === 0) continue;
    out[id] = {
      report: {
        status: "ok",
        plan: rep.plan ?? null,
        account: rep.account ?? null,
        observedAt: rep.observedAt ?? 0,
        windows: rep.windows.map(mapWin),
      },
    };
  }
  return Object.keys(out).length > 0 ? out : null;
}

function normEmail(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  return s.includes("@") ? s : "";
}

/** Finds the matching compact plan summary for a Limits provider/account. */
export function matchPlanAccount(planAccounts, providerId, acct = null) {
  const harness = providerHarness(providerId);
  if (!harness || !Array.isArray(planAccounts) || planAccounts.length === 0) return null;
  const candidates = planAccounts.filter((a) => a?.harness === harness);
  if (candidates.length === 0) return null;

  const targetEmail = normEmail(acct?.email) || normEmail(acct?.label);
  if (targetEmail) {
    const exact = candidates.find((c) => normEmail(c.email) === targetEmail
      || String(c.id ?? "").toLowerCase().endsWith(`:${targetEmail}`));
    if (exact) return exact;
    const local = targetEmail.split("@")[0];
    const byLocal = candidates.find((c) => String(c.accountLabel ?? "").toLowerCase() === local);
    if (byLocal) return byLocal;
    return null;
  }

  const targetLabel = String(acct?.label ?? "").trim().toLowerCase();
  if (targetLabel) {
    const byLabel = candidates.find((c) => String(c.accountLabel ?? "").toLowerCase() === targetLabel
      || String(c.id ?? "").toLowerCase().endsWith(`:${targetLabel}`));
    if (byLabel) return byLabel;
  }

  // Secondary Claude profile (e.g. `claude-work`).
  if (providerId.startsWith("claude-")) {
    const slug = providerId.slice("claude-".length).toLowerCase();
    const bySlug = candidates.find((c) => String(c.accountLabel ?? "").toLowerCase() === slug
      || String(c.id ?? "").toLowerCase().includes(slug));
    if (bySlug) return bySlug;
  }

  // Single-account provider with a single ledger account for this harness.
  if (!acct && candidates.length === 1) return candidates[0];
  return null;
}

/**
 * Resolves the list of account detail cards to show in the parallel hover
 * flyout for a Limits card `g`. Returns `null` when no flyout should open.
 */
export function buildFlyoutAccounts(g, planAccounts = []) {
  if (!g || g.kind === "spend" || g.kind === "balance") return null;

  if (hasMultiAccountSwitcher(g)) {
    // A fixed order (by address): switching accounts must not move the cards.
    const key = (a) => String(a.email || a.label || a.id || "").toLowerCase();
    const ordered = [...g.accounts].sort((a, b) => key(a).localeCompare(key(b)));
    const accounts = ordered.map((acct) => ({
      ...acct,
      plan: matchPlanAccount(planAccounts, g.providerId, acct),
    }));
    return { mode: "multi", accounts };
  }

  const single = Array.isArray(g.accounts) && g.accounts.length === 1 ? g.accounts[0] : null;
  const plan = matchPlanAccount(planAccounts, g.providerId, single);
  if (!plan?.cycle) return null;

  const label = single?.label || plan.email || plan.accountLabel || g.name;
  return {
    mode: "single",
    accounts: [{
      id: single?.id ?? plan.id,
      label,
      email: single?.email ?? plan.email ?? null,
      active: true,
      cached: Boolean(single?.cached),
      canSwitch: false,
      failed: false,
      dim: Boolean(g.dim),
      status: g.status ?? "",
      rows: g.rows ?? [],
      plan,
    }],
  };
}

// Geometry of one flyout account card (see `accountDetailCard`): a header
// line over the quota lines, which use the bottom bar's two-line rhythm
// (`QUOTA_LINE_H` / `QUOTA_LINE_GAP` in `ui/focus.js`).
export const ACCOUNT_CARD = Object.freeze({
  border: 1,
  padY: 8,
  headerH: 18,
  gap: 6,
  lineH: 11,
  lineGap: 2,
});

/** Smallest height that holds a card with `lineCount` quota lines. */
export function accountCardHeight(lineCount) {
  const n = Math.max(2, lineCount | 0);
  const g = ACCOUNT_CARD;
  const lines = n * g.lineH + (n - 1) * g.lineGap;
  // The token figures beside the quota lines keep the same two-line rhythm.
  return g.border * 2 + (g.padY - 1) * 2 + g.headerH + g.gap + lines;
}

/**
 * One height for every card of a flyout: the hovered provider's own height
 * (`slotH`), grown only when some account has more quota lines than fit.
 */
export function flyoutCardHeight(flyout, slotH = 0) {
  const most = Math.max(0, ...(flyout?.accounts ?? []).map((a) => (a.rows ?? []).length));
  return Math.max(Math.round(slotH || 0), accountCardHeight(most));
}

/**
 * Computes the bottom margin (`mb`) inside `h_flex().items_end()` so a single
 * flyout card aligns pixel-exact with the hovered provider's upper/lower
 * divider bounds, and multi-account stacks extend downward (never crossing the
 * panel's bottom edge) or upward cleanly.
 */
export function flyoutBottomMargin(slot, cardH, accountCount, panelH, cardGap = 8) {
  const stackH = accountCount * cardH + Math.max(0, accountCount - 1) * cardGap;
  const slotBottomY = slot.top + cardH;
  if (accountCount <= 1) {
    return Math.max(0, Math.round(panelH - Math.min(panelH, slotBottomY)));
  }
  if (slot.top + stackH <= panelH) {
    return Math.round(panelH - (slot.top + stackH));
  }
  if (slotBottomY - stackH >= 0) {
    return Math.max(0, Math.round(panelH - Math.min(panelH, slotBottomY)));
  }
  return 0;
}
