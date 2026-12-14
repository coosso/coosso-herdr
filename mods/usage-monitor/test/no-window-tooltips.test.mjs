import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The dashboard scrolls; the window's tooltip layer takes the wheel while a
// label is up, so the page stops scrolling under it. Its labels go through
// `.hint(text)` (stats/hint.js), drawn by the page itself.
const MOD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DASHBOARD = ["stats", "shared", "limits/ui"];
// A label inside an account hover card: that card is itself a window layer,
// above anything the page draws, and nothing under it scrolls.
const ALLOWED = [{ file: "limits/ui/card.js", text: "el.tooltip(accountTooltip(" }];
// The bottom bar's own labels: the bar doesn't scroll.
const BAR_ONLY = new Set(["limits/ui/focus.js"]);

async function sources() {
  const out = [];
  for (const dir of DASHBOARD) {
    for (const name of await readdir(path.join(MOD, dir))) {
      if (!/\.m?js$/.test(name) || name.startsWith("export-html")) continue;
      const rel = `${dir}/${name}`;
      out.push({ rel, text: await readFile(path.join(MOD, rel), "utf8") });
    }
  }
  return out;
}

test("the dashboard draws its hover labels itself, never with the window's tooltip", async () => {
  for (const { rel, text } of await sources()) {
    if (BAR_ONLY.has(rel)) continue;
    let rest = text;
    for (const allowed of ALLOWED) if (allowed.file === rel) rest = rest.split(allowed.text).join("");
    const lines = rest.split("\n").filter((line) => line.includes(".tooltip(") && !line.trim().startsWith("//"));
    assert.deepEqual(lines, [], `${rel} calls .tooltip(); use .hint() so the page keeps scrolling`);
  }
});

test("every file that calls .hint() imports stats/hint.js, which installs it", async () => {
  for (const { rel, text } of await sources()) {
    if (rel === "stats/hint.js" || !text.includes(".hint(")) continue;
    assert.match(text, /from "[./]+(stats\/)?hint\.js"|import "[./]+(stats\/)?hint\.js"/, `${rel} uses .hint() without importing hint.js`);
  }
});
