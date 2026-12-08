import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LABEL, displayedTabTitle, latestTabPrompts, promptFromHook, promptReading } from "../mods/space-sidebar/prompt-title.mjs";

test("tab titles retain the latest submitted text, including short follow-ups", () => {
  const submitted = (input, app) => promptReading(promptFromHook(input, app), 100);
  assert.deepEqual(submitted({ hook_event_name: "UserPromptSubmit", prompt: "请继续\n   跑测试" }, "codex"), {
    title: "请继续 跑测试", preview: "请继续 跑测试", at: 100,
  });
  assert.equal(submitted({ hook_event_name: "SessionStart", prompt: "ignore" }, "codex"), null);
  assert.equal(submitted({ hookEventName: "PreInvocation", lastUserInput: "继续" }, "antigravity").title, "继续");
  assert.equal(submitted({ hook_event_name: "UserPromptSubmit", prompt: " \r\n " }, "claude-code"), null);
  const long = "👨‍👩‍👦".repeat(55);
  assert.deepEqual(promptReading(long, 200), { title: "👨‍👩‍👦".repeat(48) + "…", preview: long, at: 200 });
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
  const latest = { title: "newest", preview: "newest complete message", at: 300 };
  const shown = latestTabPrompts(panes, terminals, { t1: latest, t3: { title: "separate", at: 300 } });
  assert.equal(shown.get("one"), latest);
  assert.equal(shown.get("two")?.title, "separate");
  assert.equal(latestTabPrompts(panes, terminals).get("one")?.title, "latest");
});

test("the same title choice preserves manual names and short numeric prompts", () => {
  assert.equal(displayedTabTitle({ named: true, name: "Codex" }, "新消息"), "Codex");
  assert.equal(displayedTabTitle({ named: false, name: "1" }, "2"), "2");
  assert.equal(displayedTabTitle({ named: false, name: "1" }, undefined), null);
});

test("the message preview stays inside the bottom padding without adding a row", () => {
  const layout = JSON.parse(readFileSync(new URL("../layouts/coosso-herdr.json", import.meta.url), "utf8"));
  const block = (node, id) => node.id === id ? node : node.children?.map(child => block(child, id)).find(Boolean);
  for (const id of ["agents", "tabs"]) {
    assert.deepEqual(block(layout, id)?.content, { mod: "space-sidebar", props: { part: id } });
  }
  const body = block(layout, "tab-body");
  assert.equal(body?.type, "stack");
  assert.deepEqual(body?.children?.map(child => child.id), ["main"]);
  assert.deepEqual(body?.header, {
    position: "bottom", height: 0,
    content: { mod: "space-sidebar", props: { part: "prompt-footer" } },
  });
  const header = block(layout, "main")?.content?.pane?.header;
  assert.equal(header?.position ?? "top", "top");
  assert.deepEqual(header?.content, { mod: "sheet-pane" });
});
