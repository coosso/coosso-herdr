import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("../helpers/codex-session.mjs", import.meta.url));
const threadId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const subagentId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const event = (type, extra = {}) => ({ type: "event_msg", payload: { type, ...extra } });

test("Codex helper reads the bound rollout and offers only valid session choices", (t) => {
  const home = mkdtempSync(join(tmpdir(), "herdr-codex-session-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = join(home, "project");
  const sessions = join(home, "sessions");
  mkdirSync(sessions);
  const now = new Date(2026, 11, 7, 10, 11, 12);
  const identity = "Mon Dec  7 10:11:12 2026";
  const rollout = (id) => join(sessions, `rollout-${id}.jsonl`);
  writeFileSync(rollout(threadId), [
    event("task_started", { turn_id: "1" }),
    event("turn_started", { turn_id: "1" }),
    event("context_compacted"),
    { type: "compacted" },
    event("token_count", { info: { last_token_usage: { total_tokens: 230 }, model_context_window: 1000 } }),
  ].map((line) => JSON.stringify(line)).join("\n") + "\n{broken");
  writeFileSync(rollout(subagentId), "");
  const db = new DatabaseSync(join(home, "state_9.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT, title TEXT, cwd TEXT, archived INTEGER, updated_at INTEGER, source TEXT, rollout_path TEXT)");
  const insert = db.prepare("INSERT INTO threads VALUES (?, ?, ?, 0, ?, ?, ?)");
  insert.run(threadId, "Current project", project, 10, "cli", rollout(threadId));
  insert.run(subagentId, "Worker", project, 20, '{"subagent":{}}', rollout(subagentId));
  db.close();

  const env = { ...process.env, CODEX_HOME: home, CODEX_SQLITE_HOME: home, HERDR_USAGE_PROC_IDENTITY: identity, HERDR_USAGE_PROC_CWD: project };
  const run = (selected, binding) => spawnSync(process.execPath, ["--no-warnings", helper, "2147483647", selected, binding], {
    encoding: "utf8", env, timeout: 8000,
  });
  const numbers = run(threadId, `started:${now.getTime()}`);
  assert.equal(numbers.status, 0, numbers.stderr);
  assert.equal(numbers.stdout.trim(), "tokens=230 window=1000 calls=1 compactions=1");
  const choices = run(threadId, "stale identity");
  assert.equal(choices.status, 2, choices.stderr);
  assert.deepEqual(JSON.parse(choices.stdout), { pid: 2147483647, identity, choices: [{ id: threadId, title: "Current project" }] });
});

test("Codex helper finds a live rollout by the terminal process", { skip: process.platform === "win32" }, async (t) => {
  if (spawnSync("lsof", ["-v"], { stdio: "ignore" }).error) {
    t.skip("lsof is unavailable");
    return;
  }
  const home = mkdtempSync(join(tmpdir(), "herdr-codex-writer-"));
  const sessions = join(home, "sessions");
  mkdirSync(sessions);
  const rollout = join(sessions, `rollout-会话-${threadId}.jsonl`);
  writeFileSync(rollout, JSON.stringify(event("token_count", {
    info: { last_token_usage: { total_tokens: 42 }, model_context_window: 200 },
  })) + "\n");
  const writer = spawn(process.execPath, ["-e", "require('node:fs').openSync(process.argv[1], 'r'); process.stdin.resume(); console.log('ready');", rollout]);
  const finished = once(writer, "close");
  t.after(async () => {
    writer.stdin.end();
    await finished;
    rmSync(home, { recursive: true, force: true });
  });
  await once(writer.stdout, "data");
  const run = spawnSync(process.execPath, ["--no-warnings", helper, String(writer.pid)], {
    encoding: "utf8", env: { ...process.env, CODEX_HOME: home, CODEX_SQLITE_HOME: home }, timeout: 8000,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "tokens=42 window=200 calls=0 compactions=0");
});
