process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import { providerIdFor, tabAgent, focusModel, focusModels } from "../limits/lib/focus.js";

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0) / 1000;
const HOUR = 3600;
const claude = { id: "claude", name: "Claude", icon: "icons/claude.svg" };
const codex = { id: "codex", name: "Codex", icon: "icons/codex.svg" };
const agent = (over) => ({ address: "t1", tab: "tb1", app: null, program: { key: "claude", name: "Claude Code" }, focused: false, ...over });

test("an agent's provider comes from its app, else its program", () => {
  assert.equal(providerIdFor(agent({ app: "claude-code" })), "claude");
  assert.equal(providerIdFor(agent({ app: null, program: { key: "codex", name: "Codex" } })), "codex");
  assert.equal(providerIdFor(agent({ app: null, program: { key: "agy", name: "Antigravity" } })), "agy");
  assert.equal(providerIdFor(agent({ app: null, program: { key: "zsh", name: "Shell" } })), null);
  assert.equal(providerIdFor(null), null);
});

test("the bar follows the current tab's focused agent, else its first", () => {
  const list = [agent({ address: "a", tab: "other" }), agent({ address: "b" }), agent({ address: "c" })];
  assert.equal(tabAgent(list, { tab: "tb1", agent: "c", terminal: null }).address, "c");
  assert.equal(tabAgent(list, { tab: "tb1", agent: null, terminal: null }).address, "b");
  assert.equal(tabAgent(list, { tab: "empty" }), null);
  assert.equal(tabAgent(list, null), null);
});

test("one row: the 5-hour window and the plain weekly one", () => {
  const reading = { windows: [
    { id: "session", short: "5h", percent: 36, resetsAt: NOW + 2 * HOUR + 15 * 60, durationSec: 5 * HOUR },
    { id: "weekly_scoped:Opus", short: "Opus", percent: 90, resetsAt: NOW + 50 * HOUR, durationSec: 168 * HOUR },
    { id: "weekly_all", short: "wk", percent: 23, resetsAt: NOW + 3 * 24 * HOUR + 4 * HOUR, durationSec: 168 * HOUR },
  ] };
  const m = focusModel(agent({ app: "claude-code" }), [claude, codex], reading, NOW);
  assert.equal(m.providerId, "claude");
  assert.equal(m.icon, "icons/claude.svg");
  assert.equal(m.rows.length, 1);
  const { tick: fiveTick, ...five } = m.rows[0].five;
  assert.deepEqual(five, { fill: 0.36, level: "ok", left: "2h 15m", percent: 36 });
  assert.ok(Math.abs(fiveTick - 2.25 / 5) < 1e-9);
  assert.equal(m.rows[0].week.left, "3d 4h");
  assert.equal(m.rows[0].week.percent, 23);
  assert.ok(Math.abs(m.rows[0].week.tick - 76 / 168) < 1e-9);
});

test("a missing or passed window draws an empty bar with a dash", () => {
  const reading = { windows: [{ id: "session", short: "5h", percent: 80, resetsAt: NOW - 60, durationSec: 5 * HOUR }] };
  const m = focusModel(agent({ app: null, program: { key: "codex" } }), [claude, codex], reading, NOW);
  assert.equal(m.providerId, "codex");
  const empty = { fill: 0, level: "ok", left: "–", percent: null, tick: null };
  assert.deepEqual(m.rows, [{ five: empty, week: empty }]);
  assert.equal(focusModel(null, [claude], reading, NOW), null);
});

