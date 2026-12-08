import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkMod, syncCheckout } from "./mods/usage-monitor/helpers/github-update.mjs";
import { isSupportedNodeVersion } from "./mods/usage-monitor/stats/runtime.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = dirname(SCRIPT);
const GENERATED = new Set(["gpui-kit.d.ts", "jsconfig.json", ".DS_Store"]);
const KEY_PROFILES = { darwin: "keys.json", win32: "keys.windows.json" };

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

function ensureDirectory(path) {
  const item = stat(path);
  if (item && !item.isDirectory()) throw new Error(`Expected a directory: ${path}`);
  mkdirSync(path, { recursive: true });
}

function copyIfChanged(source, destination) {
  const target = stat(destination);
  if (target && !target.isFile()) throw new Error(`Expected a regular file: ${destination}`);
  if (!target || stat(source).size !== target.size || !readFileSync(source).equals(readFileSync(destination))) {
    copyFileSync(source, destination);
  }
}

function syncMod(source, destination) {
  ensureDirectory(destination);
  for (const entry of stat(source) ? readdirSync(source, { withFileTypes: true }) : []) {
    if (GENERATED.has(entry.name)) continue;
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) syncMod(from, to);
    else if (entry.isFile()) copyIfChanged(from, to);
    else throw new Error(`Expected a regular file or directory: ${from}`);
  }
  for (const entry of readdirSync(destination, { withFileTypes: true })) {
    const from = join(source, entry.name);
    if (GENERATED.has(entry.name) || stat(from)) continue;
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      syncMod(from, to);
      if (!readdirSync(to).length) rmdirSync(to);
    } else {
      rmSync(to);
    }
  }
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
  if (KEY_PROFILES[platform]) {
    if (!statSync(join(home, "keys.json"), { throwIfNoEntry: false })?.isFile()) {
      throw new Error("Open Herdr once so it can create its default key bindings.");
    }
    files.push(["keys.json", KEY_PROFILES[platform]]);
  }
  const updates = files.map(([name, profile]) => {
    const path = join(home, name);
    const current = stat(path) ? readConfig(path) : {};
    const values = readConfig(join(root, "profile", profile));
    if (name === "keys.json") {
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
  const mods = join(home, "mods");
  const layouts = join(home, "layouts");
  ensureDirectory(mods);
  ensureDirectory(layouts);

  const sourceMods = join(root, "mods");
  for (const name of readdirSync(sourceMods).sort()) {
    const source = join(sourceMods, name);
    if (!stat(source).isDirectory()) continue;
    if (name === "usage-monitor") {
      const { status } = syncCheckout(home, root, { validate: check });
      if (status !== "ready") throw new Error(`Usage Monitor sync: ${status}`);
    } else {
      const destination = join(mods, name);
      syncMod(source, destination);
      if (!check(destination)) throw new Error(`Herdr check failed for ${name}.`);
    }
  }

  const sourceLayouts = join(root, "layouts");
  for (const name of readdirSync(sourceLayouts).sort()) {
    const source = join(sourceLayouts, name);
    if (!name.endsWith(".json") || !stat(source).isFile()) continue;
    copyIfChanged(source, join(layouts, name));
    console.log(`layout: ${name.slice(0, -5)}`);
  }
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
