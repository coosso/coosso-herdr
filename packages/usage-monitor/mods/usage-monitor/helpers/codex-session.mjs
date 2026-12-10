import { spawnSync } from "node:child_process";
import { createReadStream, readdirSync, readlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

// Exit 0 prints session usage, 1 reports no reading, and 2 prints manual choices.
const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function command(binary, ...args) {
  const result = spawnSync(binary, args, {
    env: { ...process.env, LC_ALL: "C" }, timeout: 2000, windowsHide: true,
  });
  return result.stdout ?? Buffer.alloc(0);
}

function lsofPaths(output) {
  return output.toString("latin1").split("\n").filter((line) => line.startsWith("n")).map((line) => {
    const path = line.slice(1).replace(/\\(\\|x[\da-f]{2})/gi, (_, escape) => (
      escape === "\\" ? "\\" : String.fromCharCode(Number.parseInt(escape.slice(1), 16))
    ));
    return Buffer.from(path, "latin1").toString("utf8");
  });
}

function isFile(path) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function openDatabase(home) {
  const root = process.env.CODEX_SQLITE_HOME || home;
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return null;
  let newest = null;
  for (const name of readdirSync(root)) {
    const match = /^state_(\d+)\.sqlite$/.exec(name);
    if (match && (!newest || BigInt(match[1]) > newest.version)) newest = { name, version: BigInt(match[1]) };
  }
  if (!newest) return null;
  const db = new DatabaseSync(join(root, newest.name), { readOnly: true });
  db.exec("PRAGMA busy_timeout = 1000");
  return db;
}

function lookup(db, threadId) {
  if (!db || !THREAD_ID.test(threadId)) return null;
  const path = db.prepare("SELECT rollout_path FROM threads WHERE id = ?").get(threadId)?.rollout_path;
  return typeof path === "string" && basename(path).endsWith(`-${threadId}.jsonl`) && isFile(path) ? path : null;
}

function json(text) {
  try { return JSON.parse(text); }
  catch { return null; }
}

async function isSubagent(db, threadId, path) {
  let source = db?.prepare("SELECT source FROM threads WHERE id = ?").get(threadId)?.source;
  if (typeof source === "string") {
    try { source = JSON.parse(source); }
    catch { return false; }
  }
  if (source == null && path) {
    try {
      for await (const line of lines(path)) {
        const meta = json(line);
        if (meta?.type === "session_meta") source = meta.payload?.source;
        break;
      }
    } catch {
      return false;
    }
  }
  return source !== null && typeof source === "object" && Object.hasOwn(source, "subagent");
}

async function* lines(path) {
  const input = createReadStream(path, { encoding: "utf8" });
  const reader = createInterface({ input, crlfDelay: Infinity });
  try { yield* reader; }
  finally {
    reader.close();
    input.destroy();
  }
}

async function locate(pid, db) {
  const children = command("pgrep", "-P", pid).toString("ascii").trim().split(/\s+/).filter((value) => /^\d+$/.test(value));
  for (const owner of [pid, ...children]) {
    const paths = lsofPaths(command("lsof", "-nP", "-Fn", "-p", owner));
    const files = [];
    for (const path of paths) {
      const name = basename(path);
      if (name.startsWith("rollout-") && name.endsWith(".jsonl") && path.split(sep).includes("sessions") && isFile(path)
          && !(await isSubagent(db, name.slice(-42, -6), path))) files.push(path);
    }
    const locks = new Set();
    for (const path of paths) {
      const id = basename(path).replace(/\.[^.]+$/, "");
      if (basename(dirname(path)) !== "thread-writer-locks" || !THREAD_ID.test(id)) continue;
      const rollout = paths.find((file) => file.endsWith(`${id}.jsonl`));
      if (!(await isSubagent(db, id, rollout))) locks.add(id);
    }
    if (locks.size === 1) {
      const [id] = locks;
      const pending = files.filter((file) => basename(file).endsWith(`-${id}.jsonl`));
      const path = lookup(db, id) ?? (pending.length === 1 ? pending[0] : null);
      // An exact writer without a rollout must not fall through to another session.
      return { path, pending: !path };
    }
    if (locks.size > 1 || files.length > 0) return { path: locks.size === 0 && files.length === 1 ? files[0] : null };
  }
  return {};
}

async function readUsage(path) {
  let tokens = 0;
  let window = 0;
  let calls = 0;
  let compactions = 0;
  let legacyCompactions = 0;
  const turns = new Set();
  for await (const line of lines(path)) {
    const record = json(line);
    if (record?.type === "compacted") {
      compactions += 1;
      tokens = 0;
    }
    if (record?.type !== "event_msg") continue;
    const { payload } = record;
    switch (payload?.type) {
      case "task_started":
      case "turn_started":
        if (!turns.has(payload.turn_id)) calls += 1;
        if (typeof payload.turn_id === "string") turns.add(payload.turn_id);
        break;
      case "context_compacted":
        legacyCompactions += 1;
        tokens = 0;
        break;
      case "token_count": {
        const n = payload.info?.last_token_usage?.total_tokens;
        const w = payload.info?.model_context_window;
        if (Number.isInteger(n) && n > 0) {
          tokens = n;
          window = Number.isInteger(w) && w > 0 ? w : 0;
        }
        break;
      }
    }
  }
  if (!tokens) return 1;
  console.log(`tokens=${tokens} window=${window} calls=${calls} compactions=${compactions || legacyCompactions}`);
  return 0;
}

function processCwd(pid) {
  if (process.env.HERDR_USAGE_PROC_CWD) return process.env.HERDR_USAGE_PROC_CWD;
  try { return readlinkSync(`/proc/${pid}/cwd`); }
  catch { return lsofPaths(command("lsof", "-w", "-a", "-d", "cwd", "-p", pid, "-Fn"))[0]; }
}

async function main(pid, selected = "", expectedIdentity = "") {
  if (!/^\d+$/.test(pid ?? "")) return 1;
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const db = openDatabase(home);
  try {
    const { path, pending } = await locate(pid, db);
    if (path) return await readUsage(path);
    if (pending) return 1;

    const identity = process.env.HERDR_USAGE_PROC_IDENTITY || command("ps", "-o", "lstart=", "-p", pid).toString("utf8").trim();
    const start = /^started:(\d+)$/.exec(expectedIdentity);
    const matches = start ? Date.parse(identity) === Number(start[1]) : !expectedIdentity || expectedIdentity === identity;
    if (selected && identity && matches) {
      const rollout = lookup(db, selected);
      if (rollout) return await readUsage(rollout);
    }

    const cwd = processCwd(pid);
    if (!identity || !cwd || !db) return 1;
    const choices = [];
    const recent = db.prepare("SELECT id, title FROM threads WHERE cwd = ? AND archived = 0 ORDER BY updated_at DESC LIMIT 12");
    for (const { id, title } of recent.all(cwd)) {
      if (!(await isSubagent(db, id)) && lookup(db, id)) choices.push({ id, title: [...String(title ?? "None")].slice(0, 100).join("") });
    }
    if (!choices.length) return 1;
    console.log(JSON.stringify({ pid: Number(pid), identity, choices }));
    return 2;
  } finally {
    db?.close();
  }
}

try { process.exitCode = await main(...process.argv.slice(2)); }
catch { process.exitCode = 1; }
