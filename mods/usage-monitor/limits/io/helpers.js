import { appHome, exec, home, readTextFile, shared, writeTextFile } from "herdr";
import { exists, readdir } from "fs/promises";
import { runSh } from "./sh.js";
import { KEY_BINDINGS, codexBinding, sessionReadResult } from "../lib/session-binding.js";
import { isApiQuota } from "../lib/quota-groups.js";
import { apiVendorOf } from "../lib/api-accounts.js";
import { detectNodeBinary, isSupportedNodeVersion, parseRuntimeNode } from "../../stats/runtime.mjs";
import { MOD } from "../../shared/mod.js";

const SPEND_HELPER_DEADLINE_MS = 15 * 1000;
const AGY_QUOTA_DEADLINE_MS = 35 * 1000;
const AGY_SWITCH_DEADLINE_MS = 15 * 1000;
const AGY_LOGIN_DEADLINE_MS = 190 * 1000;
const SESSION_HELPER_DEADLINE_MS = 15 * 1000;
const STATS_HELPER_DEADLINE_MS = 15 * 1000;
const ACTIVITY_HELPER_DEADLINE_MS = 10 * 1000;
const BALANCE_HELPER = "helpers/account-balances.mjs";
const AGY_ACCOUNTS_HELPER = "helpers/agy-accounts.mjs";
const SESSION_MODE_BY_APP = { "claude-code": "claude", codex: "codex" };
const CLAUDE_MODE = SESSION_MODE_BY_APP["claude-code"];
const NO_SESSION = { session: null, choices: null, manual: false };

const helperPath = (helper) => `${appHome()}/mods/${MOD}/${helper}`;
const folderName = (cwd) => (cwd ?? "").split("/").pop();

export async function runProviderHelper(p) {
  if (isApiQuota(p)) return runBalanceHelper("read", apiVendorOf(p), p.id);
  if (p.nodeHelper) {
    return exec(await resolveNodeBinary(), [
      "--no-warnings", helperPath(p.nodeHelper), ...(p.nodeArgs ?? []), ledgerDataDir(), home(),
    ], { timeout: AGY_QUOTA_DEADLINE_MS });
  }
  const args = [helperPath(p.helper), ...(p.args ?? [])];
  return p.kind === "spend" ? runSh(args, { timeout: SPEND_HELPER_DEADLINE_MS }) : runSh(args);
}

