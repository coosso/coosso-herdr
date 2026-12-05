import { appHome, exec, home, shared } from "herdr";
import { runSh } from "./sh.js";
import { KEY_BINDINGS, codexBinding, sessionReadResult } from "../lib/session-binding.js";
import { MOD } from "../lib/mod.js";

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
    const direct = await exec("node", ["-v"], { timeout: 3000 });
    if (direct.code === 0) {
      cachedNodeBinary = "node";
      return cachedNodeBinary;
    }
  } catch {
    // Fall through to shell discovery for nvm/fnm/homebrew installs.
  }
  try {
    const probe = 'command -v node || ls -1d "$HOME/.nvm/versions/node"/*/bin/node /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME/.fnm/current/bin/node" "$HOME/.mise/shims/node" "$HOME/.asdf/shims/node" 2>/dev/null | sort -V | tail -n 1';
    const found = await exec("sh", ["-c", probe], { timeout: 5000 });
    const bin = found.stdout.trim().split("\n").pop()?.trim();
    if (bin) {
      cachedNodeBinary = bin;
      return cachedNodeBinary;
    }
  } catch {
    // Ignore discovery failure.
  }
  return "node";
}

export async function readInsightsUsage(dayStartHour = 0) {
  try {
    const nodeBin = await resolveNodeBinary();
    const store = `${appHome()}/data/insights/store.json`;
    const result = await exec(
      nodeBin,
      [helperPath("helpers/insights-usage.mjs"), "--home", home(), "--store", store, "--day-start-hour", String(dayStartHour)],
      { timeout: INSIGHTS_HELPER_DEADLINE_MS },
    );
    if (result.code !== 0 || !result.stdout.trim()) return null;
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}
