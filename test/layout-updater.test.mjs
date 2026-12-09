import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkGithub, syncCheckout, updateFromGithub } from "../mods/layout-updater/github-update.mjs";
import { bundleComponents } from "../mods/layout-updater/layout-bundle.mjs";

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
  writeFileSync(join(source, "mod.json"), '{"layout_bundle":1}');
  writeFileSync(join(source, "helpers", "github-update.mjs"), "// updater");
  mkdirSync(join(root, "layouts"));
  writeFileSync(join(root, "layouts", "coosso-herdr.json"), '{"id":"root","type":"row","children":[]}');
  mkdirSync(join(root, "mods", "space-sidebar"));
  writeFileSync(join(root, "mods", "space-sidebar", "mod.json"), "{}");
  writeFileSync(join(root, "mods", "space-sidebar", "main.js"), "old-sidebar");
  writeFileSync(join(source, "helpers", "layout-bundle.mjs"), "// bundle");
  const updater = join(root, "mods", "layout-updater");
  mkdirSync(updater);
  writeFileSync(join(updater, "mod.json"), '{"layout_bundle":1}');
  writeFileSync(join(updater, "github-update.mjs"), "// updater");
  writeFileSync(join(updater, "layout-bundle.mjs"), "// bundle");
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
    if (existsSync(join(stage, "main.js"))) checked.push(readFileSync(join(stage, "main.js"), "utf8"));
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
  const { first, home, installed, publish, root, state, update } = fixture(t);
  const digest = createHash("sha256");
  for (const [name, data] of [["helpers/github-update.mjs", "// updater"], ["main.js", "one"], ["mod.json", '{"layout_bundle":1}']]) {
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

test("protects edited layouts and updates disabled mods without re-enabling them", (t) => {
  const { home, publish, root, state, update } = fixture(t);
  const layout = join(home, "layouts", "coosso-herdr.json");
  writeFileSync(layout, '{"id":"root","type":"row","title":"Local","children":[]}');
  mkdirSync(join(home, "mods-disabled"));
  const disabled = join(home, "mods-disabled", "space-sidebar");
  renameSync(join(home, "mods", "space-sidebar"), disabled);
  writeFileSync(join(root, "mods", "space-sidebar", "main.js"), "updated-sidebar");
  publish("two");
  assert.equal(update().status, "local-changes");
  assert.equal(updateFromGithub(home, { source: root, validate: () => true, force: true }).status, "updated");
  assert.ok(!existsSync(join(home, "mods", "space-sidebar")));
  assert.equal(readFileSync(join(disabled, "main.js"), "utf8"), "updated-sidebar");
  assert.equal(JSON.parse(readFileSync(join(state, "previous", "layouts", "coosso-herdr.json"), "utf8")).title, "Local");
});

test("rejects a malformed layout before replacing any mods", (t) => {
  const { publish, read, root, update } = fixture(t);
  writeFileSync(join(root, "layouts", "coosso-herdr.json"), '{"type":"unknown"}');
  publish("two");
  assert.equal(update().status, "validation-failed");
  assert.equal(read("main.js"), "one");
});

test("leaves the bundle untouched on a legacy remote revision", (t) => {
  const { home, publish, read, root, source } = fixture(t);
  writeFileSync(join(root, "mods", "layout-updater", "mod.json"), "{}");
  publish("legacy");
  assert.equal(updateFromGithub(home, { source: root, validate: () => true, force: true }).status, "incompatible");
  assert.equal(read("main.js"), "one");
});

test("preview reports changed components and local edits without installing", (t) => {
  const { first, home, installed, publish, read, root } = fixture(t);
  const layout = join(root, "layouts", "coosso-herdr.json");
  writeFileSync(layout, '{"id":"root","type":"row","title":"New","children":[]}');
  const next = publish("two");
  writeFileSync(join(installed, "main.js"), "local");
  const result = checkGithub(home, { source: root });
  assert.equal(result.status, "available");
  assert.equal(result.installedRevision, first);
  assert.equal(result.remoteRevision, next);
  assert.deepEqual(result.changes.map(change => change.key).sort(), ["layouts/coosso-herdr.json", "mods/usage-monitor"]);
  assert.deepEqual(result.localChanges, ["mods/usage-monitor"]);
  assert.equal(result.confirm, true);
  assert.equal(read("main.js"), "local");
  assert.equal(updateFromGithub(home, { source: root, force: true, expected: first }).status, "available");
  assert.equal(read("main.js"), "local");
});

test("the updater can install a bundle that drops Usage Monitor", (t) => {
  const { home, installed, git, source, state, update } = fixture(t);
  rmSync(source, { recursive: true });
  git("add", "--all");
  git("commit", "-m", "Remove Usage Monitor from bundle");
  assert.equal(update().status, "updated");
  assert.ok(!existsSync(installed));
  assert.ok(existsSync(join(home, "mods", "layout-updater", "mod.json")));
  assert.equal(readFileSync(join(state, "previous", "mods", "usage-monitor", "main.js"), "utf8"), "one");
});

test("a check reconciles a stale receipt when the installed bundle matches the remote files", (t) => {
  const { home, root, state, git, read } = fixture(t);
  writeFileSync(join(root, "README.md"), "A documentation-only change");
  git("add", "README.md");
  git("commit", "-m", "Update documentation without changing the bundle");
  const revision = git("rev-parse", "HEAD");
  const marker = join(state, "installed.json");
  const receipt = JSON.parse(readFileSync(marker, "utf8"));
  writeFileSync(marker, JSON.stringify({ ...receipt, dirty: true }));

  const result = checkGithub(home, { source: root });
  assert.equal(result.status, "current");
  assert.equal(result.installedRevision, revision);
  assert.equal(result.remoteRevision, revision);
  assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), { ...receipt, revision, dirty: false });
  assert.equal(read("main.js"), "one");
});

test("a mod folder's gallery files are not part of the bundle", () => {
  const root = mkdtempSync(join(tmpdir(), "coosso-gallery-"));
  try {
    mkdirSync(join(root, "mods", "demo"), { recursive: true });
    writeFileSync(join(root, "mods", "demo", "main.js"), "export default 1;\n");
    const before = bundleComponents(root)["mods/demo"];
    for (const name of ["RECIPE.md", "README.md", "preview.png"]) writeFileSync(join(root, "mods", "demo", name), name);
    assert.equal(bundleComponents(root)["mods/demo"], before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
