import { appHome, checking, layout, readTextFile, run, setShared, shared } from "herdr";
import { runGithubUpdater } from "../limits/io/helpers.js";
import { MOD } from "./mod.js";

const AUTO = "usage-monitor.githubUpdate.auto";
const STATUS = "usage-monitor.githubUpdate.status";
const STARTED = "usage-monitor.githubUpdate.started";
const CHECK_EVERY_MS = 15 * 60 * 1000;
const UPDATE_TIMEOUT_MS = 150 * 1000;
const CHECK_TIMEOUT_MS = 45 * 1000;
// The layout block that holds the one-click update button (bottom-left corner).
export const UPDATE_BLOCK = "usage-monitor-update";

export function githubUpdateState() {
  const result = shared(STATUS) ?? null;
  return {
    auto: shared(AUTO) === true,
    busy: Date.now() - (shared(STARTED) ?? 0) < UPDATE_TIMEOUT_MS,
    result,
    available: result?.status === "available",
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

function runUpdater(cx, task, { keepAvailable = false } = {}) {
  const { result } = githubUpdateState();
  const started = Date.now();
  setShared(STARTED, started);
  cx.spawn(async (next) => {
    let reply;
    try {
      reply = await task();
    } catch {
      reply = { status: "failed" };
    }
    if (shared(STARTED) !== started) return;
    // A failed background check must not hide a known update.
    const keep = keepAvailable && result?.status === "available" && reply?.status !== "current";
    setShared(STATUS, keep ? { ...result, checkedAt: Date.now() } : { ...result, ...reply, checkedAt: reply.checkedAt ?? Date.now() });
    setShared(STARTED, 0);
    next.notify();
  });
  cx.notify();
}

// Settings' "Check and update" and the corner button: one click installs
// GitHub's version, nothing else to confirm.
export function checkGithubUpdate(cx, manual = true) {
  const { auto, busy, result } = githubUpdateState();
  if (checking()) return;
  if (busy) return loadGithubUpdateStatus(cx);
  if (manual) return runUpdater(cx, () => runGithubUpdater(UPDATE_TIMEOUT_MS - 10000, { force: true }));
  if (Date.now() - (result?.checkedAt ?? 0) < CHECK_EVERY_MS) return;
  const started = Date.now();
  runUpdater(cx, async () => {
    const last = await diskStatus();
    if (last?.checkedAt && started - last.checkedAt < CHECK_EVERY_MS) return last;
    // With automatic updates on, install; otherwise only look, so the
    // update button can appear.
    return auto
      ? runGithubUpdater(UPDATE_TIMEOUT_MS - 10000)
      : runGithubUpdater(CHECK_TIMEOUT_MS, { action: "check" });
  }, { keepAvailable: !auto });
}

export function setGithubAutoUpdate(on, cx) {
  setShared(AUTO, on === true);
  if (on) checkGithubUpdate(cx, false);
  cx.notify();
}

function hasBlock(node, id) {
  if (!node || typeof node !== "object") return false;
  if (node.id === id) return true;
  return (node.children ?? []).some((child) => hasBlock(child, id));
}

let shownBlock = null;

// Show the corner button only while an update is waiting. Only layouts that
// carry the block are touched.
export function syncUpdateBlock() {
  if (checking()) return;
  const { available, busy } = githubUpdateState();
  const want = available || busy && shownBlock === true;
  if (want === shownBlock) return;
  let tree = null;
  try { tree = layout(); } catch { tree = null; }
  if (!hasBlock(tree?.root ?? tree, UPDATE_BLOCK)) return;
  shownBlock = want;
  try { run(want ? "layout.show" : "layout.hide", { id: UPDATE_BLOCK }); } catch { /* layout changed */ }
}
