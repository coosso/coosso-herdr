// Pure Node runtime resolution for Insights. No host or Node built-in imports:
// runs under both QuickJS (Herdr mod UI) and Node (tests).

export const DEFAULT_NODE = "node";
export const MIN_NODE_MAJOR = 22;
export const MIN_NODE_MINOR = 15;

export function parseNodeVersion(text) {
  const match = /v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text ?? "").trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3] ?? 0),
  };
}

export function isSupportedNodeVersion(text) {
  const parsed = typeof text === "string" ? parseNodeVersion(text) : text;
  if (!parsed) return false;
  return parsed.major > MIN_NODE_MAJOR
    || (parsed.major === MIN_NODE_MAJOR && parsed.minor >= MIN_NODE_MINOR);
}

export function compareNodeVersionNamesDesc(left, right) {
  const a = parseNodeVersion(left);
  const b = parseNodeVersion(right);
  if (a && b) {
    return (b.major - a.major) || (b.minor - a.minor) || (b.patch - a.patch) || right.localeCompare(left);
  }
  if (a) return -1;
  if (b) return 1;
  return right.localeCompare(left);
}

/**
 * Parses mods/usage-monitor/runtime.json. Returns null when the file is absent
 * (signaling that the caller may auto-detect a supported Node binary).
 */
export function parseRuntimeNode(raw) {
  if (raw === null || raw === undefined) return null;
  let config;
  try {
    config = JSON.parse(raw);
  } catch (error) {
    const detail = String((error && error.message) ? error.message : error).replace(/\s+/g, " ").trim();
    throw new Error(`runtime.json is not valid JSON: ${detail}`, { cause: error });
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("runtime.json must contain one JSON object with a node string.");
  }
  if (typeof config.node !== "string") {
    throw new Error("runtime.json must contain a node string.");
  }
  const node = config.node.trim();
  if (!node) throw new Error("runtime.json node must not be empty.");
  if (/[\u0000-\u001f\u007f]/.test(config.node)) {
    throw new Error("runtime.json node must not contain NUL or control characters.");
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(node) && !/^[a-z]:[\\/]/i.test(node)) {
    throw new Error("runtime.json node must be a Node executable path, not a URL.");
  }
  return node;
}

export function staticNodeCandidates(homeDir) {
  const cleanHome = typeof homeDir === "string" ? homeDir.replace(/[\\/]+$/, "") : "";
  const isWin = /^[a-z]:[\\/]/i.test(cleanHome);
  if (isWin) {
    const h = cleanHome.replace(/\\/g, "/");
    return [
      "C:/Program Files/nodejs/node.exe",
      "C:/Program Files (x86)/nodejs/node.exe",
      `${h}/.volta/bin/node.exe`,
      `${h}/scoop/shims/node.exe`,
      `${h}/AppData/Local/Volta/bin/node.exe`,
      `${h}/AppData/Local/Programs/nodejs/node.exe`,
    ];
  }
  const list = [
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/opt/local/bin/node",
    "/nix/var/nix/profiles/default/bin/node",
    "/usr/bin/node",
  ];
  if (cleanHome) {
    list.push(
      `${cleanHome}/.volta/bin/node`,
      `${cleanHome}/.fnm/current/bin/node`,
      `${cleanHome}/.local/share/fnm/aliases/default/bin/node`,
      `${cleanHome}/Library/Application Support/fnm/aliases/default/bin/node`,
      `${cleanHome}/.local/share/mise/shims/node`,
      `${cleanHome}/.mise/shims/node`,
      `${cleanHome}/.asdf/shims/node`,
      `${cleanHome}/.nodenv/shims/node`,
      `${cleanHome}/.proto/shims/node`,
      `${cleanHome}/n/bin/node`,
      `${cleanHome}/.nix-profile/bin/node`,
    );
  }
  return list;
}

