import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FORK_APP_LABEL, LABEL, displayedTabTitle, latestTabPrompts, pendingForkApp, promptFromHook, promptReading } from "../mods/space-sidebar/prompt-title.mjs";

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

test("newly forked tabs display their copied prompt title before the agent reports app", () => {
  const panes = [
    { tab: "forking", terminal: "t5", app: null },
    { tab: "exited", terminal: "t6", app: null },
    { tab: "returned", terminal: "t7", app: null },
  ];
  const terminals = [
    { address: "t5", state: "live", turn: 0, labels: { [FORK_APP_LABEL]: "antigravity", [LABEL]: JSON.stringify({ app: "antigravity", title: "Forked title", at: 500 }) } },
    { address: "t6", state: "finished", turn: 0, labels: { [FORK_APP_LABEL]: "antigravity", [LABEL]: JSON.stringify({ app: "antigravity", title: "Gone", at: 500 }) } },
    { address: "t7", state: "live", turn: 1, labels: { [FORK_APP_LABEL]: "antigravity", [LABEL]: JSON.stringify({ app: "antigravity", title: "Back to shell", at: 500 }) } },
  ];
  assert.equal(pendingForkApp(panes[0], terminals[0]), "antigravity");
  assert.equal(pendingForkApp(panes[1], terminals[1]), null);
  assert.equal(pendingForkApp(panes[2], terminals[2]), null);
  const shown = latestTabPrompts(panes, terminals);
  assert.equal(shown.get("forking")?.title, "Forked title");
  assert.equal(shown.has("exited"), false);
  assert.equal(shown.has("returned"), false);
});

test("the message preview returns to the top pane header", () => {
  const layout = JSON.parse(readFileSync(new URL("../layouts/coosso-herdr.json", import.meta.url), "utf8"));
  const block = (node, id) => node.id === id ? node : node.children?.map(child => block(child, id)).find(Boolean);
  for (const id of ["agents", "tabs"]) {
    assert.deepEqual(block(layout, id)?.content, { mod: "space-sidebar", props: { part: id } });
  }
  assert.deepEqual(block(layout, "sheet")?.children?.map(child => child.id), ["main", "panel"]);
  const header = block(layout, "main")?.content?.pane?.header;
  assert.equal(header?.position ?? "top", "top");
  assert.deepEqual(header?.content, { mod: "space-sidebar", props: { part: "pane" } });
});
