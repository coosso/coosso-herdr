import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACTIVE_S, IDLE_S, SLEEP_GAP_FACTOR, activityRootsById, agentFetchDue, confirmedStates, dueAgents, wokeFromSleep } from "../limits/lib/activity.js";
import { newestActivity } from "../helpers/agent-activity.mjs";
import { PROVIDERS, providersFor } from "../limits/providers/index.js";
import { cardModel } from "../limits/lib/view.js";
import { effectivePrefs } from "../limits/lib/prefs.js";

const NOW = 1_000_000;
const MIN = 60;

test("an agent used in the last 5 minutes is read again", () => {
  assert.equal(agentFetchDue({ now: NOW, fetchedAt: NOW - 5 * MIN, own: NOW - 2 * MIN, any: NOW - 2 * MIN }), true);
});

test("never more often than the normal interval", () => {
  assert.equal(agentFetchDue({ now: NOW, fetchedAt: NOW - 2 * MIN, own: NOW - 10, any: NOW - 10 }), false);
});

test("activity since the last reading is caught even when it is older than 5 minutes", () => {
  assert.equal(agentFetchDue({ now: NOW, fetchedAt: NOW - 20 * MIN, own: NOW - 10 * MIN, any: NOW - 10 * MIN }), true);
});

test("an agent idle between 5 minutes and an hour is left alone", () => {
  assert.equal(agentFetchDue({ now: NOW, fetchedAt: NOW - 8 * MIN, own: NOW - 10 * MIN, any: NOW - MIN }), false);
  assert.equal(agentFetchDue({ now: NOW, fetchedAt: NOW - 2 * IDLE_S, own: NOW - 30 * MIN, any: NOW - MIN }), true,
    "unless it was used after its last reading");
});

test("idle for an hour while another agent is in use: hourly", () => {
  const idle = { now: NOW, own: NOW - 2 * IDLE_S, any: NOW - MIN };
  assert.equal(agentFetchDue({ ...idle, fetchedAt: NOW - IDLE_S }), true);
  assert.equal(agentFetchDue({ ...idle, fetchedAt: NOW - 30 * MIN }), false);
  assert.equal(agentFetchDue({ now: NOW, own: null, any: NOW - MIN, fetchedAt: NOW - IDLE_S }), true, "never used here");
});

test("no agent used for an hour: nothing is read", () => {
  assert.equal(agentFetchDue({ now: NOW, fetchedAt: NOW - 3 * IDLE_S, own: NOW - 2 * IDLE_S, any: NOW - IDLE_S }), false);
  assert.equal(agentFetchDue({ now: NOW, fetchedAt: 0, own: null, any: null }), false);
});

test("dueAgents judges each agent against every agent's activity", () => {
  const claude = { id: "claude" }, codex = { id: "codex" }, agy = { id: "agy" };
  const activity = { claude: NOW - MIN, codex: NOW - 2 * IDLE_S, agy: NOW - 20 * MIN };
  const fetchedAt = { claude: NOW - ACTIVE_S, codex: NOW - IDLE_S, agy: NOW - 10 * MIN };
  assert.deepEqual(dueAgents([claude, codex, agy], activity, { now: NOW, fetchedAt }).map((p) => p.id), ["claude", "codex"]);
});

test("a skipped agent's reading is confirmed only when it wasn't used after it", () => {
  const st = (observedAt) => ({ report: { status: "ok", observedAt, windows: [] }, lastGood: null, installed: true });
  const states = { claude: st(NOW - 30 * MIN), codex: st(NOW - 30 * MIN), agy: { report: { status: "error" } } };
  const activity = { claude: NOW - 40 * MIN, codex: NOW - 20 * MIN, agy: null };
  const out = confirmedStates([{ id: "claude" }, { id: "codex" }, { id: "agy" }], activity, states, NOW);
  assert.deepEqual(Object.keys(out), ["claude"]);
  assert.equal(out.claude.confirmedAt, NOW);
  assert.equal(out.claude.report, states.claude.report);
});

test("an idle account confirmed recently isn't stale; a fresh API key shows no age", () => {
  const claude = PROVIDERS.find((p) => p.id === "claude");
  const deepseek = PROVIDERS.find((p) => p.id === "deepseek");
  const window = { id: "session", short: "5h", long: "5-hour", percent: 10, resetsAt: NOW + IDLE_S, durationSec: 5 * IDLE_S };
  const old = { report: { status: "ok", observedAt: NOW - 40 * MIN, windows: [window] }, lastGood: null, installed: true };
  const prefs = effectivePrefs({});
  const card = (st) => cardModel({ claude: st }, NOW, [claude], prefs).groups[0];
  assert.equal(card(old).dim, true);
  assert.equal(card({ ...old, confirmedAt: NOW - MIN }).dim, false);
  assert.equal(card({ ...old, confirmedAt: NOW - MIN }).status, "updated 40 min ago");
  const key = (observedAt) => ({ report: deepseek.parse(JSON.stringify({ keySource: "saved", balances: ["1 CNY"] }), observedAt) });
  const keyCard = (st) => cardModel({ deepseek: st }, NOW, [deepseek], prefs).groups[0];
  assert.equal(keyCard(key(NOW - 3 * MIN)).status, "");
  assert.equal(keyCard(key(NOW - 40 * MIN)).status, "updated 40 min ago", "a stale key still says so");
});

