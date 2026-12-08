import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LABEL, displayedTabTitle, latestTabTitles, promptTitle, titleFromHook } from "../mods/space-sidebar/prompt-title.mjs";

test("tab titles retain the latest submitted text, including short follow-ups", () => {
  assert.equal(titleFromHook({ hook_event_name: "UserPromptSubmit", prompt: "请继续\n   跑测试" }, "codex"), "请继续 跑测试");
  assert.equal(titleFromHook({ hook_event_name: "SessionStart", prompt: "ignore" }, "codex"), "");
  assert.equal(titleFromHook({ hookEventName: "PreInvocation", lastUserInput: "继续" }, "antigravity"), "继续");
  assert.equal(titleFromHook({ hook_event_name: "UserPromptSubmit", prompt: " \r\n " }, "claude-code"), "");
  assert.equal(promptTitle("👨‍👩‍👦".repeat(55)), "👨‍👩‍👦".repeat(48) + "…");
});

test("automatic titles follow the latest submitting pane in each tab", () => {
  const terminal = (address, app, title, at) => ({ address, labels: { [LABEL]: JSON.stringify({ app, title, at }) } });
  const panes = [
    { tab: "one", terminal: "t1", app: "codex" },
    { tab: "one", terminal: "t2", app: "claude-code" },
    { tab: "two", terminal: "t3", app: "codex" },
    { tab: "three", terminal: "t4", app: null },
  ];
  const terminals = [terminal("t1", "codex", "first", 100), terminal("t2", "claude-code", "latest", 200),
    terminal("t3", "codex", "separate", 300), terminal("t4", "codex", "exited agent", 400)];
  assert.deepEqual([...latestTabTitles(panes, terminals, {
    t1: { title: "first", at: 100 }, t3: { title: "separate", at: 300 },
  })], [["one", "latest"], ["two", "separate"]]);
  assert.deepEqual([...latestTabTitles(panes, terminals)], [["one", "latest"]]);
});

test("the same title choice preserves manual names and short numeric prompts", () => {
  assert.equal(displayedTabTitle({ named: true, name: "Codex" }, "新消息"), "Codex");
  assert.equal(displayedTabTitle({ named: false, name: "1" }, "2"), "2");
  assert.equal(displayedTabTitle({ named: false, name: "1" }, undefined), null);
});

test("the layout mounts both title-aware views from Space Sidebar", () => {
  const layout = JSON.parse(readFileSync(new URL("../layouts/coosso-herdr.json", import.meta.url), "utf8"));
  const block = (node, id) => node.id === id ? node : node.children?.map(child => block(child, id)).find(Boolean);
  for (const id of ["agents", "tabs"]) {
    assert.deepEqual(block(layout, id)?.content, { mod: "space-sidebar", props: { part: id } });
  }
});
