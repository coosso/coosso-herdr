import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { FORK_AGENTS, PI_SESSION_LABEL } from "./fork-target.mjs";
import { codexThread, processPaths } from "./local-session.mjs";

const exec = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function json(value) {
  try { return JSON.parse(value); }
  catch { return null; }
}

function codexOptions(argv) {
  const values = new Set(["-s", "--sandbox", "-a", "--ask-for-approval", "-p", "--profile"]);
  const result = [];
  for (let i = 1; i < argv.length && argv[i] !== "--"; i++) {
    const arg = argv[i];
    const key = arg.split("=", 1)[0];
    if (arg === "--no-daemon" || (arg !== key && values.has(key))) result.push(arg);
    else if (values.has(arg) && argv[i + 1] && !argv[i + 1].startsWith("-")) result.push(arg, argv[++i]);
  }
  return result;
}

function withConfig(variable, config, defaults, argv) {
  if (!config || defaults.includes(config)) return argv;
  return ["env", variable + "=" + config, ...argv];
}

export function forkArguments(app, session, sourceArgv = [], folder) {
  switch (app) {
    case "codex":
      return withConfig("CODEX_HOME", session.config, [process.env.CODEX_HOME, join(homedir(), ".codex")],
        ["codex", "fork", session.id, ...codexOptions(sourceArgv), ...(folder ? ["--cd", folder] : [])]);
    case "claude-code":
      return withConfig("CLAUDE_CONFIG_DIR", session.config, [process.env.CLAUDE_CONFIG_DIR, join(homedir(), ".claude")],
        ["claude", "--resume", session.id, "--fork-session"]);
    case "pi":
      return ["pi", "--fork", session.path];
    case "antigravity":
      return ["agy", "--conversation", session.id];
    default:
      throw new Error("This agent has no supported fork command.");
  }
}

export function antigravitySession(paths) {
  const locks = new Set();
  const ids = new Set();
  for (const path of paths) {
    const directory = dirname(path);
    if (basename(dirname(directory)) !== "antigravity-cli") continue;
    const file = basename(path);
    if (basename(directory) === "presence" && file.endsWith(".lock")) {
      const id = basename(file, ".lock");
      if (uuid.test(id)) locks.add(id);
    } else if (basename(directory) === "conversations") {
      const id = file.replace(/\.db(?:-wal|-shm)?$/, "");
      if (id !== file && uuid.test(id)) ids.add(id);
    }
  }
  const candidates = locks.size ? locks : ids;
  return candidates.size === 1 ? [...candidates][0] : null;
}

function claudeSession(pid, paths) {
  const roots = new Set([process.env.CLAUDE_CONFIG_DIR, join(homedir(), ".claude")].filter(Boolean));
  for (const path of paths) {
    const directory = dirname(path);
    const projects = dirname(directory);
    if (basename(projects) === "projects" && uuid.test(basename(path, ".jsonl"))) roots.add(dirname(projects));
  }
  const matches = [];
  for (const config of roots) {
    try {
      const session = json(readFileSync(join(config, "sessions", pid + ".json"), "utf8"));
      if (session?.pid === pid && uuid.test(session.sessionId)) matches.push({ id: session.sessionId, config });
    } catch {}
  }
  return matches.length === 1 ? matches[0] : null;
}

function piSession(info, paths) {
  const pid = info.foreground.pid;
  const recorded = json(info.labels?.[PI_SESSION_LABEL]);
  if (recorded?.pid === pid && isAbsolute(recorded.path ?? "") && existsSync(recorded.path)) {
    return { path: recorded.path };
  }
  const candidates = [...new Set(paths.filter(path => /(?:[\\/])\d{4}-\d\d-\d\dT[^\\/]+_[a-f0-9-]+\.jsonl$/i.test(path)))];
  return candidates.length === 1 ? { path: candidates[0] } : null;
}

export async function activeForkSession(info) {
  const { app } = info.status;
  const { pid, argv = [] } = info.foreground;
  const paths = await processPaths(pid).catch(() => []);
  switch (app) {
    case "codex": {
      const thread = codexThread(paths);
      return thread?.rollout && existsSync(thread.rollout) ? { id: thread.id, config: dirname(thread.history) } : null;
    }
    case "claude-code":
      return claudeSession(pid, paths);
    case "pi":
      return piSession(info, paths);
    case "antigravity": {
      if (argv.some(arg => /^--remote-agent(?:=|$)/.test(arg))) return null;
      const id = antigravitySession(paths);
      return id && { id };
    }
    default:
      return null;
  }
}

