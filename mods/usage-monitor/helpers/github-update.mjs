import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isSupportedNodeVersion } from "../stats/runtime.mjs";

const SOURCE = "https://github.com/coosso/coosso-herdr.git";
const BRANCH = "refs/heads/main";
const MOD = "mods/usage-monitor";
const IGNORED = new Set(["gpui-kit.d.ts", "jsconfig.json", ".DS_Store", "__pycache__", "runtime.json"]);
const REVISION = /^[0-9a-f]{40}$/;
const LOCK_MAX_AGE = 5 * 60 * 1000;

const stateDir = (home) => join(home, "data", "usage-monitor", "github-update");
const sha256 = () => createHash("sha256");

function stat(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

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

function modFiles(root, prefix = "") {
  const files = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    if (IGNORED.has(entry.name)) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...modFiles(root, path));
    else if (entry.isFile()) files.push(path);
    else throw new Error("Expected regular files in the mod");
  }
  return files;
}

function digestTree(root) {
  const digest = sha256();
  const paths = modFiles(root).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  for (const path of paths) {
    let data = readFileSync(join(root, path));
    // Preserve existing receipts across Git's Windows line-ending conversion.
    if (!data.includes(0)) data = Buffer.from(data.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
    digest.update(`${path}\0`).update(sha256().update(data).digest());
  }
  return digest.digest("hex");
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
  const tree = git(cache, ["ls-tree", "-rz", `${revision}:${MOD}`], { check: false });
  if (tree.status !== 0) return false;
  const files = [];
  const listing = new TextDecoder("utf-8", { fatal: true }).decode(tree.stdout);
  for (const entry of listing.split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const [mode, type, oid] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    const parts = path.split("/");
    if (parts.some((part) => IGNORED.has(part))) continue;
    if (tab < 0 || parts.some((part) => !part || /[<>:"\\|?*\x00-\x1f]|[ .]$/.test(part)
        || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))
        || !["100644", "100755"].includes(mode) || type !== "blob" || !REVISION.test(oid)) {
      throw new Error("Unsupported Git entry in the mod");
    }
    files.push({ path, mode, oid });
  }
  const paths = new Set(files.map((file) => file.path));
  if (!["mod.json", "main.js", "helpers/github-update.mjs"].every((path) => paths.has(path))) return false;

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

// Windows refuses to rename a folder while any file in it is open (an
// antivirus scan, the app reading an icon). Copy the files over instead and
// drop the ones the new version no longer has.
const LOCKED = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

function copyInPlace(installed, stage) {
  const fresh = new Set(modFiles(stage));
  for (const path of modFiles(installed)) {
    if (!fresh.has(path)) rmSync(join(installed, path), { force: true });
  }
  cpSync(stage, installed, { recursive: true, force: true });
}

function installMod(installed, stage, directory, info) {
  try {
    renameInstall(installed, stage, directory, info);
  } catch (error) {
    if (!LOCKED.has(error.code) || !stat(installed)?.isDirectory()) throw error;
    const runtime = join(installed, "runtime.json");
    if (statSync(runtime, { throwIfNoEntry: false })?.isFile() && !stat(join(stage, "runtime.json"))) {
      copyFileSync(runtime, join(stage, "runtime.json"));
    }
    copyInPlace(installed, stage);
    writeJson(join(directory, "installed.json"), info);
  }
}

function renameInstall(installed, stage, directory, info) {
  const previous = join(directory, "previous");
  const runtime = join(installed, "runtime.json");
  if (statSync(runtime, { throwIfNoEntry: false })?.isFile()) copyFileSync(runtime, join(stage, "runtime.json"));
  mkdirSync(dirname(installed), { recursive: true });
  const replacing = stat(installed)?.isDirectory();
  if (replacing) {
    rmSync(previous, { recursive: true, force: true });
    renameSync(installed, previous);
  }
  let activated = false;
  try {
    renameSync(stage, installed);
    activated = true;
    writeJson(join(directory, "installed.json"), info);
  } catch (error) {
    if (activated) renameSync(installed, stage);
    if (replacing) renameSync(previous, installed);
    throw error;
  }
}

export function syncCheckout(home, root, { validate = (stage) => checkMod(stage, { log: true }) } = {}) {
  const directory = stateDir(home);
  const release = acquireLock(directory);
  if (!release) return { status: "busy" };
  let work;
  try {
    const source = join(root, MOD);
    const installed = join(home, MOD);
    const hasGit = existsSync(join(root, ".git")) && gitAvailable();
    const revision = hasGit ? gitText(root, "rev-parse", "HEAD") : null;
    const dirty = hasGit && Boolean(gitText(root, "status", "--porcelain", "--", MOD));
    if (!stat(source)?.isDirectory()) throw new Error("Expected a checkout mod directory");
    work = mkdtempSync(join(directory, "staged-"));
    const stage = join(work, MOD);
    cpSync(source, stage, { recursive: true, filter: (path) => !IGNORED.has(basename(path)) });
    const digest = digestTree(stage);
    if (!validate(stage)) return { status: "validation-failed" };
    const info = { revision, digest, dirty };
    const existing = stat(installed);
    if (existing && !existing.isDirectory()) throw new Error("Expected a mod directory");
    if (existing && digestTree(installed) === digest) {
      writeJson(join(directory, "installed.json"), info);
    } else {
      installMod(installed, stage, directory, info);
    }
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

// Only asks GitHub for the newest revision; installs nothing. The result is
// what lights the one-click update button.
export function checkGithub(home, { source = SOURCE } = {}) {
  const directory = stateDir(home);
  mkdirSync(directory, { recursive: true });
  const info = readJson(join(directory, "installed.json"));
  const base = info.revision ?? null;
  let revision = null;
  function finish(status) {
    const result = { status, installedRevision: base, remoteRevision: revision, checkedAt: Date.now() };
    writeJson(join(directory, "status.json"), result);
    return result;
  }
  try {
    if (!gitAvailable()) return finish("missing-git");
    const remote = remoteRevision(directory, source);
    if (!REVISION.test(remote)) return finish("failed");
    revision = remote;
    return finish(revision === base ? "current" : "available");
  } catch (error) {
    return finish(error.code === "ETIMEDOUT" ? "timeout" : "failed");
  }
}

// `force` is the one-click button: the user asked for GitHub's version, so
// local edits, a missing receipt, or a diverged install no longer block it.
// The replaced copy stays in github-update/previous.
export function updateFromGithub(home, { source = SOURCE, validate = checkMod, force = false } = {}) {
  const directory = stateDir(home);
  const installed = join(home, MOD);
  const release = acquireLock(directory);
  if (!release) return { status: "busy" };
  const marker = join(directory, "installed.json");
  const info = readJson(marker);
  let base = info.revision ?? null;
  let revision = null;
  let work;
  function finish(status) {
    const result = { status, installedRevision: base, remoteRevision: revision, checkedAt: Date.now() };
    writeJson(join(directory, "status.json"), result);
    return result;
  }

  try {
    if (!stat(installed)?.isDirectory()) return finish("unknown-install");
    if (!gitAvailable()) return finish("missing-git");
    let actual = null;
    try { actual = digestTree(installed); }
    catch { if (!force) return finish("local-changes"); }
    if (!force && info.digest && info.digest !== actual) return finish("local-changes");

    const remote = remoteRevision(directory, source);
    if (!REVISION.test(remote)) return finish("failed");
    revision = remote;
    if (revision === base && !info.dirty && (!force || info.digest === actual)) return finish("current");

    const cache = join(directory, "repository.git");
    if (!stat(join(cache, "HEAD"))?.isFile()) git(directory, ["init", "--bare", cache]);
    git(cache, ["fetch", "--no-tags", source, BRANCH]);
    revision = gitText(cache, "rev-parse", "FETCH_HEAD");
    if (!REVISION.test(revision)) return finish("failed");
    const forward = REVISION.test(base) && git(cache, ["merge-base", "--is-ancestor", base, revision], { check: false }).status === 0;
    work = mkdtempSync(join(directory, "staged-"));
    const stage = join(work, MOD);
    if (!stageFromGit(cache, revision, stage)) return finish(base && !forward && !force ? "diverged" : "incompatible");
    const digest = digestTree(stage);
    const next = { revision, digest, dirty: false };
    if (digest !== actual) {
      if (!force) {
        if (!base || !info.digest) return finish("unknown-install");
        if (!forward) return finish("diverged");
        if (info.dirty) return finish("local-changes");
      }
      if (!validate(stage)) return finish("validation-failed");
      if (actual !== null && digestTree(installed) !== actual) return finish("local-changes");
      installMod(installed, stage, directory, next);
    } else {
      writeJson(marker, next);
    }
    base = revision;
    return finish(digest === actual ? "current" : "updated");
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
    if (!isSupportedNodeVersion(process.version)) throw new Error("Usage Monitor requires Node.js 22.15 or later.");
    const force = process.argv.includes("--force");
    if (action === "update" && home) console.log(JSON.stringify(updateFromGithub(resolve(home), { force })));
    else if (action === "check" && home) console.log(JSON.stringify(checkGithub(resolve(home))));
    else throw new Error("Expected update|check <Herdr home> [--force].");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
