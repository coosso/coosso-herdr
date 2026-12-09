import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { FORK_AGENTS, FORK_APP_LABEL, PI_SESSION_LABEL, PROMPT_LABEL, READY_STATES } from "./fork-target.mjs";
import { codexThread, processPaths } from "./local-session.mjs";

const exec = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function json(value) {
  try { return JSON.parse(value); }
  catch { return null; }
}

const FORWARDED_OPTIONS = {
  codex: {
    flags: new Set(["--no-daemon", "--dangerously-bypass-approvals-and-sandbox"]),
    values: new Set(["-s", "--sandbox", "-a", "--ask-for-approval", "-p", "--profile"]),
  },
  "claude-code": {
    flags: new Set(["--dangerously-skip-permissions", "--bare"]),
    values: new Set(["--permission-mode", "--agent"]),
  },
  pi: {
    flags: new Set(["--no-extensions", "-ne", "--no-mcp", "--no-skills", "-ns", "--offline"]),
    values: new Set(),
  },
  antigravity: {
    flags: new Set(["--dangerously-skip-permissions", "--sandbox"]),
    values: new Set(["--mode", "--agent"]),
  },
};

function forwardedOptions(app, argv) {
  const spec = FORWARDED_OPTIONS[app];
  if (!spec || !Array.isArray(argv)) return [];
  const result = [];
  for (let i = 1; i < argv.length && argv[i] !== "--"; i++) {
    const arg = argv[i];
    const key = arg.split("=", 1)[0];
    if (spec.flags.has(arg) || (arg !== key && spec.values.has(key))) result.push(arg);
    else if (spec.values.has(arg) && argv[i + 1] && !argv[i + 1].startsWith("-")) result.push(arg, argv[++i]);
  }
  return result;
}

function withConfig(variable, config, defaults, argv) {
  if (!config || defaults.includes(config)) return argv;
  return ["env", variable + "=" + config, ...argv];
}

