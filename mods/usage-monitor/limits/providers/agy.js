import { makeWindow, okReport, errorReport, unavailableReport, toEpoch, jsonLines } from "../lib/report.js";

const SOURCE = "agy CLI";
const NO_REPLY = "No reply from agy";
const USAGE_FAILED = "agy could not read usage";
const NO_LIMITS = "No limits in agy's quota";
const PROBLEMS = {
  "old-version": (now) => unavailableReport(SOURCE, "Needs agy 1.1.11 or newer", now),
  "signed-out": (now) => unavailableReport(SOURCE, "Sign in to agy to see its limits", now),
  unreachable: (now) => errorReport(SOURCE, "agy couldn't reach Antigravity", now),
};
const HOUR_S = 3600;
const WEEK_S = 7 * 24 * HOUR_S;

const OWN_MODELS = "gemini";
const THIRD_PARTY = "3p";
const THIRD_PARTY_NAME = "others";
const SPANS = {
  "5h": { short: "5h", long: "5-hour", durationSec: 5 * HOUR_S },
  weekly: { short: "wk", long: "Weekly", durationSec: WEEK_S },
  "argon-wtu-weekly": { short: "argon wk", long: "Weekly · Argon", durationSec: WEEK_S },
};
const ORDER = ["gemini-5h", "gemini-weekly", "gemini-argon-wtu-weekly", "3p-5h", "3p-weekly"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const usedPercent = (b) => (1 - b.remaining_fraction) * 100;
const listOf = (v) => (Array.isArray(v) ? v : []);
const hasReading = (b) => isObject(b) && typeof b.id === "string" && typeof b.remaining_fraction === "number" && Number.isFinite(b.remaining_fraction);

function splitKey(key) {
  const dash = key.indexOf("-");
  return dash < 0 ? { group: null, span: key } : { group: key.slice(0, dash), span: key.slice(dash + 1) };
}

function groupName(group) {
  if (group === OWN_MODELS) return null;
  return group === THIRD_PARTY ? THIRD_PARTY_NAME : group;
}

function windowFrom(b) {
  const { group, span } = splitKey(b.id);
  const known = SPANS[span] ?? { short: span, long: span, durationSec: null };
  const name = groupName(group);
  return makeWindow({
    id: b.id,
    short: name ? `${name} ${known.short}` : known.short,
    long: name ? `${known.long} · ${name}` : known.long,
    percent: usedPercent(b),
    resetsAt: toEpoch(b.reset_time),
    durationSec: known.durationSec,
    offBarByDefault: group === THIRD_PARTY,
  });
}

const rank = (key) => (ORDER.includes(key) ? ORDER.indexOf(key) : ORDER.length);
const byRank = (a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id);

const bucketsOf = (reply) => listOf(reply.command?.data?.groups).flatMap((g) => listOf(g?.buckets));

function parseBuckets(buckets) {
  return listOf(buckets).filter(hasReading).sort(byRank).map(windowFrom);
}

function parseMultiAccount(reply, now) {
  const rawAccounts = listOf(reply.accounts).filter(isObject);
  if (rawAccounts.length === 0) return unavailableReport(SOURCE, NO_LIMITS, now);

  const accounts = rawAccounts.map((a) => {
    const windows = parseBuckets(a.buckets);
    const ok = a.status === "ok" && windows.length > 0;
    const status = ok ? "ok" : (a.status === "unavailable" ? "unavailable" : "error");
    const observedAt = toEpoch(a.observedAt) ?? now;
    return {
      id: String(a.id ?? ""),
      email: typeof a.email === "string" && a.email ? a.email : null,
      name: typeof a.name === "string" && a.name ? a.name : null,
      label: typeof a.label === "string" && a.label ? a.label : (a.email || a.name || String(a.id ?? "")),
      active: Boolean(a.active),
      status,
      cached: Boolean(a.cached),
      observedAt,
      message: ok ? null : (typeof a.message === "string" && a.message ? a.message : USAGE_FAILED),
      windows,
    };
  });

  const active = accounts.find((a) => a.active) ?? null;
  const primary = (active?.status === "ok" ? active : null)
    ?? accounts.find((a) => a.status === "ok")
    ?? null;
  const meta = {
    activeAccountId: typeof reply.activeAccountId === "string" ? reply.activeAccountId : (active?.id ?? null),
    activeAccountLabel: active?.label ?? primary?.label ?? null,
    uncollectedLogin: typeof reply.uncollectedLogin === "string" && reply.uncollectedLogin ? reply.uncollectedLogin : null,
    canSwitch: reply.canSwitch === true,
    accounts,
  };

  if (!primary) {
    const firstMsg = active?.message ?? accounts[0]?.message ?? USAGE_FAILED;
    const allUnavailable = accounts.every((a) => a.status === "unavailable");
    const base = allUnavailable ? unavailableReport(SOURCE, firstMsg, now) : errorReport(SOURCE, firstMsg, now);
    return { ...base, ...meta };
  }

  const newestObserved = accounts
    .filter((a) => a.status === "ok")
    .reduce((max, a) => Math.max(max, a.observedAt), primary.observedAt);
  return { ...okReport(SOURCE, now, primary.windows, null, newestObserved), ...meta };
}

export function parse(text, now) {
  const lines = jsonLines(text);
  const reply = lines.find((m) => m.multiAccount || m.problem || m.status);
  if (!reply) return errorReport(SOURCE, NO_REPLY, now);
  if (reply.multiAccount) return parseMultiAccount(reply, now);
  if (reply.problem) return PROBLEMS[reply.problem]?.(now) ?? errorReport(SOURCE, NO_REPLY, now);
  if (reply.status !== "SUCCESS") return errorReport(SOURCE, USAGE_FAILED, now);
  const windows = parseBuckets(bucketsOf(reply));
  if (windows.length === 0) return unavailableReport(SOURCE, NO_LIMITS, now);
  const report = okReport(SOURCE, now, windows);
  const acctLine = lines.find((m) => typeof m.account === "string" && m.account.trim());
  if (acctLine) report.account = acctLine.account.trim();
  return report;
}

// Immediately reflects a completed account switch in shared state before the
// background live quota poll finishes.
export function optimisticSwitchAgyState(prevState, targetAccountId) {
  if (!prevState || !targetAccountId) return prevState;
  const rewrite = (report) => {
    if (!report || !Array.isArray(report.accounts) || report.accounts.length === 0) return report;
    const accounts = report.accounts.map((a) => ({ ...a, active: a.id === targetAccountId }));
    const target = accounts.find((a) => a.id === targetAccountId) ?? null;
    if (!target) return report;
    return {
      ...report,
      activeAccountId: targetAccountId,
      activeAccountLabel: target.label ?? target.email ?? report.activeAccountLabel ?? null,
      accounts,
      ...(target.status === "ok" && target.windows?.length > 0 ? { windows: target.windows } : {}),
    };
  };
  return {
    ...prevState,
    report: rewrite(prevState.report),
    lastGood: rewrite(prevState.lastGood),
  };
}

export default {
  id: "agy",
  name: "Antigravity",
  icon: "icons/antigravity.svg",
  helper: "helpers/agy-limits.sh",
  nodeHelper: "helpers/agy-accounts.mjs",
  nodeArgs: ["quota"],
  activityRoots: ["~/.gemini/antigravity-cli/conversations", "~/.gemini/antigravity/conversations"],
  parse,
};
