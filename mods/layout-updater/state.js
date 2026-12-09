import { appHome, readTextFile, setShared, shared } from "herdr";
import { runUpdater } from "./runtime.js";

const prefix = "layout-updater.";
const interval = 15 * 60 * 1000;
const deadline = 290 * 1000;
const get = key => shared(prefix + key);
const set = (key, value) => setShared(prefix + key, value);
const read = async file => {
  try { return JSON.parse(await readTextFile(appHome() + "/data/usage-monitor/github-update/" + file) || "null"); }
  catch { return null; }
};

export function updateState() {
  const job = get("job");
  return {
    job,
    busy: Boolean(get("queue") || (job && Date.now() - job.at < deadline)),
    auto: (get("auto") ?? shared("usage-monitor.githubUpdate.auto")) === true,
    status: get("status"),
    progress: get("progress"),
    last: get("last"),
  };
}

export function enqueue(request) {
  if (!updateState().busy) set("queue", request);
}

export function setAuto(value) {
  set("auto", value);
}

export async function loadState() {
  const [status, last] = await Promise.all([read("status.json"), read("last-install.json")]);
  if (status && (status.checkedAt ?? 0) >= (get("status")?.checkedAt ?? 0)) set("status", status);
  if (last && (last.checkedAt ?? 0) >= (get("last")?.checkedAt ?? 0)) set("last", last);
}

async function run(request, job) {
  let reply;
  try { reply = await runUpdater(request, deadline - 10000); }
  catch { reply = { status: Date.now() - job.at > deadline - 15000 ? "timeout" : "failed" }; }
  if (get("job")?.at !== job.at) return;
  await loadState();
  if (get("job")?.at !== job.at) return;
  set("status", { ...get("status"), ...reply, checkedAt: reply.checkedAt ?? Date.now() });
  set("job", null);
}

export function tick(cx) {
  const { job, auto, status } = updateState();
  if (job && Date.now() - job.at < deadline) {
    cx.spawn(async () => {
      const [progress, result] = await Promise.all([read("progress.json"), read("status.json")]);
      if (get("job")?.at !== job.at) return;
      if (progress?.at >= job.at && progress.phase !== get("progress")) set("progress", progress.phase);
      // A successful package can reload this view before its originating exec returns.
      if (result?.checkedAt >= job.at && result.status !== "busy") {
        set("status", result);
        set("job", null);
        if (job.action === "update") await loadState();
      }
    });
    return;
  }
  if (job) {
    set("status", { ...status, status: "timeout", phase: get("progress"), checkedAt: Date.now() });
    set("job", null);
    return;
  }
  const request = get("queue") ?? (Date.now() - (status?.checkedAt ?? 0) >= interval
    ? { action: auto ? "update" : "check" } : null);
  if (!request) return;
  const next = { ...request, at: Date.now() };
  set("job", next);
  set("queue", null);
  set("progress", "check");
  cx.spawn(async () => run(request, next));
}
