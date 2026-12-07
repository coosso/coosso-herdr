import { appHome, exec, home, readTextFile, shared } from "herdr";
import { exists, readdir } from "fs/promises";
import { runSh } from "./sh.js";
import { KEY_BINDINGS, codexBinding, sessionReadResult } from "../lib/session-binding.js";
import { detectNodeBinary, parseRuntimeNode } from "../../insights/runtime.mjs";
import { MOD } from "../../shared/mod.js";

const SPEND_HELPER_DEADLINE_MS = 15 * 1000;
const SESSION_HELPER_DEADLINE_MS = 15 * 1000;
const INSIGHTS_HELPER_DEADLINE_MS = 15 * 1000;
const SESSION_MODE_BY_APP = { "claude-code": "claude", codex: "codex", opencode: "opencode", pi: "pi" };
const CLAUDE_MODE = SESSION_MODE_BY_APP["claude-code"];
const NO_SESSION = { session: null, choices: null, manual: false };

const helperPath = (helper) => `${appHome()}/mods/${MOD}/${helper}`;
const folderName = (cwd) => (cwd ?? "").split("/").pop();

export function runProviderHelper(p) {
  const args = [helperPath(p.helper), ...(p.args ?? [])];
  return p.kind === "spend" ? runSh(args, { timeout: SPEND_HELPER_DEADLINE_MS }) : runSh(args);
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
    const args = [helperPath("helpers/session.sh"), app, String(pid)];
    if (binding) args.push(binding.id, binding.identity);
    if (app === CLAUDE_MODE) args.push(...claudeDirs);
    const result = await runSh(args, { timeout: SESSION_HELPER_DEADLINE_MS });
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

export async function readInsightsUsage(dayStartHour = 0) {
  try {
    const nodeBin = await resolveNodeBinary();
    const store = `${appHome()}/data/insights/insights.json`;
    const result = await exec(
      nodeBin,
      [
        "--no-warnings",
        helperPath("insights/presenter.mjs"),
        "popover",
        "--store",
        store,
        "--home",
        home(),
        "--options",
        JSON.stringify({ dayStartHour }),
      ],
      { timeout: INSIGHTS_HELPER_DEADLINE_MS },
    );
    if (result.code !== 0 || !result.stdout.trim()) return null;
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

function ledgerDataDir() {
  return `${appHome()}/data/insights`;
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
