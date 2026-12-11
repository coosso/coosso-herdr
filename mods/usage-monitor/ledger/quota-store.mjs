// Translates live Usage Monitor Limits reports (Claude Code, Codex, Antigravity)
// into canonical `quota_snapshots` rows in ledger.db.
import { createQuotaWriter } from "./schema.mjs";
import { cleanEmail } from "./account-resolver.mjs";

const FIVE_H_SEC = 5 * 3600;
const SEVEN_D_SEC = 7 * 86400;

export function classifyPlanAccount(providerId) {
  const id = String(providerId ?? "").trim();
  if (!id) return null;
  if (id === "claude" || id.startsWith("claude-")) return { accountId: id, harness: "claude" };
  if (id === "codex") return { accountId: "codex", harness: "codex" };
  if (id === "agy" || id === "antigravity") return { accountId: "agy", harness: "antigravity" };
  return null;
}

export function classifyLimitWindow(harness, win) {
  const id = String(win?.id ?? "").trim();
  const dur = Number(win?.durationSec) || 0;
  if (!id) return null;

  if (harness === "claude") {
    if (id === "session") return { poolId: "default", windowKind: "5h", durationSec: dur || FIVE_H_SEC };
    if (id === "weekly_all") return { poolId: "default", windowKind: "7d", durationSec: dur || SEVEN_D_SEC };
    if (id.startsWith("weekly_scoped:")) return { poolId: id, windowKind: "7d", durationSec: dur || SEVEN_D_SEC };
    if (dur > 0) return { poolId: "default", windowKind: dur >= 86400 ? "7d" : "5h", durationSec: dur };
    return null;
  }

  if (harness === "codex") {
    const colon = id.indexOf(":");
    const poolId = colon > 0 ? id.slice(0, colon) : "codex";
    const slot = colon > 0 ? id.slice(colon + 1) : id;
    const isWeekly = dur >= 86400 || slot === "secondary";
    return { poolId, windowKind: isWeekly ? "7d" : "5h", durationSec: dur || (isWeekly ? SEVEN_D_SEC : FIVE_H_SEC) };
  }

  if (harness === "antigravity") {
    const dash = id.indexOf("-");
    const poolId = dash > 0 ? id.slice(0, dash) : "gemini";
    if (poolId === "3p") return null;
    const span = dash > 0 ? id.slice(dash + 1) : id;
    const isWeekly = dur >= 86400 || span === "weekly" || span === "7d";
    return { poolId, windowKind: isWeekly ? "7d" : "5h", durationSec: dur || (isWeekly ? SEVEN_D_SEC : FIVE_H_SEC) };
  }

  return null;
}

export function recordLiveLimitReport(db, { providerId, report, machineId = "", source = "live", resolver = null } = {}) {
  const acct = classifyPlanAccount(providerId);
  if (!acct || !report || report.status !== "ok") return 0;
  const writer = createQuotaWriter(db);
  const plan = typeof report.plan === "string" ? report.plan : "";
  let count = 0;

  const recordWindows = (accountId, windows, obsRaw) => {
    const observedAtMs = Number(obsRaw) > 0
      ? (Number(obsRaw) < 1e12 ? Math.floor(Number(obsRaw) * 1000) : Math.floor(Number(obsRaw)))
      : Date.now();
    for (const w of windows ?? []) {
      if (!w || w.percent == null || !w.resetsAt) continue;
      const cls = classifyLimitWindow(acct.harness, w);
      if (!cls) continue;
      const resetsRaw = Number(w.resetsAt);
      if (!Number.isFinite(resetsRaw) || resetsRaw <= 0) continue;
      const resetsAtMs = resetsRaw < 1e12 ? Math.floor(resetsRaw * 1000) : Math.floor(resetsRaw);
      const res = writer.record({
        accountId,
        harness: acct.harness,
        poolId: cls.poolId,
        windowKind: cls.windowKind,
        windowId: String(w.id),
        durationSec: cls.durationSec,
        resetsAtMs,
        observedAtMs,
        usedPercent: Number(w.percent),
        plan,
        source,
        machineId,
      });
      if (res.recorded) count += 1;
    }
  };

  // Multi-account reports (e.g. Antigravity `agy-accounts.mjs`) carry per-account windows directly.
  if (Array.isArray(report.accounts) && report.accounts.length > 0) {
    for (const sub of report.accounts) {
      if (!sub || sub.status !== "ok" || !Array.isArray(sub.windows) || sub.windows.length === 0) continue;
      const email = cleanEmail(sub.email || sub.label);
      const subAccId = email
        ? `${acct.accountId}:${email}`
        : (sub.id ? `${acct.accountId}:${String(sub.id).replace(/^email:/i, "")}` : acct.accountId);
      recordWindows(subAccId, sub.windows, sub.observedAt ?? report.observedAt);
    }
    return count;
  }

  if (!Array.isArray(report.windows)) return 0;
  const observedAtMs = Number(report.observedAt) > 0
    ? (Number(report.observedAt) < 1e12 ? Math.floor(Number(report.observedAt) * 1000) : Math.floor(Number(report.observedAt)))
    : Date.now();
  const rawReportAcc = typeof report.account === "string" ? report.account.trim().toLowerCase() : "";
  const reportEmail = cleanEmail(rawReportAcc.includes(":") ? rawReportAcc.slice(rawReportAcc.indexOf(":") + 1) : rawReportAcc);
  let accountId = acct.accountId;
  if (rawReportAcc.includes(":") && rawReportAcc.startsWith(`${acct.accountId}:`)) {
    accountId = rawReportAcc;
  } else if (reportEmail && !accountId.includes(":")) {
    accountId = `${accountId}:${reportEmail}`;
  } else if (resolver && typeof resolver.resolveSnapshotAccount === "function") {
    accountId = resolver.resolveSnapshotAccount(accountId, acct.harness, observedAtMs);
  }
  recordWindows(accountId, report.windows, observedAtMs);
  return count;
}

export function recordLiveLimitStates(db, statesMap, machineId = "", resolver = null) {
  if (!statesMap || typeof statesMap !== "object") return 0;
  let total = 0;
  db.exec("BEGIN IMMEDIATE;");
  try {
    for (const [providerId, entry] of Object.entries(statesMap)) {
      const rep = entry?.report?.status === "ok"
        ? entry.report
        : (entry?.lastGood?.status === "ok" ? entry.lastGood : null);
      if (!rep) continue;
      total += recordLiveLimitReport(db, { providerId, report: rep, machineId, source: "live", resolver });
    }
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
  return total;
}
