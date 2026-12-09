import { execFile } from "node:child_process";
import { readdirSync, readlinkSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const THREAD_ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const LOCK = new RegExp(`^(${THREAD_ID})(?:\\.lock)?$`);
const ROLLOUT = new RegExp(`^rollout-.*-(${THREAD_ID})(?:_${THREAD_ID})?\\.jsonl$`);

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

function linuxPaths(pid) {
  const dir = `/proc/${pid}/fd`;
  return readdirSync(dir).flatMap((name) => {
    try { return [readlinkSync(join(dir, name))]; }
    catch { return []; }
  });
}

export async function processPaths(pid) {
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
