import { test } from "node:test";
import assert from "node:assert/strict";
import { byOrder, effectivePrefs, inPanel, setOrder, setSectionOrder, isAlwaysShown, isFolded, isOnBar, isShown, isWindowShown, setBarAlign, spendOnBar, toggleAlwaysShow, toggleFolded, toggleOnBar, togglePanel, toggleProvider, toggleShowRemaining, toggleSpendOnBar, toggleWindow } from "../limits/lib/prefs.js";

test("layout presets apply until saved prefs exist", () => {
  const props = { hidden: ["codex"], hiddenWindows: ["claude:session"] };
  assert.deepEqual(effectivePrefs(null, props), { hidden: ["codex"], hiddenWindows: ["claude:session"], shownWindows: [], alwaysShow: [], showRemaining: false, barAlign: "left", sessionOnBar: [], panelHidden: [], folded: [], order: [], sectionOrder: ["agents", "api"], spendOnBar: {}, statsPeriod: "day", statsMetric: "tokens", dayStartHour: 0, language: "en" });
  assert.deepEqual(effectivePrefs({ hidden: [], hiddenWindows: [] }, props), { hidden: [], hiddenWindows: [], shownWindows: [], alwaysShow: [], showRemaining: false, barAlign: "left", sessionOnBar: [], panelHidden: [], folded: [], order: [], sectionOrder: ["agents", "api"], spendOnBar: {}, statsPeriod: "day", statsMetric: "tokens", dayStartHour: 0, language: "en" });
  assert.deepEqual(effectivePrefs(null, {}), { hidden: [], hiddenWindows: [], shownWindows: [], alwaysShow: [], showRemaining: false, barAlign: "left", sessionOnBar: [], panelHidden: [], folded: [], order: [], sectionOrder: ["agents", "api"], spendOnBar: {}, statsPeriod: "day", statsMetric: "tokens", dayStartHour: 0, language: "en" });
  assert.deepEqual(effectivePrefs(undefined, undefined), { hidden: [], hiddenWindows: [], shownWindows: [], alwaysShow: [], showRemaining: false, barAlign: "left", sessionOnBar: [], panelHidden: [], folded: [], order: [], sectionOrder: ["agents", "api"], spendOnBar: {}, statsPeriod: "day", statsMetric: "tokens", dayStartHour: 0, language: "en" });
});

test("anything not listed is shown, including new windows", () => {
  const p = { hidden: ["codex"], hiddenWindows: ["claude:session"] };
  assert.equal(isShown(p, "claude"), true);
  assert.equal(isShown(p, "codex"), false);
  assert.equal(isShown(p, "claude", "session"), false);
  assert.equal(isShown(p, "claude", "weekly_scoped:Opus"), true);
  assert.equal(isShown(p, "codex", "codex:primary"), false, "window of a hidden provider");
});

test("toggles round-trip and don't mutate", () => {
  const p0 = { hidden: [], hiddenWindows: [] };
  const p1 = toggleProvider(p0, "codex");
  assert.deepEqual(p1.hidden, ["codex"]);
  assert.deepEqual(p0.hidden, []);
  assert.deepEqual(toggleProvider(p1, "codex").hidden, []);
  const p2 = toggleWindow(p0, "claude", "weekly_scoped:Fable");
  assert.deepEqual(p2.hiddenWindows, ["claude:weekly_scoped:Fable"]);
  assert.deepEqual(toggleWindow(p2, "claude", "weekly_scoped:Fable").hiddenWindows, []);
});

test("session numbers stay off the bar until ticked, and a layout can preset them", () => {
  assert.equal(isOnBar(effectivePrefs(null, {}), "context"), false);
  assert.equal(isOnBar(effectivePrefs(null, { sessionOnBar: ["calls"] }), "calls"), true);
});

test("toggleOnBar round-trips and doesn't mutate", () => {
  const p0 = effectivePrefs(null, {});
  const p1 = toggleOnBar(p0, "calls");
  assert.equal(isOnBar(p1, "calls"), true);
  assert.equal(isOnBar(p0, "calls"), false);
  assert.equal(isOnBar(toggleOnBar(p1, "calls"), "calls"), false);
});

