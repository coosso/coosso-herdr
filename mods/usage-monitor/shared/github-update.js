import { appHome, checking, readTextFile, setShared, shared } from "herdr";
import { runGithubUpdater } from "../limits/io/helpers.js";
import { MOD } from "./mod.js";

const AUTO = "usage-monitor.githubUpdate.auto";
const STATUS = "usage-monitor.githubUpdate.status";
const STARTED = "usage-monitor.githubUpdate.started";
const CHECK_EVERY_MS = 15 * 60 * 1000;
const UPDATE_TIMEOUT_MS = 150 * 1000;

export function githubUpdateState() {
  return {
    auto: shared(AUTO) === true,
    busy: Date.now() - (shared(STARTED) ?? 0) < UPDATE_TIMEOUT_MS,
    result: shared(STATUS) ?? null,
  };
}

async function diskStatus() {
  try {
    const path = `${appHome()}/data/${MOD}/github-update/status.json`;
    return JSON.parse((await readTextFile(path)) ?? "null");
  } catch {
    return null;
  }
}

export function loadGithubUpdateStatus(cx) {
  if (checking()) return;
  cx.spawn(async (next) => {
    const result = await diskStatus();
    const started = shared(STARTED) ?? 0;
    if (result && (!started || (result.checkedAt ?? 0) >= started)) {
      setShared(STATUS, result);
      setShared(STARTED, 0);
      next.notify();
    }
  });
}

export function checkGithubUpdate(cx, manual = true) {
  const { auto, busy, result } = githubUpdateState();
  if (checking()) return;
  if (busy) return loadGithubUpdateStatus(cx);
  if (!manual && (!auto || Date.now() - (result?.checkedAt ?? 0) < CHECK_EVERY_MS)) return;
  const started = Date.now();
  setShared(STARTED, started);
  cx.spawn(async (next) => {
    let reply;
    try {
      const last = manual ? null : await diskStatus();
      reply = last?.checkedAt && started - last.checkedAt < CHECK_EVERY_MS
        ? last
        : await runGithubUpdater(UPDATE_TIMEOUT_MS - 10000);
    } catch {
      reply = { status: "failed" };
    }
    if (shared(STARTED) !== started) return;
    setShared(STATUS, { ...result, ...reply, checkedAt: reply.checkedAt ?? Date.now() });
    setShared(STARTED, 0);
    next.notify();
  });
  cx.notify();
}

export function setGithubAutoUpdate(on, cx) {
  setShared(AUTO, on === true);
  if (on) checkGithubUpdate(cx, false);
  cx.notify();
}
