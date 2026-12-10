// Prints, for each agent, the newest modification time (epoch seconds) of
// any file under its conversation log folders, or null when there is none.
// Usage: node agent-activity.mjs <home> '{"claude":["~/.claude/projects"]}'
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_DEPTH = 8;

export const expandHome = (path, home) => (path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path);

function newestIn(dir, depth = 0) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  let max = null;
  for (const entry of entries) {
    const path = join(dir, entry.name);
    let t = null;
    if (entry.isDirectory()) {
      if (depth < MAX_DEPTH) t = newestIn(path, depth + 1);
    } else if (entry.isFile()) {
      t = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null;
    }
    if (t != null && (max == null || t > max)) max = t;
  }
  return max;
}

export function newestActivity(rootsById, home) {
  const out = {};
  for (const [id, roots] of Object.entries(rootsById ?? {})) {
    const times = (Array.isArray(roots) ? roots : [])
      .map((root) => newestIn(expandHome(String(root), home)))
      .filter((t) => t != null);
    out[id] = times.length ? Math.floor(Math.max(...times) / 1000) : null;
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [home, raw] = process.argv.slice(2);
  process.stdout.write(`${JSON.stringify(newestActivity(JSON.parse(raw ?? "{}"), home))}\n`);
}