test("every toggle keeps the other choices", () => {
  const p = { hidden: ["codex"], hiddenWindows: ["a:b"], showRemaining: true, sessionOnBar: ["calls"] };
  for (const q of [toggleProvider(p, "x"), toggleWindow(p, "x", "y"), toggleShowRemaining(p)]) assert.deepEqual(q.sessionOnBar, ["calls"]);
  assert.equal(toggleOnBar(p, "context").showRemaining, true);
});

test("old saved prefs with the removed reset-time and bars choices still read", () => {
  const p = effectivePrefs({ hidden: ["codex"], showResetTime: true, showBars: false }, null);
  assert.deepEqual(p.hidden, ["codex"]);
  assert.equal("showResetTime" in p || "showBars" in p, false);
});

test("old prefs: nothing folded, everything in the panel, no spend choice", () => {
  const p = effectivePrefs({ hidden: ["codex"], hiddenWindows: ["claude:session"] }, undefined);
  assert.deepEqual([p.panelHidden, p.folded, p.spendOnBar], [[], [], {}]);
  assert.equal(inPanel(p, "codex"), true, "hidden still means the bar only");
  assert.equal(inPanel(p, "session"), true);
  assert.equal(isFolded(p, "claude"), false);
  assert.equal(isShown(p, "codex"), false);
});
test("panel, fold and spend choices flip and keep the rest", () => {
  let p = effectivePrefs({ hidden: ["codex"], showRemaining: true }, undefined);
  p = togglePanel(p, "claude"); p = togglePanel(p, "session"); p = toggleFolded(p, "codex");
  assert.equal(inPanel(p, "claude"), false);
  assert.equal(inPanel(p, "session"), false);
  assert.equal(isFolded(p, "codex"), true);
  assert.deepEqual([p.hidden, p.showRemaining], [["codex"], true]);
  assert.equal(inPanel(togglePanel(p, "claude"), "claude"), true);
});
test("spend on the bar: default until chosen, then the choice wins", () => {
  const p = effectivePrefs(null, undefined);
  assert.equal(spendOnBar(p, "opencode", false), false);
  assert.equal(spendOnBar(p, "opencode", true), true);
  const on = toggleSpendOnBar(p, "opencode", false);
  assert.equal(spendOnBar(on, "opencode", false), true);
  assert.equal(spendOnBar(toggleSpendOnBar(on, "opencode", true), "opencode", true), false);
});
test("every existing toggle keeps the new keys", () => {
  const p = toggleFolded(togglePanel(effectivePrefs(null, undefined), "pi"), "claude");
  for (const q of [toggleProvider(p, "codex"), toggleWindow(p, "claude", "session"), toggleShowRemaining(p), toggleOnBar(p, "calls")]) {
    assert.deepEqual([q.panelHidden, q.folded], [["pi"], ["claude"]]);
  }
});

const OFF_BAR = true;

test("a window off the bar by default: shown only once ticked, untouched by the opt-out list", () => {
  const p = effectivePrefs(null, undefined);
  assert.equal(isShown(p, "agy", "3p-5h", OFF_BAR), false);
  assert.equal(isShown(p, "agy", "gemini-5h"), true);
  const on = toggleWindow(p, "agy", "3p-5h", OFF_BAR);
  assert.deepEqual([on.shownWindows, on.hiddenWindows], [["agy:3p-5h"], []]);
  assert.equal(isShown(on, "agy", "3p-5h", OFF_BAR), true);
  assert.equal(isShown(toggleProvider(on, "agy"), "agy", "3p-5h", OFF_BAR), false, "a hidden provider hides it too");
  const off = toggleWindow(on, "agy", "3p-5h", OFF_BAR);
  assert.deepEqual([off.shownWindows, isShown(off, "agy", "3p-5h", OFF_BAR)], [[], false]);
  assert.deepEqual(p.shownWindows, [], "no mutation");
  assert.equal(isShown({ hidden: [], hiddenWindows: ["agy:3p-5h"] }, "agy", "3p-5h", OFF_BAR), false, "hiddenWindows doesn't switch it on");
});

