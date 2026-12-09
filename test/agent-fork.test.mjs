import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { FORK_APP_LABEL, PI_SESSION_LABEL, PROMPT_LABEL, forkTarget } from "../mods/session-fork/fork-target.mjs";
import { codexThread } from "../mods/session-fork/local-session.mjs";
import {
  activeForkSession,
  antigravityLauncherArguments,
  antigravitySession,
  forkArguments,
  forkConversation,
  indexAfter,
} from "../mods/session-fork/fork-agent.mjs";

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
  assert.deepEqual(
    forkArguments("claude-code", { id }, ["claude", "--dangerously-skip-permissions", "--permission-mode", "acceptEdits", "--resume", other, "--", "ignored"]),
    ["claude", "--resume", id, "--fork-session", "--dangerously-skip-permissions", "--permission-mode", "acceptEdits"],
  );
  assert.deepEqual(forkArguments("pi", { path: "/a path/session.jsonl" }), ["pi", "--fork", "/a path/session.jsonl"]);
  assert.deepEqual(forkArguments("antigravity", { id }), ["agy", "--conversation", id]);
  assert.deepEqual(
    forkArguments("antigravity", { id }, ["agy", "--mode", "auto", "--sandbox", "--conversation", other]),
    ["agy", "--conversation", id, "--mode", "auto", "--sandbox"],
  );
});

test("Antigravity identifies a conversation only when its open database is unambiguous", () => {
  const folder = "/home/me/.gemini/antigravity-cli/conversations/";
  assert.equal(antigravitySession([folder + id + ".db-wal", folder + id + ".db-shm"]), id);
  assert.equal(antigravitySession([folder + id + ".db", folder + other + ".db"]), null);
  assert.equal(antigravitySession(["/unrelated/" + id + ".db"]), null);
  const presence = "/home/me/.gemini/antigravity-cli/presence/";
  assert.equal(antigravitySession([folder + other + ".db", presence + id + ".lock"]), id);
});