export function forkAntigravity(id, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn("agy", ["acp"], { cwd, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const lines = createInterface({ input: child.stdout });
    let awaiting = 0;
    let finished = false;
    const send = (id, method, params) => {
      awaiting = id;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    };
    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      if (error) {
        child.kill();
        reject(new Error(error));
      } else {
        // Let ACP close its session store before opening the interactive fork.
        const cleanup = setTimeout(() => child.kill(), 1500);
        cleanup.unref();
        child.once("close", () => {
          clearTimeout(cleanup);
          resolve(value);
        });
      }
    };
    const timer = setTimeout(() => finish("Antigravity took too long to fork this conversation."), 9000);
    child.once("error", () => finish("Could not start Antigravity CLI."));
    child.once("exit", () => finish("Antigravity exited before completing the fork."));
    child.stdin.once("error", () => finish("Could not communicate with Antigravity CLI."));
    lines.on("line", line => {
      const reply = json(line);
      if (reply?.method || reply?.id !== awaiting) return;
      if (reply.id === 1) {
        if (!reply.result?.agentCapabilities?.sessionCapabilities?.fork) {
          finish("Update Antigravity CLI to a version that supports conversation forks.");
          return;
        }
        send(2, "session/fork", { sessionId: id, cwd, mcpServers: [] });
        return;
      }
      const newId = reply.result?.sessionId;
      if (!uuid.test(newId) || newId === id) {
        finish("Antigravity could not fork this conversation.");
        return;
      }
      finish(null, newId);
    });
    send(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  });
}

export function indexAfter(tabs, source, fork) {
  if (!tabs.some(tab => tab.id === fork)) return null;
  const index = tabs.filter(tab => tab.id !== fork).findIndex(tab => tab.id === source);
  return index < 0 ? null : index + 2;
}

function sourceSpace(state, request) {
  const space = state?.spaces?.find(item => item.id === request.space);
  const tab = space?.tabs.find(item => item.id === request.tab);
  if (space?.machine || !tab?.terminals.some(pane => pane.terminal === request.terminal)) {
    throw new Error("The source tab or its agent is no longer available.");
  }
  return space;
}

async function runJSON(binary, args) {
  const { stdout } = await exec(binary, args, { encoding: "utf8", timeout: 2500, windowsHide: true });
  const result = json(stdout);
  if (result?.error) throw new Error("Herdr could not complete the requested action.");
  return result;
}

const local = {
  list: () => runJSON("herdr-app", ["ls"]),
  inspect: terminal => runJSON("hc", ["get", terminal]),
  session: activeForkSession,
  forkAntigravity,
  action: (name, args) => runJSON("herdr-app", ["do", name, JSON.stringify(args)]),
};

export async function forkConversation(request, services = local) {
  const { app, space, tab, terminal } = request;
  if (!/^t[0-9a-z]+$/.test(terminal) || !Object.hasOwn(FORK_AGENTS, app)) throw new Error("This agent cannot be forked.");
  sourceSpace(await services.list(), request);
  const info = await services.inspect(terminal);
  const pid = info?.foreground?.pid;
  if (info?.status?.app !== app || !Number.isInteger(pid) || pid <= 0) {
    throw new Error("The source agent is no longer running in this tab.");
  }
  const folder = info.foreground.cwd ?? info.cwd;
  if (!folder || !isAbsolute(folder)) throw new Error("The source terminal's working directory is unavailable.");
  const session = await services.session(info);
  if (!session) {
    throw new Error(app === "pi" ? "Pi has no saved session attached. Install the Session Fork extension, then run /reload in Pi."
      : "Could not identify the source conversation. Make sure the agent has a saved session.");
  }
  if (app === "antigravity") session.id = await services.forkAntigravity(session.id, folder);
  sourceSpace(await services.list(), request);
  let created;
  try {
    created = await services.action("tab.new", {
      space, folder, argv: forkArguments(app, session, info.foreground.argv, folder), focus: false,
    });
    if (!created?.tab) throw new Error();
  } catch {
    throw new Error("Herdr could not open the fork in a new tab.");
  }
  try {
    const current = (await services.list()).spaces.find(item => item.id === space);
    const index = current && indexAfter(current.tabs, tab, created.tab);
    if (!index) throw new Error();
    await services.action("tab.move", { id: created.tab, index });
    await services.action("tab.select", { id: created.tab });
  } catch {
    throw new Error("The new tab was opened. Herdr could not place it next to the source tab.");
  }
  return created.tab;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const tab = await forkConversation(json(process.argv[2]) ?? {});
    console.log(JSON.stringify({ tab }));
  } catch (error) {
    const message = error.code ? "Could not reach Herdr or the source agent." : error.message;
    console.log(JSON.stringify({ error: message }));
    process.exitCode = 1;
  }
}
