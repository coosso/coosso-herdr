import { appHome, exec, home, readTextFile, window } from "herdr";
import { readdir } from "fs/promises";
import { supportedNode } from "./version.mjs";

let node;
async function resolveNode() {
  const root = home().replaceAll("\\", "/");
  const nvm = root + "/.nvm/versions/node";
  const config = async path => {
    try { return JSON.parse(await readTextFile(appHome() + "/mods/" + path + "/runtime.json") || "{}").node; }
    catch { return null; }
  };
  const configured = await config("layout-updater") ?? await config("usage-monitor");
  const win = window()?.platform === "windows";
  const versions = win ? [] : await readdir(nvm).catch(() => []);
  const candidates = win
    ? ["C:/Program Files/nodejs/node.exe", root + "/.volta/bin/node.exe", root + "/scoop/shims/node.exe", root + "/AppData/Local/Programs/nodejs/node.exe"]
    : [...versions.map(entry => typeof entry === "string" ? entry : entry.name)
      .filter(name => /^v\d+\.\d+\.\d+$/.test(name)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map(name => nvm + "/" + name + "/bin/node"), "/opt/homebrew/bin/node", "/usr/local/bin/node", root + "/.volta/bin/node"];
  for (const binary of new Set([configured, "node", ...candidates])) {
    if (typeof binary !== "string" || !binary.trim()) continue;
    const result = await exec(binary, ["--version"], { timeout: 2000 }).catch(() => null);
    if (result?.code === 0 && supportedNode(result.stdout)) return binary;
  }
  return null;
}

export async function runUpdater(request, timeout) {
  node ??= await resolveNode();
  if (!node) return { status: "missing-node" };
  const args = [appHome() + "/mods/layout-updater/github-update.mjs", request.action, appHome()];
  if (request.expected) args.push(request.expected);
  if (request.force) args.push("--force");
  const result = await exec(node, args, { timeout });
  return result.code === 0 ? JSON.parse(result.stdout) : { status: "failed" };
}