export function versionedNodeDirs(homeDir) {
  const cleanHome = typeof homeDir === "string" ? homeDir.replace(/\/+$/, "") : "";
  const dirs = [];
  if (cleanHome) {
    dirs.push(
      { dir: `${cleanHome}/.nvm/versions/node`, suffix: "bin/node" },
      { dir: `${cleanHome}/.fnm/node-versions`, suffix: "installation/bin/node" },
      { dir: `${cleanHome}/Library/Application Support/fnm/node-versions`, suffix: "installation/bin/node" },
      { dir: `${cleanHome}/.local/share/fnm/node-versions`, suffix: "installation/bin/node" },
      { dir: `${cleanHome}/.local/share/mise/installs/node`, suffix: "bin/node" },
      { dir: `${cleanHome}/.asdf/installs/nodejs`, suffix: "bin/node" },
      { dir: `${cleanHome}/.volta/tools/image/node`, suffix: "bin/node" },
      { dir: `${cleanHome}/.nodenv/versions`, suffix: "bin/node" },
      { dir: `${cleanHome}/.proto/tools/node`, suffix: "bin/node" },
      { dir: `${cleanHome}/n/versions/node`, suffix: "bin/node" },
    );
  }
  dirs.push(
    { dir: "/usr/local/n/versions/node", suffix: "bin/node" },
    {
      dir: "/opt/homebrew/opt",
      suffix: "bin/node",
      filter: (name) => /^node(@\d+)?$/.test(name),
    },
    {
      dir: "/usr/local/opt",
      suffix: "bin/node",
      filter: (name) => /^node(@\d+)?$/.test(name),
    },
  );
  return dirs;
}

async function probeNode(binary, exec) {
  try {
    const result = await exec(binary, ["--version"], { timeout: 3000 });
    if (result && result.code === 0) {
      const version = String(result.stdout ?? "").trim();
      const parsed = parseNodeVersion(version);
      if (parsed) return { binary, version, parsed, supported: isSupportedNodeVersion(parsed) };
    }
  } catch {
    // Candidate not executable or not present.
  }
  return null;
}

/**
 * Finds a supported Node (>=22.15) executable without invoking a shell.
 * Prefers `node` on PATH, then scans common version managers (nvm, fnm, mise,
 * asdf, volta) and standard Homebrew/system paths.
 */
export async function detectNodeBinary({ homeDir, readdir, exists, exec }) {
  let newestUnsupported = null;
  const noteUnsupported = (probe) => {
    if (!probe) return;
    if (!newestUnsupported) {
      newestUnsupported = probe;
      return;
    }
    const a = probe.parsed;
    const b = newestUnsupported.parsed;
    if (a.major > b.major || (a.major === b.major && (a.minor > b.minor || (a.minor === b.minor && a.patch > b.patch)))) {
      newestUnsupported = probe;
    }
  };

  const defaultProbe = await probeNode(DEFAULT_NODE, exec);
  if (defaultProbe && defaultProbe.supported) return DEFAULT_NODE;
  noteUnsupported(defaultProbe);

  const candidates = [];
  const seen = new Set([DEFAULT_NODE]);
  const pushCandidate = (candidate) => {
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      candidates.push(candidate);
    }
  };

  if (typeof readdir === "function") {
    for (const spec of versionedNodeDirs(homeDir)) {
      let entries;
      try {
        entries = await readdir(spec.dir);
      } catch {
        continue;
      }
      if (!Array.isArray(entries)) continue;
      const names = entries
        .map((entry) => (typeof entry === "string" ? entry : entry?.name))
        .filter((name) => typeof name === "string" && (!spec.filter || spec.filter(name)))
        .sort(compareNodeVersionNamesDesc);
      for (const name of names) {
        pushCandidate(`${spec.dir}/${name}/${spec.suffix}`);
      }
    }
  }

  for (const candidate of staticNodeCandidates(homeDir)) {
    pushCandidate(candidate);
  }

  for (const candidate of candidates) {
    if (typeof exists === "function") {
      try {
        if (!(await exists(candidate))) continue;
      } catch {
        continue;
      }
    }
    const probe = await probeNode(candidate, exec);
    if (probe && probe.supported) return candidate;
    noteUnsupported(probe);
  }

  if (newestUnsupported) {
    throw new Error(
      `Found Node ${newestUnsupported.version} (${newestUnsupported.binary}), but Usage Monitor requires Node >=${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}. Install a newer Node or set "node" in mods/usage-monitor/runtime.json.`,
    );
  }
  return DEFAULT_NODE;
}
