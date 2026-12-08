import assert from "node:assert/strict";
import test from "node:test";
import { forkTarget } from "../mods/session-fork/fork-target.mjs";
import { antigravitySession, forkArguments, forkConversation, indexAfter } from "../mods/session-fork/fork-agent.mjs";

const id = "38295654-5d19-473d-948b-9839e5f9d994";
const other = "6fb0bc10-8a50-4000-b9d9-342e82f252b0";

test("fork targets the focused agent in the clicked tab", () => {
  const panes = [
    { tab: "elsewhere", terminal: "t1", app: "codex", focused: true },
    { tab: "source", terminal: "t2", app: "claude-code" },
    { tab: "source", terminal: "t3", app: "pi", focused: true },
  ];
  assert.equal(forkTarget("source", panes).terminal, "t3");
  assert.equal(forkTarget("source", panes.slice(0, 2)).terminal, "t2");
  assert.equal(forkTarget("missing", panes), null);
  panes[2].app = "opencode";
  assert.equal(forkTarget("source", panes).app, "opencode");
});

test("uses the native fork command without replaying the prompt or old resume options", () => {
  assert.deepEqual(forkArguments("codex", { id }, ["codex", "--no-daemon", "-s", "read-only", "resume", other], "/work tree"), [
    "codex", "fork", id, "--no-daemon", "-s", "read-only", "--cd", "/work tree",
  ]);
  assert.deepEqual(forkArguments("claude-code", { id }), ["claude", "--resume", id, "--fork-session"]);
  assert.deepEqual(forkArguments("pi", { path: "/a path/session.jsonl" }), ["pi", "--fork", "/a path/session.jsonl"]);
  assert.deepEqual(forkArguments("antigravity", { id }), ["agy", "--conversation", id]);
});

test("Antigravity identifies a conversation only when its open database is unambiguous", () => {
  const folder = "/home/me/.gemini/antigravity-cli/conversations/";
  assert.equal(antigravitySession([folder + id + ".db-wal", folder + id + ".db-shm"]), id);
  assert.equal(antigravitySession([folder + id + ".db", folder + other + ".db"]), null);
  assert.equal(antigravitySession(["/unrelated/" + id + ".db"]), null);
  const presence = "/home/me/.gemini/antigravity-cli/presence/";
  assert.equal(antigravitySession([folder + other + ".db", presence + id + ".lock"]), id);
});

test("places a fork immediately after its source even if the new tab was moved", () => {
  assert.equal(indexAfter([{ id: "source" }, { id: "middle" }, { id: "new" }], "source", "new"), 2);
  assert.equal(indexAfter([{ id: "new" }, { id: "source" }, { id: "middle" }], "source", "new"), 2);
  assert.equal(indexAfter([{ id: "new" }], "source", "new"), null);
});

test("validates the source before launching and selects the new adjacent tab", async () => {
  const request = { space: "space", tab: "source", terminal: "t7", app: "pi" };
  const tab = { id: "source", terminals: [{ terminal: "t7" }] };
  const calls = [];
  const state = { spaces: [{ id: "space", tabs: [tab, { id: "middle" }] }] };
  const services = {
    list: async () => state,
    inspect: async () => ({ cwd: "/work tree", status: { app: "pi" }, foreground: { pid: 243 } }),
    session: async () => ({ path: "/a path/session.jsonl" }),
    action: async (name, args) => {
      calls.push([name, args]);
      if (name !== "tab.new") return;
      state.spaces[0].tabs.push({ id: "new" });
      return { tab: "new" };
    },
  };
  await assert.rejects(forkConversation({ ...request, terminal: "t8" }, services), /source tab/i);
  await assert.rejects(forkConversation({ ...request, app: "codex" }, services), /source agent/i);
  assert.deepEqual(calls, []);
  await forkConversation(request, services);
  assert.deepEqual(calls, [
    ["tab.new", { space: "space", focus: false, folder: "/work tree", argv: ["pi", "--fork", "/a path/session.jsonl"] }],
    ["tab.move", { id: "new", index: 2 }],
    ["tab.select", { id: "new" }],
  ]);
});