export function forkArguments(app, session, sourceArgv = [], folder) {
  const options = forwardedOptions(app, sourceArgv);
  switch (app) {
    case "codex":
      return withConfig("CODEX_HOME", session.config, [process.env.CODEX_HOME, join(homedir(), ".codex")],
        ["codex", "fork", session.id, ...options, ...(folder ? ["--cd", folder] : [])]);
    case "claude-code":
      return withConfig("CLAUDE_CONFIG_DIR", session.config, [process.env.CLAUDE_CONFIG_DIR, join(homedir(), ".claude")],
        ["claude", "--resume", session.id, "--fork-session", ...options]);
    case "pi":
      return ["pi", "--fork", session.path, ...options];
    case "antigravity":
      return ["agy", "--conversation", session.id, ...options];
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

function readClaudeSession(pid, roots) {
  const matches = [];
  for (const config of roots) {
    try {
      const session = json(readFileSync(join(config, "sessions", pid + ".json"), "utf8"));
      if (session?.pid === pid && uuid.test(session.sessionId)) matches.push({ id: session.sessionId, config });
    } catch {}
  }
  return matches.length === 1 ? matches[0] : null;
}

function claudeRootsFromPaths(paths) {
  const roots = new Set();
  for (const path of paths) {
    const directory = dirname(path);
    const projects = dirname(directory);
    if (basename(projects) === "projects" && uuid.test(basename(path, ".jsonl"))) roots.add(dirname(projects));
  }
  return roots;
}

function piLabeledSession(info) {
  const pid = info.foreground.pid;
  const recorded = json(info.labels?.[PI_SESSION_LABEL]);
  if (recorded?.pid === pid && isAbsolute(recorded.path ?? "") && existsSync(recorded.path)) {
    return { path: recorded.path };
  }
  return null;
}

function piSessionFromPaths(paths) {
  const candidates = [...new Set(paths.filter(path => /(?:[\\/])\d{4}-\d\d-\d\dT[^\\/]+_[a-f0-9-]+\.jsonl$/i.test(path)))];
  return candidates.length === 1 ? { path: candidates[0] } : null;
}

function codexSavedRollout(config, id) {
  let files;
  try {
    files = readdirSync(config)
      .filter(name => /^state_\d+\.sqlite$/.test(name))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  } catch {
    return null;
  }
  for (const name of files) {
    let db;
    try {
      db = new DatabaseSync(join(config, name), { readOnly: true });
      const row = db.prepare("SELECT rollout_path FROM threads WHERE id = ?").get(id);
      if (typeof row?.rollout_path === "string" && existsSync(row.rollout_path)) return row.rollout_path;
    } catch {} finally {
      try { db?.close(); } catch {}
    }
  }
  return null;
}

export async function activeForkSession(info, readPaths = processPaths) {
  const { app } = info.status;
  const { pid, argv = [] } = info.foreground;
  switch (app) {
    case "codex": {
      const paths = await readPaths(pid).catch(() => []);
      const thread = codexThread(paths);
      if (!thread) return null;
      const config = dirname(thread.history);
      const rollout = thread.rollout && existsSync(thread.rollout)
        ? thread.rollout
        : codexSavedRollout(config, thread.id);
      return rollout ? { id: thread.id, config } : null;
    }
    case "claude-code": {
      const defaults = new Set([process.env.CLAUDE_CONFIG_DIR, join(homedir(), ".claude")].filter(Boolean));
      const direct = readClaudeSession(pid, defaults);
      if (direct) return direct;
      const paths = await readPaths(pid).catch(() => []);
      return readClaudeSession(pid, new Set([...defaults, ...claudeRootsFromPaths(paths)]));
    }
    case "pi": {
      const labeled = piLabeledSession(info);
      if (labeled) return labeled;
      const paths = await readPaths(pid).catch(() => []);
      return piSessionFromPaths(paths);
    }
    case "antigravity": {
      if (argv.some(arg => /^--remote-agent(?:=|$)/.test(arg))) return null;
      const paths = await readPaths(pid).catch(() => []);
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
      } else if (child.exitCode !== null || child.signalCode !== null) {
        resolve(value);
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

export function antigravityLauncherArguments(sessionId, folder, sourceArgv = [], {
  nodePath = process.execPath,
  scriptPath = fileURLToPath(import.meta.url),
} = {}) {
  const options = forwardedOptions("antigravity", sourceArgv);
  return [
    "/bin/sh",
    "-c",
    'id=$("$1" "$2" --fork-antigravity "$3" "$4") || exit $?; shift 4; exec agy --conversation "$id" "$@"',
    "session-fork",
    nodePath,
    scriptPath,
    sessionId,
    folder,
    ...options,
  ];
}

// Place the fork immediately to the right of the source tab while keeping the
// source tab focused and uninterrupted.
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
  label: (terminal, entries) => runJSON("hc", ["label", "--json", terminal, ...entries.map(([key, value]) => `${key}=${value}`)]),
  submit: terminal => runJSON("hc", ["keys", "--json", terminal, "enter"]),
  wait: delay,
};

// Until the forked agent has loaded the conversation, a message sent in the source
// would also land in the forked copy.
async function waitUntilLoaded(terminal, app, services) {
  for (const deadline = Date.now() + 15000; Date.now() < deadline; await services.wait(150)) {
    const info = await services.inspect(terminal).catch(() => null);
    if (info?.status?.app === app && READY_STATES.includes(info.status.state)) return;
    if (info?.state && info.state !== "live") throw new Error("The forked agent exited before loading the conversation.");
  }
  throw new Error("The fork opened, but the agent did not finish loading the conversation.");
}

export async function forkConversation(request, services = local) {
  const { app, space, tab, terminal } = request;
  if (!/^t[0-9a-z]+$/.test(terminal) || !Object.hasOwn(FORK_AGENTS, app)) throw new Error("This agent cannot be forked.");
  const [initialState, info] = await Promise.all([services.list(), services.inspect(terminal)]);
  const currentSpace = sourceSpace(initialState, request);
  const pid = info?.foreground?.pid;
  if (info?.status?.app !== app || !Number.isInteger(pid) || pid <= 0) {
    throw new Error("The source agent is no longer running in this tab.");
  }
  if (!READY_STATES.includes(info.status.state)) throw new Error("Wait for the agent to finish its turn, then fork.");
  const folder = info.foreground.cwd ?? info.cwd;
  if (!folder || !isAbsolute(folder)) throw new Error("The source terminal's working directory is unavailable.");
  const session = await services.session(info);
  if (!session) {
    throw new Error(app === "pi" ? "Pi has no saved session attached. Install the Session Fork extension, then run /reload in Pi."
      : "Could not identify the source conversation. Make sure the agent has a saved session.");
  }
  const argv = app === "antigravity"
    ? antigravityLauncherArguments(session.id, folder, info.foreground.argv)
    : forkArguments(app, session, info.foreground.argv, folder);
  const name = typeof request.name === "string" && request.name.trim() ? request.name.trim() : undefined;
  let created;
  try {
    created = await services.action("tab.new", {
      space,
      folder,
      argv,
      focus: false,
      ...(name ? { name } : {}),
    });
    if (!created?.tab) throw new Error();
  } catch {
    throw new Error("Herdr could not open the fork in a new tab.");
  }
  try {
    const index = indexAfter([...currentSpace.tabs, { id: created.tab }], tab, created.tab);
    if (!index) throw new Error();
    await services.action("tab.move", { id: created.tab, index });
  } catch {
    throw new Error("The new tab was opened. Herdr could not place it next to the source tab.");
  }
  const promptLabel = (typeof info.labels?.[PROMPT_LABEL] === "string" && info.labels[PROMPT_LABEL])
    || (typeof request.prompt === "string" && request.prompt)
    || null;
  const labelEntries = [[FORK_APP_LABEL, app], ...(promptLabel ? [[PROMPT_LABEL, promptLabel]] : [])];
  const needForkTerminal = Boolean(services.label || request.send);
  let fork = created.terminal;
  if (!fork && needForkTerminal) {
    const latestSpace = (await services.list().catch(() => null))?.spaces?.find(item => item.id === space);
    fork = latestSpace?.tabs.find(item => item.id === created.tab)?.terminals?.[0]?.terminal;
  }
  if (fork && services.label) {
    await services.label(fork, labelEntries).catch(() => {});
  }
  if (request.send) {
    if (!fork) throw new Error("The fork opened, but its terminal could not be inspected.");
    await waitUntilLoaded(fork, app, services);
    const latest = await services.inspect(terminal).catch(() => null);
    if (latest?.status?.app === app && latest?.foreground?.pid === pid && READY_STATES.includes(latest.status.state)) {
      try { await services.submit(terminal); }
      catch { throw new Error("The fork is ready, but the draft could not be sent."); }
    }
  }
  return created.tab;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv[2] === "--fork-antigravity") {
    try {
      const newId = await forkAntigravity(process.argv[3], process.argv[4]);
      process.stdout.write(newId + "\n");
    } catch (error) {
      process.stderr.write((error?.message || "Antigravity could not fork this conversation.") + "\n");
      process.exitCode = 1;
    }
  } else {
    try {
      const tab = await forkConversation(json(process.argv[2]) ?? {});
      console.log(JSON.stringify({ tab }));
    } catch (error) {
      const message = error.code ? "Could not reach Herdr or the source agent." : error.message;
      console.log(JSON.stringify({ error: message }));
      process.exitCode = 1;
    }
  }
}