test("old saved prefs and presets read as before: no window ticked on, and the opt-out list still works", () => {
  const old = { hidden: [], hiddenWindows: ["claude:session"] };
  const p = effectivePrefs(old, undefined);
  assert.deepEqual(p.shownWindows, []);
  assert.deepEqual([isShown(p, "claude", "session"), isShown(p, "claude", "weekly_all"), isShown(p, "agy", "3p-weekly", OFF_BAR)], [false, true, false]);
  assert.deepEqual(effectivePrefs(null, { shownWindows: ["agy:3p-5h"] }).shownWindows, ["agy:3p-5h"], "a layout can preset it");
  assert.deepEqual(toggleWindow(p, "claude", "session").hiddenWindows, [], "a window on the bar by default toggles in the opt-out list");
});

test("every toggle keeps the windows ticked on", () => {
  const p = toggleWindow(effectivePrefs(null, undefined), "agy", "3p-5h", OFF_BAR);
  for (const q of [toggleProvider(p, "codex"), toggleWindow(p, "claude", "session"), toggleShowRemaining(p), toggleOnBar(p, "calls"), togglePanel(p, "pi"), toggleFolded(p, "claude"), toggleSpendOnBar(p, "pi", false)]) {
    assert.deepEqual(q.shownWindows, ["agy:3p-5h"]);
  }
});

test("showRemaining is off unless saved, and toggleShowRemaining flips only that choice", () => {
  const p = effectivePrefs({ hidden: ["codex"] }, null);
  assert.equal(p.showRemaining, false);
  const on = toggleShowRemaining(p);
  assert.deepEqual(on, { ...p, showRemaining: true });
  assert.equal(toggleShowRemaining(on).showRemaining, false);
  assert.equal(effectivePrefs({ showRemaining: true }, null).showRemaining, true);
});

test("isWindowShown follows window choices independently of the provider bar toggle", () => {
  const p = { hidden: ["claude", "agy"], hiddenWindows: ["claude:session"], shownWindows: ["agy:3p-5h"] };
  assert.equal(isWindowShown(p, "claude", "session"), false);
  assert.equal(isWindowShown(p, "claude", "weekly_all"), true);
  assert.equal(isWindowShown(p, "agy", "3p-5h", true), true);
  assert.equal(isWindowShown(p, "agy", "3p-weekly", true), false);
});

test("barAlign defaults to left, switches between left/center/right, and ignores unknown values", () => {
  const p = effectivePrefs({ hidden: ["codex"] }, null);
  assert.equal(p.barAlign, "left");
  const centered = setBarAlign(p, "center");
  assert.deepEqual(centered, { ...p, barAlign: "center" });
  assert.equal(setBarAlign(centered, "right").barAlign, "right");
  assert.equal(setBarAlign(centered, "bogus").barAlign, "center");
  assert.equal(effectivePrefs({ barAlign: "right" }, null).barAlign, "right");
  assert.equal(effectivePrefs({ barAlign: "invalid" }, null).barAlign, "left");
});

test("subscriptions keep the order set in Settings; new ones land at the end", () => {
  const items = ["claude", "codex", "pi", "agy"].map((id) => ({ id }));
  assert.deepEqual(byOrder(items, ["pi", "claude"]).map((x) => x.id), ["pi", "claude", "codex", "agy"]);
  assert.deepEqual(byOrder(items, null).map((x) => x.id), ["claude", "codex", "pi", "agy"]);
  const p = setOrder(effectivePrefs({ order: ["deepseek", "claude", "codex"] }), ["codex", "claude"]);
  assert.deepEqual(p.order, ["codex", "claude", "deepseek"]);
});

test("the two subscription blocks can swap and stay a full, valid pair", () => {
  assert.deepEqual(effectivePrefs({ sectionOrder: ["api"] }).sectionOrder, ["api", "agents"]);
  assert.deepEqual(effectivePrefs({ sectionOrder: ["x", "api", "api"] }).sectionOrder, ["api", "agents"]);
  assert.deepEqual(setSectionOrder(effectivePrefs(), ["api", "agents"]).sectionOrder, ["api", "agents"]);
});