async function runAgyAccountsHelper(action, extraArgs = [], timeout = AGY_SWITCH_DEADLINE_MS) {
  try {
    const res = await exec(await resolveNodeBinary(), [
      "--no-warnings", helperPath(AGY_ACCOUNTS_HELPER), action, ledgerDataDir(), home(), ...extraArgs,
    ], { timeout });
    const text = String(res.stdout ?? "").trim();
    if (text) return JSON.parse(text);
    return { ok: false, error: String(res.stderr ?? "").trim() || `Exit code ${res.code}` };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

export const listAgyAccounts = () => runAgyAccountsHelper("list", [], AGY_SWITCH_DEADLINE_MS);
export const switchAgyAccount = (accountId) => runAgyAccountsHelper("switch", [accountId], AGY_SWITCH_DEADLINE_MS);
export const removeAgyAccount = (accountId) => runAgyAccountsHelper("remove", [accountId], AGY_SWITCH_DEADLINE_MS);
export const importCurrentAgyAccount = () => runAgyAccountsHelper("import-current", [], AGY_SWITCH_DEADLINE_MS);
export const addAgyAccount = () => runAgyAccountsHelper("add", [], AGY_LOGIN_DEADLINE_MS);

async function runBalanceHelper(action, ...ids) {
  return exec(await resolveNodeBinary(), [helperPath(BALANCE_HELPER), action, ledgerDataDir(), ...ids], {
    timeout: SPEND_HELPER_DEADLINE_MS,
  });
}

const providerKeyPath = (id) => `${ledgerDataDir()}/provider-keys/${id}.key`;

export async function readSavedProviderKey(providerId) {
  try {
    return (await readTextFile(providerKeyPath(providerId)))?.trim() ?? "";
  } catch {
    return "";
  }
}

export async function writeProviderKey(providerId, key) {
  if (!/^[a-z0-9-]+$/.test(providerId)) return false;
  try {
    if ((await runBalanceHelper("prepare")).code !== 0) return false;
    const path = providerKeyPath(providerId);
    const expected = await readTextFile(path);
    if (key || expected !== null) await writeTextFile(path, key, expected);
    return true;
  } catch {
    return false;
  }
}

function bindingFor(app, terminal, pid) {
  if (app !== "codex") return null;
  return codexBinding(shared(KEY_BINDINGS), terminal, pid, shared("patchbay.chat.bindings"), shared("patchbay.sessions")?.boot);
}

export async function readTerminalSession(terminal, { claudeDirs = [], numbers = true } = {}) {
  try {
    const info = JSON.parse((await exec("hc", ["get", terminal])).stdout);
    const app = SESSION_MODE_BY_APP[info.status?.app];
    const pid = info.foreground?.pid;
    if (!app || !pid || (!numbers && app !== CLAUDE_MODE)) return NO_SESSION;
    const binding = bindingFor(app, terminal, pid);
    const options = { timeout: SESSION_HELPER_DEADLINE_MS };
    const result = app === "codex"
      ? await exec(await resolveNodeBinary(), [
        "--no-warnings", helperPath("helpers/codex-session.mjs"), String(pid), binding?.id ?? "", binding?.identity ?? "",
      ], options)
      : await runSh([helperPath("helpers/session.sh"), app, String(pid), ...claudeDirs], options);
    return sessionReadResult(result, app, binding, pid, folderName(info.cwd));
  } catch {
    return NO_SESSION;
  }
}

let cachedNodeBinary = null;

async function resolveNodeBinary() {
  if (cachedNodeBinary) return cachedNodeBinary;
  try {
    const runtimeRaw = await readTextFile(`${appHome()}/mods/${MOD}/runtime.json`);
    const configured = parseRuntimeNode(runtimeRaw);
    if (configured) {
      cachedNodeBinary = configured;
      return cachedNodeBinary;
    }
  } catch {
    // No explicit runtime override configured.
  }
  cachedNodeBinary = await detectNodeBinary({
    homeDir: home(),
    readdir,
    exists,
    exec,
  });
  return cachedNodeBinary;
}

// Newest conversation-log write per agent id, in epoch seconds (null: none).
// Null overall when the reading failed, so callers can fall back.
export async function readAgentActivity(rootsById) {
  try {
    const result = await exec(await resolveNodeBinary(), [
      "--no-warnings", helperPath("helpers/agent-activity.mjs"), home(), JSON.stringify(rootsById),
    ], { timeout: ACTIVITY_HELPER_DEADLINE_MS });
    return result.code === 0 ? JSON.parse(result.stdout) : null;
  } catch {
    return null;
  }
}

function ledgerDataDir() {
  return `${appHome()}/data/usage-monitor`;
}

// Sets the statistics time zone ("" follows the system clock) and shares it
// over WebDAV when that is set up. Resolves to { ok, shared, zone } or null.
export async function setStatsTimeZone(timeZone) {
  try {
    const nodeBin = await resolveNodeBinary();
    const res = await exec(
      nodeBin,
      ["--no-warnings", helperPath("ledger/cli.mjs"), "set-time-zone", "--data-dir", ledgerDataDir(), "--home", home(), "--zone", timeZone],
      { timeout: 20000 },
    );
    return res.code === 0 && res.stdout.trim() ? JSON.parse(res.stdout) : null;
  } catch {
    return null;
  }
}

export async function readStatsUsage(liveLimits = null, { ingest = true } = {}) {
  try {
    const nodeBin = await resolveNodeBinary();
    const store = `${ledgerDataDir()}/stats.json`;
    const args = [
      "--no-warnings",
      helperPath("stats/presenter.mjs"),
      "popover",
      "--store",
      store,
      "--home",
      home(),
    ];
    const opts = {};
    if (liveLimits && Object.keys(liveLimits).length > 0) opts.liveLimits = liveLimits;
    if (ingest === false) opts.ingest = false;
    if (Object.keys(opts).length > 0) {
      args.push("--options", JSON.stringify(opts));
    }
    const result = await exec(
      nodeBin,
      args,
      { timeout: STATS_HELPER_DEADLINE_MS },
    );
    if (result.code !== 0 || !result.stdout.trim()) return null;
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

export async function readWebdavSyncConfig() {
  try {
    const nodeBin = await resolveNodeBinary();
    const res = await exec(
      nodeBin,
      ["--no-warnings", helperPath("ledger/cli.mjs"), "read-config", "--data-dir", ledgerDataDir(), "--home", home()],
      { timeout: 10000 },
    );
    return res.code === 0 && res.stdout.trim() ? JSON.parse(res.stdout) : null;
  } catch {
    return null;
  }
}

export async function writeWebdavSyncConfig(cfg) {
  try {
    const nodeBin = await resolveNodeBinary();
    const res = await exec(
      nodeBin,
      ["--no-warnings", helperPath("ledger/cli.mjs"), "write-config", "--data-dir", ledgerDataDir(), "--home", home(), "--config", JSON.stringify(cfg)],
      { timeout: 10000 },
    );
    return res.code === 0 && res.stdout.trim() ? JSON.parse(res.stdout) : null;
  } catch {
    return null;
  }
}

export async function runWebdavSync({ force = false } = {}) {
  try {
    const nodeBin = await resolveNodeBinary();
    const args = ["--no-warnings", helperPath("ledger/cli.mjs"), "sync", "--data-dir", ledgerDataDir(), "--home", home()];
    if (force) args.push("--force");
    const res = await exec(nodeBin, args, { timeout: 30000 });
    if (res.stdout.trim()) return JSON.parse(res.stdout);
    return { ok: false, error: res.stderr.trim() || `Exit code ${res.code}` };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

export async function recordLiveQuotaSnapshot(providerId, report) {
  try {
    if (!providerId || !report || report.status !== "ok") return null;
    const nodeBin = await resolveNodeBinary();
    const payload = JSON.stringify({ providerId, report });
    const res = await exec(
      nodeBin,
      ["--no-warnings", helperPath("ledger/cli.mjs"), "record-quota", "--data-dir", ledgerDataDir(), "--home", home(), "--payload", payload],
      { timeout: 10000 },
    );
    return res.code === 0 && res.stdout.trim() ? JSON.parse(res.stdout) : null;
  } catch {
    return null;
  }
}

export async function setManualExhaustedCycle(spec) {
  try {
    if (!spec?.accountId || !spec?.harness || !spec?.resetsAtMs) return null;
    const nodeBin = await resolveNodeBinary();
    const res = await exec(
      nodeBin,
      ["--no-warnings", helperPath("ledger/cli.mjs"), "mark-exhausted", "--data-dir", ledgerDataDir(), "--home", home(), "--payload", JSON.stringify(spec)],
      { timeout: 15000 },
    );
    return res.code === 0 && res.stdout.trim() ? JSON.parse(res.stdout) : null;
  } catch {
    return null;
  }
}

export async function syncSharedStatsSettings() {
  try {
    const nodeBin = await resolveNodeBinary();
    const res = await exec(
      nodeBin,
      ["--no-warnings", helperPath("ledger/cli.mjs"), "sync-settings", "--data-dir", ledgerDataDir(), "--home", home()],
      { timeout: 15000 },
    );
    return res.code === 0 && res.stdout.trim() ? JSON.parse(res.stdout) : null;
  } catch {
    return null;
  }
}
