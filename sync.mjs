import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstatSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkMod, syncCheckout } from "./mods/layout-updater/github-update.mjs";
import { isSupportedNodeVersion } from "./mods/usage-monitor/stats/runtime.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = dirname(SCRIPT);
const LEGACY_WINDOWS_SHORTCUTS = {
  "ctrl-shift:backspace": "space.close",
  "ctrl-shift:,": "mod.open:mod-manager",
  "ctrl-shift:<": "mod.open:mod-manager",
  "ctrl:<": "mod.open:mod-manager",
};

const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const withoutBom = (text) => text.replace(/^\uFEFF/, "");

function expandHome(path) {
  if (path === "~") return homedir();
  return /^~[\\/]/.test(path) ? join(homedir(), path.slice(2)) : path;
}

function appHome() {
  const { HERDR_APP_HOME, XDG_CONFIG_HOME } = process.env;
  if (HERDR_APP_HOME) return resolve(expandHome(HERDR_APP_HOME));
  const config = XDG_CONFIG_HOME ? expandHome(XDG_CONFIG_HOME) : join(homedir(), ".config");
  return resolve(config, "herdr-app");
}

function readConfig(path) {
  const value = JSON.parse(withoutBom(readFileSync(path, "utf8")));
  if (!isObject(value)) throw new Error(`Expected a JSON object: ${path}`);
  return value;
}

function merge(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (isObject(target[key]) && isObject(value)) merge(target[key], value);
    else target[key] = value;
  }
}

function chord(key) {
  const parts = key.split("-");
  const final = parts.pop();
  return `${[...new Set(parts)].sort().join("-")}:${final}`;
}

function windowsShortcuts(profile) {
  return Object.fromEntries(Object.entries(profile).map(([section, bindings]) => [
    section,
    Object.fromEntries(Object.entries(bindings).flatMap(([key, action]) => {
      const match = /^(?:cmd-shift|shift-cmd)-([^\s-]+|-)$/u.exec(key);
      return match ? [["alt-shift-" + match[1], action]] : [];
    })),
  ]));
}

function writeConfig(path, value) {
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  const existing = statSync(path, { throwIfNoEntry: false });
  if (existing && withoutBom(readFileSync(path, "utf8")).replaceAll("\r\n", "\n") === contents) return;
  const temporary = `${path}.${randomUUID()}`;
  try {
    writeFileSync(temporary, contents, { flag: "wx", mode: existing ? existing.mode & 0o777 : 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function applyProfile(home, root, platform) {
  const files = [["settings.json", "settings.json"]];
  if (platform === "darwin" || platform === "win32") {
    if (!statSync(join(home, "keys.json"), { throwIfNoEntry: false })?.isFile()) {
      throw new Error("Open Herdr once so it can create its default key bindings.");
    }
    files.push(["keys.json", "keys.json"]);
  }
  const updates = files.map(([name, profile]) => {
    const path = join(home, name);
    const current = stat(path) ? readConfig(path) : {};
    const saved = readConfig(join(root, "profile", profile));
    const values = name === "keys.json" && platform === "win32" ? windowsShortcuts(saved) : saved;
    if (name === "keys.json") {
      if (platform === "win32") {
        for (const [key, action] of Object.entries(current.global ?? {})) {
          if (LEGACY_WINDOWS_SHORTCUTS[chord(key)] === action) delete current.global[key];
        }
      }
      const wanted = new Set(Object.keys(values.global).map(chord));
      for (const section of ["global", "terminal", "layout:coosso-herdr"]) {
        for (const key of Object.keys(current[section] ?? {})) {
          if (wanted.has(chord(key))) delete current[section][key];
        }
      }
    }
    merge(current, values);
    return [path, current];
  });
  for (const [path, value] of updates) writeConfig(path, value);
  console.log("profile: appearance, layout options, and platform shortcuts");
}

export function syncInstallation(home, {
  root = ROOT, platform = process.platform, profile = false, check = (path) => checkMod(path, { log: true }),
} = {}) {
  const { status } = syncCheckout(home, root, { validate: check });
  if (status !== "ready") throw new Error("Layout bundle sync: " + status);
  if (profile) applyProfile(home, root, platform);
  for (const name of readdirSync(home)) {
    if (name.endsWith(".error")) throw new Error(readFileSync(join(home, name), "utf8").trimEnd());
  }
  console.log(`synced to ${home}`);
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT) {
  try {
    if (!isSupportedNodeVersion(process.version)) throw new Error("Install Node.js 22.15 or later to sync coosso-herdr.");
    const { values } = parseArgs({ options: { profile: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
    if (values.help) {
      console.log("Usage: node sync.mjs [--profile]\n\nInstall the layout and mods. --profile also applies appearance and keyboard shortcuts.");
    } else {
      const probe = spawnSync("herdr-app", ["--version"], { stdio: "ignore", windowsHide: true, timeout: 3000 });
      if (probe.status !== 0) throw new Error("Install Herdr Desktop and put herdr-app on PATH.");
      syncInstallation(appHome(), { profile: values.profile });
    }
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}
