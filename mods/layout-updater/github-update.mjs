import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { supportedNode } from "./version.mjs";

import { activateBundle, bundleComponents, included, installedComponents, stat, validateBundle, validName } from "./layout-bundle.mjs";

const SOURCE = "https://github.com/coosso/coosso-herdr.git";
const BRANCH = "refs/heads/main";
const REVISION = /^[0-9a-f]{40}$/;
const LOCK_MAX_AGE = 5 * 60 * 1000;

const stateDir = (home) => join(home, "data", "usage-monitor", "github-update");
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) ?? {};
  } catch {
    return {};
  }
}

function writeJson(path, data) {
  const temporary = `${path}.${randomUUID()}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(data)}\n`, { flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function acquireLock(directory) {
  mkdirSync(directory, { recursive: true });
  const lock = join(directory, "node-lock");
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const current = stat(lock);
    if (!current?.isDirectory() || Date.now() - current.mtimeMs < LOCK_MAX_AGE) return null;
    // Only the process that removes this lease can reclaim the stale lock.
    try {
      const [lease] = readdirSync(lock);
      if (lease) {
        const owner = join(lock, lease);
        const recorded = stat(owner);
        if (!recorded || Date.now() - recorded.mtimeMs < LOCK_MAX_AGE) return null;
        unlinkSync(owner);
      }
      rmdirSync(lock);
      mkdirSync(lock);
    } catch (reclaimError) {
      if (["ENOENT", "EEXIST", "ENOTEMPTY"].includes(reclaimError.code)) return null;
      throw reclaimError;
    }
  }
  const lease = join(lock, randomUUID());
  writeFileSync(lease, "", { flag: "wx" });
  return () => {
    unlinkSync(lease);
    rmdirSync(lock);
  };
}

function gitAvailable() {
  return spawnSync("git", ["--version"], { stdio: "ignore", timeout: 3000, windowsHide: true }).status === 0;
}

function git(directory, args, { check = true, input } = {}) {
  const result = spawnSync("git", ["-C", directory, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    windowsHide: true, timeout: 40000, maxBuffer: 128 * 1024 * 1024, input,
  });
  if (result.error) throw result.error;
  if (check && result.status !== 0) throw new Error(`git ${args[0]} failed`);
  return result;
}

function gitText(directory, ...args) {
  return git(directory, args).stdout.toString("utf8").trim();
}

function stageFromGit(cache, revision, stage) {
  const tree = git(cache, ["ls-tree", "-rz", revision, "--", "mods", "layouts"], { check: false });
  if (tree.status !== 0) return false;
  const files = [];
  const listing = new TextDecoder("utf-8", { fatal: true }).decode(tree.stdout);
  for (const entry of listing.split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const [mode, type, oid] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    const parts = path.split("/");
    if (parts.some(part => !included(part))) continue;
    if (tab < 0 || parts.some(part => !validName(part))
        || !["100644", "100755"].includes(mode) || type !== "blob" || !REVISION.test(oid)) {
      throw new Error("Unsupported Git entry in the bundle");
    }
    files.push({ path, mode, oid });
  }
  const paths = new Set(files.map((file) => file.path));
  const required = [
    "layouts/coosso-herdr.json",
    "mods/layout-updater/mod.json",
    "mods/layout-updater/github-update.mjs",
    "mods/layout-updater/layout-bundle.mjs",
  ];
  if (!required.every(path => paths.has(path))) return false;

  // Read the committed bytes directly, without applying checkout filters.
  const { stdout } = git(cache, ["cat-file", "--batch"], { input: `${files.map((file) => file.oid).join("\n")}\n` });
  let offset = 0;
  for (const { path, mode, oid } of files) {
    const newline = stdout.indexOf(10, offset);
    const [id, type, length] = stdout.subarray(offset, newline).toString("ascii").split(" ");
    const size = Number(length);
    const end = newline + 1 + size;
    if (newline < 0 || id !== oid || type !== "blob" || !Number.isSafeInteger(size) || size < 0 || stdout[end] !== 10) {
      throw new Error("Invalid Git blob response");
    }
    const target = join(stage, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, stdout.subarray(newline + 1, end), { mode: Number.parseInt(mode, 8) & 0o777, flag: "wx" });
    offset = end + 1;
  }
  return true;
}

export function checkMod(stage, { log = false } = {}) {
  const result = spawnSync("herdr-app", ["check", stage], {
    env: { ...process.env, HERDR_APP_HOME: dirname(dirname(stage)) },
    stdio: log ? "inherit" : "ignore", timeout: 30000, windowsHide: true,
  });
  if (result.error?.code === "ETIMEDOUT") throw result.error;
  return result.status === 0;
}

function stageCheckout(root, stage) {
  for (const name of ["layouts", "mods"]) {
    const path = join(root, name);
    if (stat(path)?.isDirectory()) cpSync(path, join(stage, name), { recursive: true, filter: included });
  }
}

function applicable(home, next, info) {
  const keys = [...new Set([...Object.keys(next), ...Object.keys(info.components ?? {})])];
  return installedComponents(home, keys);
}

function hasChanges(before, components, allowMissing = false) {
  return Object.entries(before).some(([key, value]) =>
    value.digest !== (components[key] ?? null) && !(allowMissing && value.digest === null));
}

function validateStage(stage, components, validate) {
  try { return validateBundle(stage, components, validate); }
  catch (error) {
    if (error.code === "ETIMEDOUT") throw error;
    return false;
  }
}

export function syncCheckout(home, root, { validate = (stage) => checkMod(stage, { log: true }) } = {}) {
  const directory = stateDir(home);
  const release = acquireLock(directory);
  if (!release) return { status: "busy" };
  let work;
  try {
    const hasGit = existsSync(join(root, ".git")) && gitAvailable();
    const revision = hasGit ? gitText(root, "rev-parse", "HEAD") : null;
    const dirty = hasGit && Boolean(gitText(root, "status", "--porcelain", "--", "mods", "layouts"));
    work = mkdtempSync(join(directory, "staged-"));
    const stage = join(work, "bundle");
    stageCheckout(root, stage);
    const components = bundleComponents(stage);
    if (!validateStage(stage, components, validate)) return { status: "validation-failed" };
    const marker = join(directory, "installed.json");
    const before = applicable(home, components, readJson(marker));
    activateBundle(directory, work, stage, before, components, () => writeJson(marker, { revision, components, dirty }));
    const result = { status: "ready", installedRevision: revision };
    writeJson(join(directory, "status.json"), result);
    return result;
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
    release();
  }
}

function remoteRevision(directory, source) {
  return gitText(directory, "ls-remote", "--exit-code", source, BRANCH).split(/\s+/)[0];
}

export function checkGithub(home, options = {}) {
  return updateFromGithub(home, { ...options, preview: true });
}

export function updateFromGithub(home, { source = SOURCE, validate = checkMod, force = false, expected, preview = false } = {}) {
  const directory = stateDir(home);
  const release = acquireLock(directory);
  if (!release) return { status: "busy" };
  const marker = join(directory, "installed.json");
  const info = readJson(marker);
  let base = info.revision ?? null;
  let revision = null;
  let work;
  let changes = [];
  let localChanges = [];
  let confirm = false;
  let attempted = false;
  let phase = "check";
  const markPhase = next => {
    phase = next;
    writeJson(join(directory, "progress.json"), { phase, at: Date.now() });
  };
  function finish(status) {
    const result = { status, installedRevision: base, remoteRevision: revision, checkedAt: Date.now(), changes, localChanges, confirm, phase };
    if (attempted) writeJson(join(directory, "last-install.json"), result);
    writeJson(join(directory, "status.json"), result);
    return result;
  }

  try {
    markPhase("check");
    if (!gitAvailable()) return finish("missing-git");
    const remote = remoteRevision(directory, source);
    if (!REVISION.test(remote)) return finish("failed");
    revision = remote;
    if (revision === base && info.components && !info.dirty) {
      const active = installedComponents(home, Object.keys(info.components));
      if (!hasChanges(active, info.components)) return finish("current");
    }

    markPhase("download");
    const cache = join(directory, "repository.git");
    if (!stat(join(cache, "HEAD"))?.isFile()) git(directory, ["init", "--bare", cache]);
    git(cache, ["fetch", "--no-tags", source, BRANCH]);
    revision = gitText(cache, "rev-parse", "FETCH_HEAD");
    if (!REVISION.test(revision)) return finish("failed");
    const forward = REVISION.test(base) && git(cache, ["merge-base", "--is-ancestor", base, revision], { check: false }).status === 0;
    work = mkdtempSync(join(directory, "staged-"));
    const stage = join(work, "bundle");
    if (!stageFromGit(cache, revision, stage)
        || readJson(join(stage, "mods", "layout-updater", "mod.json")).layout_bundle !== 1) return finish("incompatible");
    const components = bundleComponents(stage);
    const before = applicable(home, components, info);
    changes = Object.entries(before)
      .filter(([key, entry]) => entry.digest !== (components[key] ?? null))
      .map(([key, entry]) => ({ key, action: !entry.digest ? "added" : components[key] ? "updated" : "removed" }));
    localChanges = changes.filter(({ key }) => before[key].digest
      && (info.dirty || before[key].digest !== info.components?.[key])).map(({ key }) => key);
    confirm = changes.length > 0 && (localChanges.length > 0 || !info.components || !forward);
    if (!changes.length) {
      if (JSON.stringify(applicable(home, components, info)) !== JSON.stringify(before)) return finish("local-changes");
      // The files already match this commit. Update the receipt without reinstalling.
      writeJson(marker, { revision, components, dirty: false });
      base = revision;
      return finish("current");
    }
    if (preview || (expected && expected !== revision)) return finish("available");
    if (!force && confirm) {
      if (!info.components || !base) return finish("available");
      return finish(!forward ? "diverged" : "local-changes");
    }
    attempted = true;
    markPhase("validate");
    if (!validateStage(stage, components, validate)) return finish("validation-failed");
    if (JSON.stringify(applicable(home, components, info)) !== JSON.stringify(before)) return finish("local-changes");
    markPhase("install");
    const updated = activateBundle(directory, work, stage, before, components, () =>
      writeJson(marker, { revision, components, dirty: false }));
    base = revision;
    return finish(updated ? "updated" : "current");
  } catch (error) {
    return finish(error.code === "ETIMEDOUT" ? "timeout" : "failed");
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
    release();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , action, home] = process.argv;
  try {
    if (!supportedNode(process.version)) throw new Error("Layout Updater requires Node.js 22.15 or later.");
    const force = process.argv.includes("--force");
    const expected = process.argv.slice(4).find(arg => REVISION.test(arg));
    if (action === "update" && home) console.log(JSON.stringify(updateFromGithub(resolve(home), { force, expected })));
    else if (action === "check" && home) console.log(JSON.stringify(checkGithub(resolve(home))));
    else throw new Error("Expected update|check <Herdr home> [--force].");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