test("Antigravity gets two rows: its own models, then the others", () => {
  const agy = { id: "agy", name: "Antigravity", icon: "icons/antigravity.svg" };
  const reading = { windows: [
    { id: "gemini-5h", short: "5h", percent: 0, resetsAt: NOW + 5 * HOUR, durationSec: 5 * HOUR },
    { id: "gemini-weekly", short: "wk", percent: 71, resetsAt: NOW + 76 * HOUR, durationSec: 168 * HOUR },
    { id: "3p-5h", short: "others 5h", percent: 2, resetsAt: NOW + HOUR, durationSec: 5 * HOUR },
    { id: "3p-weekly", short: "others wk", percent: 7, resetsAt: NOW + 100 * HOUR, durationSec: 168 * HOUR },
  ] };
  const m = focusModel(agent({ app: null, program: { key: "agy", name: "Antigravity" } }), [agy], reading, NOW);
  assert.equal(m.rows.length, 2);
  assert.deepEqual(m.rows.map((r) => [r.five.percent, r.week.percent]), [[0, 71], [2, 7]]);
  assert.equal(m.rows[0].week.level, "warn");
  assert.equal(m.rows[1].five.left, "1h 0m");
});

test("with remaining, the bar shows what's left and the tick the time passed", () => {
  const reading = { windows: [
    { id: "session", short: "5h", percent: 54, resetsAt: NOW + 2 * HOUR, durationSec: 5 * HOUR },
    { id: "weekly_all", short: "wk", percent: 92, resetsAt: NOW + 84 * HOUR, durationSec: 168 * HOUR },
  ] };
  const used = focusModel(agent({ app: "claude-code" }), [claude], reading, NOW).rows[0];
  const left = focusModel(agent({ app: "claude-code" }), [claude], reading, NOW, { remaining: true }).rows[0];
  assert.equal(used.five.percent, 54);
  assert.equal(left.five.percent, 46);
  assert.ok(Math.abs(left.five.fill - 0.46) < 1e-9);
  assert.ok(Math.abs(used.five.tick - 0.4) < 1e-9);
  assert.ok(Math.abs(left.five.tick - 0.6) < 1e-9);
  // The color still follows what's used: 92% used is red, though 8% is left.
  assert.equal(left.week.percent, 8);
  assert.equal(left.week.level, "hot");
});

test("with prefs, the bar hides unchecked windows, Antigravity others by default, and hidden providers", () => {
  const agy = { id: "agy", name: "Antigravity", icon: "icons/antigravity.svg" };
  const agyReading = { windows: [
    { id: "gemini-5h", short: "5h", percent: 10, resetsAt: NOW + 5 * HOUR, durationSec: 5 * HOUR },
    { id: "gemini-weekly", short: "wk", percent: 60, resetsAt: NOW + 76 * HOUR, durationSec: 168 * HOUR },
    { id: "3p-5h", short: "others 5h", percent: 25, resetsAt: NOW + HOUR, durationSec: 5 * HOUR, offBarByDefault: true },
    { id: "3p-weekly", short: "others wk", percent: 40, resetsAt: NOW + 100 * HOUR, durationSec: 168 * HOUR, offBarByDefault: true },
  ] };
  const agyAgent = agent({ app: null, program: { key: "agy", name: "Antigravity" } });

  // Default prefs: others' windows are off by default, so only Gemini's row shows.
  const defPrefs = { hidden: [], hiddenWindows: [], shownWindows: [] };
  const def = focusModel(agyAgent, [agy], agyReading, NOW, { prefs: defPrefs });
  assert.equal(def.rows.length, 1);
  assert.deepEqual([def.rows[0].five.percent, def.rows[0].week.percent], [10, 60]);

  // Ticking only 5-hour · others adds a second row with only the 5-hour line.
  const withOthers5h = focusModel(agyAgent, [agy], agyReading, NOW, { prefs: { ...defPrefs, shownWindows: ["agy:3p-5h"] } });
  assert.equal(withOthers5h.rows.length, 2);
  assert.equal(withOthers5h.rows[1].five.percent, 25);
  assert.equal(withOthers5h.rows[1].week, null);

  // Ticking both others' windows shows both lines in the second row.
  const withBothOthers = focusModel(agyAgent, [agy], agyReading, NOW, { prefs: { ...defPrefs, shownWindows: ["agy:3p-5h", "agy:3p-weekly"] } });
  assert.deepEqual(withBothOthers.rows.map((r) => [r.five.percent, r.week.percent]), [[10, 60], [25, 40]]);

  // Hiding Claude's weekly window drops week without substituting a scoped window.
  const claudeReading = { windows: [
    { id: "session", short: "5h", percent: 36, resetsAt: NOW + 2 * HOUR, durationSec: 5 * HOUR },
    { id: "weekly_scoped:Opus", short: "Opus", percent: 90, resetsAt: NOW + 50 * HOUR, durationSec: 168 * HOUR },
    { id: "weekly_all", short: "wk", percent: 23, resetsAt: NOW + 76 * HOUR, durationSec: 168 * HOUR },
  ] };
  const noWeek = focusModel(agent({ app: "claude-code" }), [claude], claudeReading, NOW, { prefs: { ...defPrefs, hiddenWindows: ["claude:weekly_all"] } });
  assert.equal(noWeek.rows.length, 1);
  assert.equal(noWeek.rows[0].five.percent, 36);
  assert.equal(noWeek.rows[0].week, null);

  // Hiding the provider or all of its windows hides the bar reading.
  assert.equal(focusModel(agyAgent, [agy], agyReading, NOW, { prefs: { ...defPrefs, hidden: ["agy"] } }), null);
  assert.equal(focusModel(agyAgent, [agy], agyReading, NOW, { prefs: { ...defPrefs, hiddenWindows: ["agy:gemini-5h", "agy:gemini-weekly"] } }), null);
});