test("skips process path lookup when Pi has a recorded session label or Antigravity is remote", async () => {
  const dir = mkdtempSync(join(tmpdir(), "session-fork-test-"));
  const file = join(dir, "2026-12-08T00-00-00_" + id + ".jsonl");
  writeFileSync(file, "{}\n");
  try {
    let lookups = 0;
    const readPaths = async () => { lookups += 1; return []; };
    const piInfo = {
      status: { app: "pi", state: "idle" },
      foreground: { pid: 42 },
      labels: { [PI_SESSION_LABEL]: JSON.stringify({ pid: 42, path: file }) },
    };
    assert.deepEqual(await activeForkSession(piInfo, readPaths), { path: file });
    const remoteAgy = {
      status: { app: "antigravity", state: "idle" },
      foreground: { pid: 43, argv: ["agy", "--remote-agent"] },
    };
    assert.equal(await activeForkSession(remoteAgy, readPaths), null);
    assert.equal(lookups, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Codex identifies paginated rollouts and lock-only threads stored in state sqlite", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codex-fork-test-"));
  try {
    const sessions = join(dir, "sessions", "2026", "12", "08");
    const locks = join(dir, "thread-writer-locks");
    mkdirSync(sessions, { recursive: true });
    mkdirSync(locks, { recursive: true });
    const paginated = join(sessions, `rollout-2026-12-08T01-00-00-${id}_${other}.jsonl`);
    writeFileSync(paginated, "{}\n");
    assert.deepEqual(codexThread([paginated]), {
      id,
      rollout: paginated,
      history: join(dir, "history.jsonl"),
    });

    const db = new DatabaseSync(join(dir, "state_5.sqlite"));
    db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)");
    db.prepare("INSERT INTO threads (id, rollout_path) VALUES (?, ?)").run(id, paginated);
    db.close();

    const lockPath = join(locks, `${id}.lock`);
    writeFileSync(lockPath, "");
    const found = await activeForkSession(
      { status: { app: "codex", state: "idle" }, foreground: { pid: 99 } },
      async () => [lockPath],
    );
    assert.deepEqual(found, { id, config: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("places a fork immediately after its source, wherever the new tab opened", () => {
  assert.equal(indexAfter([{ id: "source" }, { id: "middle" }, { id: "new" }], "source", "new"), 2);
  assert.equal(indexAfter([{ id: "new" }, { id: "source" }, { id: "middle" }], "source", "new"), 2);
  assert.equal(indexAfter([{ id: "first" }, { id: "source" }, { id: "new" }], "source", "new"), 3);
  assert.equal(indexAfter([{ id: "new" }], "source", "new"), null);
});

function fakeHerdr({
  app = "pi",
  state = "idle",
  sourceStates = [],
  forkStates = [],
  labels = {},
  returnTerminal = false,
} = {}) {
  const calls = [];
  const spaces = [{ id: "space", tabs: [{ id: "source", terminals: [{ terminal: "t7" }] }, { id: "middle" }] }];
  const services = {
    list: async () => {
      calls.push(["list"]);
      return { spaces };
    },
    inspect: async terminal => {
      if (terminal === "t7") {
        const currentState = sourceStates.length ? sourceStates.shift() : state;
        return { cwd: "/work tree", status: { app, state: currentState }, foreground: { pid: 243 }, labels };
      }
      const next = forkStates.length ? forkStates.shift() : "idle";
      return typeof next === "object" && next !== null ? next : { status: { app, state: next } };
    },
    session: async () => (app === "pi" ? { path: "/a path/session.jsonl" } : { id }),
    forkAntigravity: async () => {
      calls.push(["forkAntigravity"]);
      return other;
    },
    action: async (name, args) => {
      calls.push([name, args]);
      if (name !== "tab.new") return;
      spaces[0].tabs.push({ id: "new", terminals: [{ terminal: "t8" }] });
      return returnTerminal ? { tab: "new", terminal: "t8" } : { tab: "new" };
    },
    label: async (terminal, entries) => calls.push(["label", terminal, entries]),
    submit: async terminal => calls.push(["submit", terminal]),
    wait: async () => calls.push(["wait"]),
  };
  return { calls, services };
}

const request = { space: "space", tab: "source", terminal: "t7", app: "pi" };

test("validates the source before launching and keeps it focused beside the fork", async () => {
  const { calls, services } = fakeHerdr();
  await assert.rejects(forkConversation({ ...request, terminal: "t8" }, services), /source tab/i);
  await assert.rejects(forkConversation({ ...request, app: "codex" }, services), /source agent/i);
  await assert.rejects(forkConversation(request, fakeHerdr({ state: "working" }).services), /finish its turn/i);
  assert.deepEqual(calls.filter(([name]) => name !== "list"), []);
  await forkConversation(request, services);
  assert.deepEqual(calls.filter(([name]) => name !== "list"), [
    ["tab.new", { space: "space", focus: false, folder: "/work tree", argv: ["pi", "--fork", "/a path/session.jsonl"] }],
    ["tab.move", { id: "new", index: 2 }],
    ["label", "t8", [[FORK_APP_LABEL, "pi"]]],
  ]);
});

test("places the fork immediately to the right without blocking on startup and preserves tab name and prompt label", async () => {
  const prompt = JSON.stringify({ app: "pi", title: "Latest prompt", preview: "Latest prompt", at: 1 });
  const { calls, services } = fakeHerdr({
    forkStates: [null, "working"],
    labels: { [PROMPT_LABEL]: prompt },
    returnTerminal: true,
  });
  await forkConversation({ ...request, name: "Auth branch" }, services);
  assert.deepEqual(calls, [
    ["list"],
    ["tab.new", {
      space: "space",
      focus: false,
      folder: "/work tree",
      argv: ["pi", "--fork", "/a path/session.jsonl"],
      name: "Auth branch",
    }],
    ["tab.move", { id: "new", index: 2 }],
    ["label", "t8", [[FORK_APP_LABEL, "pi"], [PROMPT_LABEL, prompt]]],
  ]);
});

test("opens Antigravity fork tab immediately via launcher without waiting for ACP first", async () => {
  const prompt = JSON.stringify({ app: "antigravity", title: "Latest prompt", preview: "Latest prompt", at: 1 });
  const { calls, services } = fakeHerdr({
    app: "antigravity",
    forkStates: [null],
    labels: { [PROMPT_LABEL]: prompt },
    returnTerminal: true,
  });
  await forkConversation({ ...request, app: "antigravity" }, services);
  const newCall = calls.find(([name]) => name === "tab.new");
  assert.equal(calls.some(([name]) => name === "forkAntigravity"), false);
  assert.equal(newCall[1].argv[0], "/bin/sh");
  assert.deepEqual(calls.filter(([name]) => name !== "list" && name !== "tab.new"), [
    ["tab.move", { id: "new", index: 2 }],
    ["label", "t8", [[FORK_APP_LABEL, "antigravity"], [PROMPT_LABEL, prompt]]],
  ]);
  const launcher = antigravityLauncherArguments(id, "/work tree", ["agy", "--mode", "auto"], {
    nodePath: "/bin/node",
    scriptPath: "/app/fork-agent.mjs",
  });
  assert.deepEqual(launcher.slice(3), ["session-fork", "/bin/node", "/app/fork-agent.mjs", id, "/work tree", "--mode", "auto"]);
});

test("sends the source draft only after the fork has loaded the conversation", async () => {
  const { calls, services } = fakeHerdr({ forkStates: [null, "working"] });
  await forkConversation({ ...request, send: true }, services);
  const actions = calls.filter(([name]) => name !== "list");
  assert.deepEqual(actions.slice(3), [["wait"], ["wait"], ["submit", "t7"]]);
});

test("skips submitting the draft if the source agent became busy while waiting", async () => {
  const { calls, services } = fakeHerdr({ sourceStates: ["idle", "working"], forkStates: [null, "idle"], returnTerminal: true });
  await forkConversation({ ...request, send: true }, services);
  const actions = calls.filter(([name]) => name !== "list");
  assert.deepEqual(actions.slice(3), [["wait"]]);
});

test("waits for Antigravity launcher tab to load before sending draft", async () => {
  const { calls, services } = fakeHerdr({ app: "antigravity", forkStates: [null, "idle"], returnTerminal: true });
  await forkConversation({ ...request, app: "antigravity", send: true }, services);
  const actions = calls.filter(([name]) => name !== "list");
  assert.deepEqual(actions.slice(3), [["wait"], ["submit", "t7"]]);
});

test("aborts send wait promptly if the forked agent exits before becoming ready", async () => {
  const { calls, services } = fakeHerdr({
    forkStates: [{ state: "finished", status: { app: "pi", state: null } }],
    returnTerminal: true,
  });
  await assert.rejects(forkConversation({ ...request, send: true }, services), /exited before loading/i);
  assert.deepEqual(calls.filter(([name]) => name === "wait" || name === "submit"), []);
});