test("agent accounts carry their log folders; API keys don't", () => {
  const roots = activityRootsById(PROVIDERS);
  assert.deepEqual(roots.claude, ["~/.claude/projects"]);
  assert.deepEqual(roots.codex, ["~/.codex/sessions"]);
  assert.ok(roots.agy.length > 0);
  assert.equal(Object.keys(roots).length, 3);
  const accounts = providersFor({ claudeAccounts: [{ name: "Work", configDir: "~/.claude-work/" }] });
  assert.deepEqual(activityRootsById(accounts)[accounts[0].id], ["~/.claude-work/projects"]);
});

test("the helper reports the newest write under each agent's folders", () => {
  const home = mkdtempSync(join(tmpdir(), "herdr-activity-"));
  try {
    const deep = join(home, ".claude/projects/-repo");
    mkdirSync(deep, { recursive: true });
    const older = join(deep, "a.jsonl"), newer = join(deep, "b.jsonl");
    writeFileSync(older, "{}\n");
    writeFileSync(newer, "{}\n");
    utimesSync(older, NOW - 100, NOW - 100);
    utimesSync(newer, NOW - 5, NOW - 5);
    assert.deepEqual(newestActivity({ claude: ["~/.claude/projects"], codex: ["~/.codex/sessions"] }, home), {
      claude: NOW - 5, codex: null,
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("wokeFromSleep flags long timer gaps while ignoring normal ticks", () => {
  const tick = 60_000;
  assert.equal(wokeFromSleep(null, 1_000_000, tick), false);
  assert.equal(wokeFromSleep(1_000_000, 1_060_000, tick), false);
  assert.equal(wokeFromSleep(1_000_000, 1_000_000 + tick * SLEEP_GAP_FACTOR - 1, tick), false);
  assert.equal(wokeFromSleep(1_000_000, 1_000_000 + tick * SLEEP_GAP_FACTOR, tick), true);
  assert.equal(wokeFromSleep(1_000_000, 1_900_000, tick), true);
});

test("dueAgents returns nothing when activity is unavailable", () => {
  const providers = [{ id: "claude" }, { id: "codex" }];
  assert.deepEqual(dueAgents(providers, null, { now: NOW, fetchedAt: {} }), []);
});

const CLAUDE_HELPER = join(dirname(fileURLToPath(import.meta.url)), "../helpers/claude-usage.sh");

test("claude-usage.sh lets claude finish post-response cleanup instead of killing immediately", () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-claude-helper-"));
  try {
    const marker = join(dir, "flushed");
    const fake = join(dir, "fake-claude");
    writeFileSync(fake, [
      "#!/bin/sh",
      "printf '%s\\n' '{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"response\":{}}}'",
      "sleep 0.3",
      `printf 'ok' > "${marker}"`,
    ].join("\n") + "\n");
    chmodSync(fake, 0o755);
    const res = spawnSync("sh", [CLAUDE_HELPER], {
      encoding: "utf8",
      env: {
        ...process.env,
        HERDR_USAGE_CLAUDE_BIN: fake,
        HERDR_USAGE_CLAUDE_POLL_S: "0.05",
        HERDR_USAGE_CLAUDE_MAX_TICKS: "40",
        HERDR_USAGE_CLAUDE_GRACE_TICKS: "20",
      },
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /"control_response"/);
    assert.equal(existsSync(marker), true, "claude should finish saving before exit");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("claude-usage.sh terminates a hanging claude process after the grace window", () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-claude-hang-"));
  try {
    const fake = join(dir, "fake-claude");
    writeFileSync(fake, [
      "#!/bin/sh",
      "printf '%s\\n' '{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"response\":{}}}'",
      "exec sleep 30",
    ].join("\n") + "\n");
    chmodSync(fake, 0o755);
    const res = spawnSync("sh", [CLAUDE_HELPER], {
      encoding: "utf8",
      env: {
        ...process.env,
        HERDR_USAGE_CLAUDE_BIN: fake,
        HERDR_USAGE_CLAUDE_POLL_S: "0.05",
        HERDR_USAGE_CLAUDE_MAX_TICKS: "40",
        HERDR_USAGE_CLAUDE_GRACE_TICKS: "3",
      },
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /"control_response"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("claude-usage.sh fails cleanly after max ticks when claude never responds", () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-claude-silent-"));
  try {
    const fake = join(dir, "fake-claude");
    writeFileSync(fake, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(fake, 0o755);
    const res = spawnSync("sh", [CLAUDE_HELPER], {
      encoding: "utf8",
      env: {
        ...process.env,
        HERDR_USAGE_CLAUDE_BIN: fake,
        HERDR_USAGE_CLAUDE_POLL_S: "0.05",
        HERDR_USAGE_CLAUDE_MAX_TICKS: "3",
        HERDR_USAGE_CLAUDE_GRACE_TICKS: "2",
      },
    });
    assert.equal(res.status, 1);
    assert.equal(res.stdout, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