test("focusModels keeps alwaysShow providers pinned across every tab without duplicating the active agent", () => {
  const states = {
    claude: { installed: true, report: { status: "ok", windows: [{ id: "session", short: "5h", percent: 25, resetsAt: NOW + 2 * HOUR, durationSec: 5 * HOUR }] } },
    codex: { installed: true, report: { status: "ok", windows: [{ id: "codex:primary", short: "5h", percent: 40, resetsAt: NOW + 3 * HOUR, durationSec: 5 * HOUR }] } },
  };
  const prefs = { hidden: [], hiddenWindows: [], shownWindows: [], alwaysShow: ["claude"] };
  // Non-agent tab (e.g. Insights/Settings): pinned provider still stays visible.
  const onOtherTab = focusModels(null, [claude, codex], states, NOW, { prefs });
  assert.deepEqual(onOtherTab.map((m) => m.providerId), ["claude"]);
  // Tab running codex: pinned claude + active codex both show.
  const onCodexTab = focusModels(agent({ app: "codex" }), [claude, codex], states, NOW, { prefs });
  assert.deepEqual(onCodexTab.map((m) => m.providerId), ["claude", "codex"]);
  // Tab running claude: pinned claude appears once, not duplicated.
  const onClaudeTab = focusModels(agent({ app: "claude-code" }), [claude, codex], states, NOW, { prefs });
  assert.deepEqual(onClaudeTab.map((m) => m.providerId), ["claude"]);
});

test("the bar hides failed active accounts and API keys until they recover", () => {
  const api = { id: "deepseek-work", name: "DeepSeek Work", quotaGroup: "api-model", kind: "balance", vendor: "deepseek" };
  const failure = { status: "error", message: "offline", windows: [] };
  const good = { status: "ok", balance: "$12", keySource: "saved", windows: [] };
  const states = {
    claude: { report: failure, lastGood: { status: "ok", windows: [] } },
    [api.id]: { report: { ...failure, keySource: "saved" }, lastGood: good },
  };
  const ps = [claude, api];
  assert.deepEqual(focusModels(agent(), ps, states, NOW), []);
  states[api.id].report = good;
  assert.deepEqual(focusModels(agent(), ps, states, NOW).map((m) => m.providerId), [api.id]);
});
