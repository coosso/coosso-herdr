// Pluggable remote storage transports for immutable monthly shard sync.
// Sync logic depends only on 4 primitives: ensureDir, listDir, getBuffer, putBuffer.
// WebDAV is the primary remote transport; Folder transport supports local/cloud
// synced directories and deterministic offline tests.
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

function encodeRelPath(relPath) {
  return String(relPath ?? "")
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function normalizePathname(p) {
  return String(p ?? "").replace(/\/+$/, "") || "/";
}

/**
 * Parses a WebDAV PROPFIND (Depth: 1) XML response into immediate child entries
 * `{ name, isDir }`, excluding the queried directory itself.
 */
export function parsePropfindEntries(xmlText, basePathname = "") {
  const normalizedBase = normalizePathname(decodeURIComponent(basePathname || ""));
  const entries = new Map();
  const responseRe = /<[^:>]*:?response\b[^>]*>([\s\S]*?)<\/[^:>]*:?response>/gi;
  let match;
  while ((match = responseRe.exec(String(xmlText ?? ""))) !== null) {
    const block = match[1];
    const hrefMatch = /<[^:>]*:?href[^>]*>([^<]+)<\/[^:>]*:?href>/i.exec(block);
    if (!hrefMatch) continue;
    const rawHref = hrefMatch[1].trim();
    let pathname = rawHref;
    try {
      pathname = new URL(rawHref, "http://placeholder").pathname;
    } catch {
      // Keep raw pathname.
    }
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      decoded = pathname;
    }
    const cleanPath = normalizePathname(decoded);
    if (normalizedBase !== "/" && cleanPath === normalizedBase) continue;
    const parts = cleanPath.split("/").filter(Boolean);
    if (parts.length === 0) continue;
    const name = parts[parts.length - 1];
    const isDir = /<[^:>]*:?collection\b/i.test(block) || rawHref.endsWith("/");
    // Skip self when basePathname was not supplied and href ended with slash matching root.
    if (!normalizedBase || cleanPath.startsWith(`${normalizedBase}/`) || normalizedBase === "/") {
      const existing = entries.get(name);
      if (!existing || isDir) entries.set(name, { name, isDir });
    }
  }
  return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Backward-compatible helper returning sorted `.json.gz` filenames from PROPFIND XML. */
export function parsePropfindFiles(xmlText) {
  return parsePropfindEntries(xmlText)
    .filter((e) => !e.isDir && e.name.endsWith(".json.gz"))
    .map((e) => e.name)
    .sort();
}

function basicAuthHeader(username, password) {
  if (!username && !password) return {};
  const token = Buffer.from(`${username ?? ""}:${password ?? ""}`).toString("base64");
  return { authorization: `Basic ${token}` };
}

export function createWebdavTransport({
  url,
  username = "",
  password = "",
  fetchImpl = globalThis.fetch,
  retries = 2,
  retryDelayMs = 400,
} = {}) {
  const baseUrl = String(url ?? "").trim().replace(/\/+$/, "");
  if (!baseUrl) throw new Error("WebDAV URL is required.");
  const parsedBase = new URL(`${baseUrl}/`);
  const headers = basicAuthHeader(username, password);
  const ensuredDirs = new Set();

  async function requestWithRetry(targetUrl, init) {
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const res = await fetchImpl(targetUrl, init);
        if (res.status < 500 || attempt === retries) return res;
      } catch (err) {
        lastError = err;
        if (attempt === retries) throw err;
      }
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
      }
    }
    throw lastError ?? new Error("WebDAV request failed");
  }

  function fullUrl(relPath, trailingSlash = false) {
    const encoded = encodeRelPath(relPath);
    const joined = encoded ? `${baseUrl}/${encoded}` : baseUrl;
    return trailingSlash ? `${joined}/` : joined;
  }

  async function ensureDir(relPath = "") {
    const segs = [
      ...parsedBase.pathname.split("/").filter(Boolean).map((s) => decodeURIComponent(s)),
      ...String(relPath ?? "").split("/").filter(Boolean),
    ];
    let current = parsedBase.origin;
    for (const seg of segs) {
      current = `${current}/${encodeURIComponent(seg)}`;
      if (ensuredDirs.has(current)) continue;
      const res = await requestWithRetry(`${current}/`, { method: "MKCOL", headers });
      if (res.status === 401 || res.status === 403) {
        throw new Error(`WebDAV auth failed (${res.status})`);
      }
      if (![200, 201, 204, 301, 302, 405, 409].includes(res.status)) {
        const body = await res.text().catch(() => "");
        throw new Error(`WebDAV MKCOL failed (${res.status}): ${body.slice(0, 120)}`);
      }
      ensuredDirs.add(current);
    }
  }

  async function listDir(relPath = "") {
    const target = fullUrl(relPath, true);
    const res = await requestWithRetry(target, {
      method: "PROPFIND",
      headers: { ...headers, depth: "1" },
    });
    if (res.status === 404) return [];
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV auth failed (${res.status})`);
    }
    if (!res.ok && res.status !== 207) {
      const body = await res.text().catch(() => "");
      throw new Error(`WebDAV list failed (${res.status}): ${body.slice(0, 120)}`);
    }
    const basePathname = new URL(target).pathname;
    return parsePropfindEntries(await res.text(), basePathname);
  }

  async function getBuffer(relPath) {
    const res = await requestWithRetry(fullUrl(relPath, false), { method: "GET", headers });
    if (res.status === 404) return null;
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV auth failed (${res.status})`);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`WebDAV GET ${relPath} failed (${res.status}): ${body.slice(0, 120)}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async function putBuffer(relPath, buffer, contentType = "application/octet-stream") {
    const parent = String(relPath ?? "").split("/").filter(Boolean).slice(0, -1).join("/");
    if (parent) await ensureDir(parent);
    const res = await requestWithRetry(fullUrl(relPath, false), {
      method: "PUT",
      headers: { ...headers, "content-type": contentType },
      body: buffer,
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV auth failed (${res.status})`);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`WebDAV PUT ${relPath} failed (${res.status}): ${body.slice(0, 120)}`);
    }
  }

  return { kind: "webdav", ensureDir, listDir, getBuffer, putBuffer };
}

export function createFolderTransport(rootDir) {
  const root = path.resolve(rootDir);

  function resolveSafe(relPath) {
    const segs = String(relPath ?? "").split("/").filter(Boolean);
    for (const seg of segs) {
      if (seg === "." || seg === ".." || seg.includes("\\") || seg.includes("\u0000")) {
        throw new Error(`Invalid relative sync path: ${relPath}`);
      }
    }
    return path.join(root, ...segs);
  }

  async function ensureDir(relPath = "") {
    await mkdir(resolveSafe(relPath), { recursive: true });
  }

  async function listDir(relPath = "") {
    try {
      const entries = await readdir(resolveSafe(relPath), { withFileTypes: true });
      return entries
        .filter((e) => !e.name.startsWith("."))
        .map((e) => ({ name: e.name, isDir: e.isDirectory() }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      if (err?.code === "ENOENT") return [];
      throw err;
    }
  }

  async function getBuffer(relPath) {
    try {
      return await readFile(resolveSafe(relPath));
    } catch (err) {
      if (err?.code === "ENOENT") return null;
      throw err;
    }
  }

  async function putBuffer(relPath, buffer) {
    const target = resolveSafe(relPath);
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, buffer);
    await rename(tmp, target);
  }

  return { kind: "folder", ensureDir, listDir, getBuffer, putBuffer };
}
