import { appHome, exec, home } from "herdr";
import { readdir } from "fs/promises";

let runtime;

async function findRuntime() {
  if ((await exec("node", ["--version"], { timeout: 1500 }).catch(() => null))?.code === 0) return "node";
  const root = home() + "/.nvm/versions/node";
  const entries = await readdir(root).catch(() => []);
  const versions = entries.map(entry => typeof entry === "string" ? entry : entry.name)
    .filter(name => /^v\d+\.\d+\.\d+$/.test(name)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const path of [...versions.map(version => root + "/" + version + "/bin/node"), "/opt/homebrew/bin/node", "/usr/local/bin/node"]) {
    if ((await exec(path, ["--version"], { timeout: 1500 }).catch(() => null))?.code === 0) return path;
  }
  throw new Error("Install Node.js to use Session Fork.");
}

function parseReply(stdout) {
  const lines = String(stdout || "").trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    if (!line.trim()) continue;
    try { return JSON.parse(line); } catch {}
  }
  return {};
}

export async function runFork(request) {
  runtime ??= findRuntime().catch(error => { runtime = undefined; throw error; });
  const timeout = request?.send ? 25000 : 12000;
  let result;
  try {
    result = await exec(await runtime, [appHome() + "/mods/session-fork/fork-agent.mjs", JSON.stringify(request)], { timeout });
  } catch (error) {
    const message = /timed?\s*out/i.test(error?.message ?? "")
      ? "Forking this conversation timed out."
      : "Herdr could not start the fork helper.";
    throw new Error(message);
  }
  const reply = parseReply(result.stdout);
  if (result.code !== 0 || !reply.tab) throw new Error(reply.error || "Herdr could not open the fork.");
  return reply.tab;
}
