import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkGithub, syncCheckout, updateFromGithub } from "../helpers/github-update.mjs";

function fixture(t) {
  const work = mkdtempSync(join(tmpdir(), "herdr-update-"));
  t.after(() => rmSync(work, { force: true, recursive: true }));
  const home = join(work, "herdr");
  const root = join(work, "remote");
  const source = join(root, "mods", "usage-monitor");
  const installed = join(home, "mods", "usage-monitor");
  const state = join(home, "data", "usage-monitor", "github-update");
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const publish = (code) => {
    writeFileSync(join(source, "main.js"), code);
    git("add", "--all");
    git("commit", "-m", code);
    return git("rev-parse", "HEAD");
  };
  const validate = () => true;
  mkdirSync(join(source, "helpers"), { recursive: true });
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  writeFileSync(join(source, "mod.json"), "{}");
  writeFileSync(join(source, "helpers", "github-update.mjs"), "// updater");
  mkdirSync(join(root, "layouts"));
  writeFileSync(join(root, "layouts", "coosso-herdr.json"), '{"id":"root","type":"row","children":[]}');
  mkdirSync(join(root, "mods", "space-sidebar"));
  writeFileSync(join(root, "mods", "space-sidebar", "mod.json"), "{}");
  writeFileSync(join(root, "mods", "space-sidebar", "main.js"), "old-sidebar");
  const first = publish("one");
  assert.equal(syncCheckout(home, root, { validate }).status, "ready");
  const update = (check = validate) => updateFromGithub(home, { source: root, validate: check });
  const read = (name) => readFileSync(join(installed, name), "utf8");
  return { first, git, home, installed, publish, read, root, source, state, update };
}

test("installs the layout and every bundled mod and validates their staged copies", (t) => {
  const { home, installed, publish, read, root, state, update } = fixture(t);
  const runtime = '{"node":"custom"}';
  writeFileSync(join(installed, "runtime.json"), runtime);
  mkdirSync(join(home, "mods", "another-mod"));
  writeFileSync(join(home, "data", "usage-monitor", "stats.json"), "usage");
  writeFileSync(join(root, "layouts", "coosso-herdr.json"), '{"id":"root","type":"row","title":"Updated","children":[]}');
  writeFileSync(join(root, "mods", "space-sidebar", "main.js"), "new-sidebar");
  const next = publish("two");
  const checked = [];
  const result = update((stage) => {
    checked.push(readFileSync(join(stage, "main.js"), "utf8"));
    return true;
  });
  assert.equal(result.status, "updated");
  assert.equal(result.installedRevision, next);
  assert.deepEqual(checked, ["new-sidebar", "two"]);
  assert.equal(readFileSync(join(home, "mods", "space-sidebar", "main.js"), "utf8"), "new-sidebar");
  assert.equal(JSON.parse(readFileSync(join(home, "layouts", "coosso-herdr.json"), "utf8")).title, "Updated");
  assert.equal(read("main.js"), "two");
  assert.equal(read("runtime.json"), runtime);
  assert.equal(readFileSync(join(home, "data", "usage-monitor", "stats.json"), "utf8"), "usage");
  assert.equal(readFileSync(join(state, "previous", "mods", "usage-monitor", "main.js"), "utf8"), "one");
  assert.equal(update().status, "current");
});

test("keeps the active mod and receipt when validation fails", (t) => {
  const { first, publish, read, state, update } = fixture(t);
  publish("broken");
  assert.equal(update(() => false).status, "validation-failed");
  assert.equal(read("main.js"), "one");
  assert.equal(JSON.parse(readFileSync(join(state, "installed.json"), "utf8")).revision, first);
});

test("serializes checkout sync with updates and rolls back a failed receipt write", (t) => {
  const { home, publish, read, root, state, update } = fixture(t);
  publish("two");
  const attempts = [];
  const result = update(() => {
    if (attempts.length) return true;
    attempts.push(update().status, syncCheckout(home, root).status);
    const marker = join(state, "installed.json");
    rmSync(marker);
    mkdirSync(marker);
    return true;
  });
  assert.deepEqual(attempts, ["busy", "busy"]);
  assert.equal(result.status, "failed");
  assert.equal(read("main.js"), "one");
});

test("protects local edits and diverged history", (t) => {
  const { git, installed, publish, read, update } = fixture(t);
  publish("two");
  writeFileSync(join(installed, "main.js"), "local");
  assert.equal(update().status, "local-changes");
  writeFileSync(join(installed, "main.js"), "one");
  git("checkout", "--orphan", "rewrite");
  publish("unrelated");
  git("branch", "-M", "main");
  assert.equal(update().status, "diverged");
  assert.equal(read("main.js"), "one");
});

test("accepts the existing receipt format with Windows line endings", (t) => {
  const { first, installed, publish, state, update } = fixture(t);
  const digest = createHash("sha256");
  for (const [name, data] of [["helpers/github-update.mjs", "// updater"], ["main.js", "one"], ["mod.json", "{}"]]) {
    digest.update(`${name}\0`).update(createHash("sha256").update(data).digest());
  }
  writeFileSync(join(state, "installed.json"), JSON.stringify({ revision: first, dirty: false, digest: digest.digest("hex") }));
  assert.equal(updateFromGithub(home, { source: root, validate: () => true, force: true }).status, "current");
  const second = publish("one\ntwo\n");
  assert.equal(update().status, "updated");
  writeFileSync(join(installed, "main.js"), "one\r\ntwo\r\n");
  assert.equal(update().installedRevision, second);
  assert.equal(update().status, "current");
});

test("check reports a newer GitHub revision without installing it", (t) => {
  const { first, home, publish, read, root } = fixture(t);
  assert.equal(checkGithub(home, { source: root }).status, "current");
  const next = publish("two");
  const result = checkGithub(home, { source: root });
  assert.equal(result.status, "available");
  assert.equal(result.installedRevision, first);
  assert.equal(result.remoteRevision, next);
  assert.equal(read("main.js"), "one");
});

test("the one-click update overrides local edits and keeps a backup", (t) => {
  const { home, installed, publish, read, root, state } = fixture(t);
  writeFileSync(join(installed, "main.js"), "edited");
  writeFileSync(join(installed, "stale.js"), "gone upstream");
  const next = publish("two");
  assert.equal(updateFromGithub(home, { source: root, validate: () => true }).status, "local-changes");
  const result = updateFromGithub(home, { source: root, validate: () => true, force: true });
  assert.equal(result.status, "updated");
  assert.equal(result.installedRevision, next);
  assert.equal(read("main.js"), "two");
  assert.equal(readFileSync(join(state, "previous", "mods", "usage-monitor", "main.js"), "utf8"), "edited");
  assert.equal(checkGithub(home, { source: root }).status, "current");
});
