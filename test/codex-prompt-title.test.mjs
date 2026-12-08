import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { codexThread, readLatestPrompts } from "../mods/space-sidebar/read-codex-prompt.mjs";

const first = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const second = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

test("a Codex tab uses only the latest prompt from the thread its process has open", (t) => {
  const root = mkdtempSync(join(tmpdir(), "coosso-thread-title-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const locks = join(root, "thread-writer-locks");
  const rollout = join(root, "sessions", "2026", `rollout-2026-12-07-${first}.jsonl`);
  mkdirSync(join(root, "sessions", "2026"), { recursive: true });
  const thread = codexThread([join(locks, `${first}.lock`), join(locks, `${second}.lock`), rollout]);
  assert.equal(thread.id, first);

  const history = join(root, "history.jsonl");
  const latest = `${"后来发送的消息".repeat(8)}\n  末尾还要显示`;
  writeFileSync(history, [
    { session_id: first, ts: 5, text: "第一条" },
    { session_id: first, ts: 7, text: latest },
    { session_id: second, ts: 9, text: "其他 Tab" },
  ].map((entry) => JSON.stringify(entry)).join("\n") + '\n{"session_id":');
  assert.deepEqual(readLatestPrompts([{ address: "t1", ...thread }]), {
    t1: { title: `${[...latest].slice(0, 48).join("")}…`, preview: `${"后来发送的消息".repeat(8)} 末尾还要显示`, at: 7000 },
  });

  rmSync(history);
  writeFileSync(rollout, `${JSON.stringify({ type: "event_msg", timestamp: "2026-12-07T08:00:00Z", payload: { type: "user_message", message: "从会话记录读取" } })}\n`);
  assert.equal(readLatestPrompts([{ address: "t1", ...thread }]).t1.title, "从会话记录读取");
  assert.equal(codexThread([join(locks, `${first}.lock`), join(locks, `${second}.lock`)]), null);
});
