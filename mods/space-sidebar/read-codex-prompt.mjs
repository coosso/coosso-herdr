import { execFile } from "node:child_process";
import { closeSync, fstatSync, openSync, readdirSync, readlinkSync, readSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { promptReading } from "./prompt-title.mjs";

const run = promisify(execFile);
const THREAD_ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const LOCK = new RegExp(`^(${THREAD_ID})(?:\\.lock)?$`);
const ROLLOUT = new RegExp(`^rollout-.*-(${THREAD_ID})(?:_${THREAD_ID})?\\.jsonl$`);
const READ_LIMIT = 4 * 1024 * 1024;

export function codexThread(paths) {
  const opens = new Map();
  const locks = new Map();
  for (const path of paths) {
    if (basename(dirname(path)) === "thread-writer-locks") {
      const match = LOCK.exec(basename(path));
      if (match) locks.set(match[1], join(dirname(dirname(path)), "history.jsonl"));
      continue;
    }
    const match = ROLLOUT.exec(basename(path));
    const parts = path.split(sep);
    const index = parts.lastIndexOf("sessions");
    if (match && index > 0) {
      const [id] = match.slice(1);
      opens.set(id, { id, rollout: path, history: `${parts.slice(0, index).join(sep)}${sep}history.jsonl` });
    }
  }
  // Subagents can hold other locks. Prefer a rollout that matches a writer.
  const matching = [...opens.values()].filter(({ id }) => !locks.size || locks.has(id));
  if (matching.length === 1) return matching[0];
  if (!opens.size && locks.size === 1) {
    const [[id, history]] = locks;
    return { id, history };
  }
  return null;
}

function tail(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const length = Math.min(size, READ_LIMIT);
    const buffer = Buffer.allocUnsafe(length);
    const read = readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString("utf8", 0, read).split("\n");
    if (size > length) lines.shift();
    return lines.reverse();
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function json(value) {
  try { return JSON.parse(value); }
  catch { return null; }
}

function rolloutPrompt(path) {
  if (!path) return null;
  for (const line of tail(path)) {
    if (!line.includes('"user_message"')) continue;
    const value = json(line);
    if (value?.type !== "event_msg" || value.payload?.type !== "user_message") continue;
    const at = Date.parse(value.timestamp);
    const reading = Number.isFinite(at) ? promptReading(value.payload.message, at) : null;
    if (reading) return reading;
  }
  return null;
}

export function readLatestPrompts(threads) {
  const files = new Map();
  for (const { id, history } of threads) {
    if (!files.has(history)) files.set(history, new Map());
    files.get(history).set(id, null);
  }
  for (const [path, entries] of files) {
    let remaining = entries.size;
    for (const line of tail(path)) {
      if (!remaining) break;
      const value = json(line);
      if (!value || entries.get(value.session_id) !== null) continue;
      if (!Number.isFinite(value.ts)) continue;
      const reading = promptReading(value.text, value.ts * 1000);
      if (!reading) continue;
      entries.set(value.session_id, reading);
      remaining -= 1;
    }
  }
  const result = {};
  for (const { address, id, history, rollout } of threads) {
    const reading = files.get(history).get(id) ?? rolloutPrompt(rollout);
    if (reading) result[address] = reading;
  }
  return result;
}

function linuxPaths(pid) {
  const dir = `/proc/${pid}/fd`;
  return readdirSync(dir).flatMap((name) => {
    try { return [readlinkSync(join(dir, name))]; }
    catch { return []; }
  });
}

async function processPaths(pid) {
  if (process.platform === "linux") return linuxPaths(pid);
  if (process.platform !== "darwin") return [];
  const { stdout } = await run("lsof", ["-nP", "-Fn", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C" }, encoding: "latin1", timeout: 1600,
  });
  return stdout.split("\n").filter((line) => line.startsWith("n/")).map((line) => {
    const path = line.slice(1).replace(/\\(\\|x[\da-f]{2})/gi, (_, escape) => (
      escape === "\\" ? "\\" : String.fromCharCode(Number.parseInt(escape.slice(1), 16))
    ));
    return Buffer.from(path, "latin1").toString("utf8");
  });
}

async function activeThread(address) {
  if (!/^t[0-9a-z]+$/.test(address)) return null;
  try {
    const { stdout } = await run("hc", ["get", address], { encoding: "utf8", timeout: 1250 });
    const info = JSON.parse(stdout);
    const pid = info.foreground?.pid;
    if (info.status?.app !== "codex" || !Number.isInteger(pid) || pid <= 0) return null;
    const display = codexThread(await processPaths(pid));
    return display ? { address, ...display } : null;
  } catch {
    return null;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const threads = await Promise.all(process.argv.slice(2).map(activeThread));
  console.log(JSON.stringify(readLatestPrompts(threads.filter(Boolean))));
}
