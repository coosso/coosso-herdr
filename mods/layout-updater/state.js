import { appHome, notify, readTextFile, setShared, settings, shared } from "herdr";
import { indicator, updateOutcome } from "./model.mjs";
import { runUpdater } from "./runtime.js";

const PREFIX = "layout-updater.";
const INTERVAL = 15 * 60 * 1000;
const DEADLINE = 290 * 1000;
const get = key => shared(PREFIX + key);
const set = (key, value) => setShared(PREFIX + key, value);

async function diskStatus() {
  try { return JSON.parse(await readTextFile(appHome() + "/data/usage-monitor/github-update/status.json") || "null"); }
  catch { return null; }
}

function publish(status, job) {
  const button = indicator(status, job?.action, job?.manual);
  if (JSON.stringify(button) !== JSON.stringify(get("indicator"))) set("indicator", button);
}

export async function start() {
  const status = await diskStatus();
  if (status?.checkedAt > (get("status")?.checkedAt ?? 0)) set("status", status);
  publish(get("status"), get("job"));
}

function finish(job, reply) {
  const active = get("job");
  if (active?.at !== job.at) return;
  const result = { ...reply, checkedAt: reply.checkedAt || Date.now() };
  const { status, notice } = updateOutcome(get("status"), result, active.action, active.manual);
  set("status", status);
  publish(status);
  set("job", null);
  if (!notice) return;
  const locale = settings().language ?? shared("usage-monitor.prefs")?.language ?? shared("usage-limits.prefs")?.language;
  const zh = String(locale).startsWith("zh");
  const labels = {
    success: zh ? "布局与 Mod 已更新" : "Layout and mods updated",
    error: zh ? "更新失败，点击图标重试" : "Update failed. Click the icon to retry.",
    current: zh ? "已是最新版本" : "You're up to date",
    "check-error": zh ? "检查更新失败，请重试" : "Couldn't check for updates. Try again.",
  };
  const level = notice === "current" ? "info" : notice === "success" ? "success" : "error";
  notify({ title: labels[notice], level });
}

export function tick(cx) {
  const job = get("job");
  const requested = get("request");
  if (job) {
    if (job.action === "check" && requested === "check") {
      const manual = { ...job, manual: true };
      set("job", manual);
      publish(get("status"), manual);
      set("request", null);
    }
    if (Date.now() - job.at >= DEADLINE) return finish(job, { status: "timeout" });
    // The package may reload the worker while the update process is still finishing.
    cx.spawn(async () => {
      const result = await diskStatus();
      if (result?.checkedAt >= job.at && result.status !== "busy") finish(job, result);
    });
    return;
  }
  const status = get("status");
  const expected = indicator(status)?.revision;
  const action = expected && requested === expected ? "update" : "check";
  const manual = requested === "check";
  if (action === "check" && !manual && Date.now() - (status?.checkedAt ?? 0) < INTERVAL) {
    if (requested) set("request", null);
    return;
  }
  const next = { action, manual, at: Date.now() };
  set("job", next);
  publish(status, next);
  if (requested) set("request", null);
  const request = action === "update" ? { action, expected, force: true } : { action };
  cx.spawn(async () => {
    try { finish(next, await runUpdater(request, DEADLINE - 10000)); }
    catch { finish(next, { status: "failed" }); }
  });
}
