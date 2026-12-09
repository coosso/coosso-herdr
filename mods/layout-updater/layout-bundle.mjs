import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync,
  readdirSync, renameSync, rmdirSync, rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const generated = new Set(["gpui-kit.d.ts", "jsconfig.json", ".DS_Store", "__pycache__", "runtime.json"]);
// A mod folder doubles as its gallery entry; the entry's files are not installed.
const galleryFiles = new Set(["RECIPE.md", "README.md", "preview.png"]);
export const stat = path => lstatSync(path, { throwIfNoEntry: false });

export function validName(name) {
  return Boolean(name) && name !== "." && name !== ".." && !/[<>:"\\|?*\x00-\x1f/]|[ .]$/.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);
}

export const included = path => !generated.has(basename(path)) && !galleryFiles.has(basename(path))
  && !basename(path).startsWith(".coosso-update-");

function entries(path) {
  if (!stat(path)?.isDirectory()) return [];
  const names = readdirSync(path).filter(included).sort();
  if (names.some(name => !validName(name)) || new Set(names.map(name => name.normalize("NFC").toLowerCase())).size !== names.length) {
    throw new Error("Bundle contains names that conflict or are unavailable on Windows");
  }
  return names;
}

function digest(path) {
  const file = stat(path);
  if (!file) return null;
  const hash = createHash("sha256");
  if (file.isDirectory()) {
    for (const name of entries(path)) hash.update(name + "\0" + digest(join(path, name)) + "\0");
  } else {
    if (!file.isFile()) throw new Error("Expected a regular bundle file");
    let data = readFileSync(path);
    if (!data.includes(0)) data = Buffer.from(data.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
    hash.update(data);
  }
  return (file.isDirectory() ? "d:" : "f:") + hash.digest("hex");
}

export function bundleComponents(root) {
  const components = {};
  for (const kind of ["mods", "layouts"]) {
    for (const name of entries(join(root, kind))) {
      const path = join(root, kind, name);
      if (kind === "mods" && !stat(path).isDirectory()) continue;
      components[kind + "/" + name] = digest(path);
    }
  }
  return components;
}

function targetPath(home, key) {
  const [kind, name, extra] = key.split("/");
  if (extra !== undefined || !["mods", "layouts"].includes(kind) || !validName(name)) {
    throw new Error("Invalid bundle component");
  }
  const active = join(home, kind, name);
  if (kind === "layouts") return active;
  const disabled = join(home, "mods-disabled", name);
  if (!stat(disabled)) return active;
  if (stat(active)) throw new Error("A bundled mod exists both enabled and disabled");
  return disabled;
}

export function installedComponents(home, keys) {
  return Object.fromEntries(keys.map(key => {
    const target = targetPath(home, key);
    return [key, { target, digest: digest(target) }];
  }));
}

function objectFile(path) {
  const value = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function layoutNode(value) {
  return value && typeof value.id === "string"
    && (value.type === "block" ? Boolean(value.content)
      : ["row", "column", "stack"].includes(value.type) && Array.isArray(value.children) && value.children.every(layoutNode));
}

export function validateBundle(root, components, validate) {
  for (const key of Object.keys(components)) {
    const path = join(root, key);
    if (key.startsWith("layouts/") && key.endsWith(".json") && !layoutNode(objectFile(path))) return false;
    if (key.startsWith("mods/") && (!objectFile(join(path, "mod.json")) || !validate(path))) return false;
  }
  return true;
}

function replace(source, destination) {
  const fresh = source && stat(source);
  const current = stat(destination);
  if (fresh?.isDirectory()) {
    if (current && !current.isDirectory()) rmSync(destination);
    mkdirSync(destination, { recursive: true });
    const next = new Set(entries(source));
    for (const name of entries(destination)) {
      if (!next.has(name)) replace(null, join(destination, name));
    }
    for (const name of next) replace(join(source, name), join(destination, name));
  } else if (fresh?.isFile()) {
    if (current?.isFile() && readFileSync(source).equals(readFileSync(destination))) return;
    if (current?.isDirectory()) replace(null, destination);
    mkdirSync(dirname(destination), { recursive: true });
    const temp = join(dirname(destination), ".coosso-update-" + randomUUID());
    try {
      copyFileSync(source, temp);
      renameSync(temp, destination);
    } finally {
      rmSync(temp, { force: true });
    }
  } else if (current?.isDirectory()) {
    for (const name of entries(destination)) replace(null, join(destination, name));
    if (!readdirSync(destination).length) rmdirSync(destination);
  } else if (current) {
    rmSync(destination);
  }
}

// Keep the enabled/disabled location and generated files. A file-level swap avoids
// renaming a live mod directory, which can fail on Windows while Herdr has it open.
export function activateBundle(directory, work, stage, before, next, record) {
  const order = key => key.startsWith("layouts/") ? 1 : next[key] ? 0 : 2;
  const changes = Object.keys(before).filter(key => before[key].digest !== (next[key] ?? null))
    .sort((a, b) => order(a) - order(b));
  if (!changes.length) {
    record();
    return false;
  }
  const saved = join(work, "saved");
  mkdirSync(saved);
  for (const key of changes) {
    const { target, digest } = before[key];
    if (digest !== null) {
      const backup = join(saved, key);
      mkdirSync(dirname(backup), { recursive: true });
      cpSync(target, backup, { recursive: true, filter: included });
    }
  }
  const previous = join(directory, "previous");
  const older = join(work, "older");
  const attempted = [];
  let backupMoved = false;
  try {
    for (const key of changes) {
      attempted.push(key);
      replace(next[key] ? join(stage, key) : null, before[key].target);
    }
    if (stat(previous)) renameSync(previous, older);
    renameSync(saved, previous);
    backupMoved = true;
    record();
    return true;
  } catch (error) {
    const backup = backupMoved ? previous : saved;
    try {
      for (const key of attempted.reverse()) {
        const source = join(backup, key);
        replace(stat(source) ? source : null, before[key].target);
      }
    } catch (rollbackError) {
      if (!backupMoved) renameSync(saved, join(directory, "recovery-" + randomUUID()));
      if (stat(older)) renameSync(older, join(directory, "recovery-" + randomUUID()));
      throw new AggregateError([error, rollbackError], "Could not restore the bundle. The backups were retained.");
    }
    if (backupMoved) renameSync(previous, saved);
    if (stat(older)) renameSync(older, previous);
    throw error;
  }
}
