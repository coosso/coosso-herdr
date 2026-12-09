import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { syncInstallation } from "../sync.mjs";

test("the shared installer copies the layout, prunes obsolete files and merges each platform's profile", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "coosso-install-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const root = join(scratch, "repo");
  const write = (path, value) => writeFileSync(path, JSON.stringify(value));
  mkdirSync(join(root, "mods", "sidebar"), { recursive: true });
  mkdirSync(join(root, "layouts"));
  mkdirSync(join(root, "profile"));
  write(join(root, "mods", "sidebar", "mod.json"), { name: "sidebar" });
  write(join(root, "layouts", "coosso-herdr.json"), { id: "root", type: "row", children: [] });
  write(join(root, "profile", "settings.json"), { layout: { theme: "dark" } });
  write(join(root, "profile", "keys.json"), { global: {
    "cmd-shift-up": "space.prev",
    "shift-cmd-,": "mod.open:mod-manager",
    "cmd-shift-f": "mod.open:session-fork",
  } });

  for (const [platform, prefix] of [["win32", "alt"], ["darwin", "cmd"]]) {
    const home = join(scratch, platform);
    const mod = join(home, "mods", "sidebar");
    mkdirSync(mod, { recursive: true });
    write(join(mod, "obsolete.js"), "old");
    write(join(mod, "jsconfig.json"), "generated");
    write(join(home, "settings.json"), { layout: { fontSize: 13 } });
    const legacy = platform === "win32" ? {
      "shift-ctrl-,": "mod.open:mod-manager",
      "ctrl-shift-<": "mod.open:mod-manager",
      "ctrl-<": "mod.open:mod-manager",
      "ctrl-shift-backspace": "other.action",
      "ctrl-pagedown": "tab.next",
    } : {};
    write(join(home, "keys.json"), { global: { "alt-down": "keep", ...legacy }, terminal: { [`shift-${prefix}-up`]: "replace" } });

    const checked = [];
    syncInstallation(home, { root, platform, profile: true, check: (path) => { checked.push(path); return true; } });
    assert.equal(checked.length, 1);
    assert.ok(checked[0].endsWith(join("bundle", "mods", "sidebar")));
    assert.ok(existsSync(join(home, "layouts", "coosso-herdr.json")));
    assert.ok(existsSync(join(mod, "mod.json")));
    assert.ok(existsSync(join(mod, "jsconfig.json")));
    assert.ok(!existsSync(join(mod, "obsolete.js")));
    assert.deepEqual(JSON.parse(readFileSync(join(home, "settings.json"), "utf8")), { layout: { fontSize: 13, theme: "dark" } });
    const expected = platform === "win32"
      ? { "ctrl-shift-backspace": "other.action", "ctrl-pagedown": "tab.next", "alt-shift-,": "mod.open:mod-manager" }
      : { "shift-cmd-,": "mod.open:mod-manager" };
    assert.deepEqual(JSON.parse(readFileSync(join(home, "keys.json"), "utf8")), {
      global: { "alt-down": "keep", ...expected, [`${prefix}-shift-up`]: "space.prev", [`${prefix}-shift-f`]: "mod.open:session-fork" }, terminal: {},
    });
  }
});
