#!/usr/bin/env node
// WebDAV multi-machine sync for CC Switch token usage tables ONLY
// (proxy_request_logs and usage_daily_rollups). Never touches providers,
// API keys, MCP servers, or conversation prompts.
import { access, chmod, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const CALL_COLS = [
  "request_id", "provider_id", "app_type", "model", "request_model", "pricing_model",
  "input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens",
  "input_cost_usd", "output_cost_usd", "cache_read_cost_usd", "cache_creation_cost_usd",
  "total_cost_usd", "latency_ms", "first_token_ms", "duration_ms", "status_code",
  "error_message", "session_id", "provider_type", "is_streaming", "cost_multiplier",
  "created_at", "data_source", "input_token_semantics",
];

const ROLLUP_COLS = [
  "date", "app_type", "provider_id", "model", "request_model", "pricing_model",
  "request_count", "success_count", "input_tokens", "output_tokens",
  "cache_read_tokens", "cache_creation_tokens", "total_cost_usd",
  "avg_latency_ms", "input_token_semantics",
];

export function sanitizeMachine(name) {
  return String(name || os.hostname())
    .replace(/\.local$/i, "")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64) || "machine";
}

function defaultConfig() {
  return {
    enabled: false,
    url: "",
    username: "",
    password: "",
    machine: sanitizeMachine(os.hostname()),
  };
}

function configPath(home) {
  return path.join(home, ".cc-switch", "usage-sync.json");
}

function dbPath(home) {
  return path.join(home, ".cc-switch", "cc-switch.db");
}

export async function readSyncConfig(home = os.homedir()) {
  const base = defaultConfig();
  try {
    const raw = JSON.parse(await readFile(configPath(home), "utf8"));
    return {
      enabled: raw?.enabled === true,
      url: typeof raw?.url === "string" ? raw.url.trim().replace(/\/+$/, "") : "",
      username: typeof raw?.username === "string" ? raw.username.trim() : "",
      password: typeof raw?.password === "string" ? raw.password : "",
      machine: sanitizeMachine(raw?.machine || base.machine),
    };
  } catch {
    return base;
  }
}

export async function writeSyncConfig(cfg, home = os.homedir()) {
  const clean = {
    enabled: cfg?.enabled === true,
    url: typeof cfg?.url === "string" ? cfg.url.trim().replace(/\/+$/, "") : "",
    username: typeof cfg?.username === "string" ? cfg.username.trim() : "",
    password: typeof cfg?.password === "string" ? cfg.password : "",
    machine: sanitizeMachine(cfg?.machine),
  };
  const p = configPath(home);
  await mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(clean, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, p);
  try {
    await chmod(p, 0o600);
  } catch {
    // Best-effort on non-POSIX filesystems.
  }
  return clean;
}

export function exportNativeUsage(dbFile) {
  const conn = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const calls = conn
      .prepare(`SELECT ${CALL_COLS.join(", ")} FROM proxy_request_logs WHERE request_id NOT LIKE 'sync:%'`)
      .all();
    const rollups = conn
      .prepare(`SELECT ${ROLLUP_COLS.join(", ")} FROM usage_daily_rollups WHERE provider_id NOT LIKE 'sync:%'`)
      .all();
    return { calls, rollups };
  } finally {
    conn.close();
  }
}

export function mergeRemoteUsage(dbFile, remoteMachine, payload) {
  const machine = sanitizeMachine(remoteMachine);
  const calls = Array.isArray(payload?.calls) ? payload.calls : [];
  const rollups = Array.isArray(payload?.rollups) ? payload.rollups : [];
  const conn = new DatabaseSync(dbFile);
  let insertedCalls = 0;
  let mergedRollups = 0;
  try {
    conn.exec("PRAGMA busy_timeout = 5000;");
    const callPlaceholders = CALL_COLS.map(() => "?").join(", ");
    const insertCall = conn.prepare(
      `INSERT OR IGNORE INTO proxy_request_logs (${CALL_COLS.join(", ")}) VALUES (${callPlaceholders})`,
    );
    const rollupPlaceholders = ROLLUP_COLS.map(() => "?").join(", ");
    const upsertRollup = conn.prepare(
      `INSERT OR REPLACE INTO usage_daily_rollups (${ROLLUP_COLS.join(", ")}) VALUES (${rollupPlaceholders})`,
    );

    conn.exec("BEGIN IMMEDIATE;");
    try {
      for (const c of calls) {
        if (!c?.request_id || String(c.request_id).startsWith("sync:")) continue;
        const row = {
          ...c,
          request_id: `sync:${machine}:${c.request_id}`,
          session_id: c.session_id ? `${machine}:${c.session_id}` : `${machine}:ccswitch-proxy`,
        };
        const res = insertCall.run(...CALL_COLS.map((k) => (row[k] === undefined ? null : row[k])));
        if (res.changes > 0) insertedCalls += 1;
      }
      for (const r of rollups) {
        if (!r?.date || !r?.provider_id || String(r.provider_id).startsWith("sync:")) continue;
        const row = {
          ...r,
          provider_id: `sync:${machine}:${r.provider_id}`,
        };
        upsertRollup.run(...ROLLUP_COLS.map((k) => (row[k] === undefined ? null : row[k])));
        mergedRollups += 1;
      }
      conn.exec("COMMIT;");
    } catch (err) {
      conn.exec("ROLLBACK;");
      throw err;
    }
  } finally {
    conn.close();
  }
  return { insertedCalls, mergedRollups };
}

function authHeader(cfg) {
  if (!cfg.username && !cfg.password) return {};
  const token = Buffer.from(`${cfg.username}:${cfg.password}`).toString("base64");
  return { authorization: `Basic ${token}` };
}

async function ensureRemoteDir(baseUrl, headers) {
  const parsed = new URL(`${baseUrl}/`);
  const segs = parsed.pathname.split("/").filter(Boolean);
  let current = `${parsed.origin}`;
  for (const seg of segs) {
    current = `${current}/${seg}`;
    const res = await fetch(`${current}/`, { method: "MKCOL", headers });
    // 201 Created, 405 Method Not Allowed (already exists), 301/409/200 are acceptable.
    if (![200, 201, 204, 301, 302, 405, 409].includes(res.status)) {
      if (res.status === 401 || res.status === 403) {
        throw new Error(`WebDAV auth failed (${res.status})`);
      }
    }
  }
}

export function parsePropfindFiles(xmlText) {
  const files = new Set();
  const re = /<[^:>]*:?href[^>]*>([^<]+)<\/[^:>]*:?href>/gi;
  let match;
  while ((match = re.exec(xmlText)) !== null) {
    const rawHref = match[1].trim();
    let pathname = rawHref;
    try {
      pathname = new URL(rawHref, "http://placeholder").pathname;
    } catch {
      // Keep raw pathname.
    }
    const base = decodeURIComponent(pathname.split("/").filter(Boolean).pop() || "");
    if (base.endsWith(".json.gz")) files.add(base);
  }
  return [...files].sort();
}

export async function runWebdavSync(home = os.homedir(), options = {}) {
  const cfg = await readSyncConfig(home);
  if (!options.force && !cfg.enabled) {
    return { ok: true, skipped: true, reason: "disabled" };
  }
  if (!cfg.url) {
    return { ok: false, error: "WebDAV URL is not configured." };
  }
  const db = dbPath(home);
  try {
    await access(db);
  } catch {
    return { ok: false, error: `CC Switch database not found at ${db}` };
  }

  const headers = authHeader(cfg);
  const machine = sanitizeMachine(cfg.machine);
  const baseUrl = cfg.url.replace(/\/+$/, "");

  await ensureRemoteDir(baseUrl, headers);

  // 1. Push local native usage rows.
  const native = exportNativeUsage(db);
  const payload = {
    version: 1,
    machine,
    updatedAt: Date.now(),
    calls: native.calls,
    rollups: native.rollups,
  };
  const gz = gzipSync(Buffer.from(JSON.stringify(payload)));
  const uploadUrl = `${baseUrl}/${encodeURIComponent(`${machine}.json.gz`)}`;
  const putRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/gzip" },
    body: gz,
  });
  if (!putRes.ok) {
    throw new Error(`Upload failed (${putRes.status}): ${(await putRes.text()).slice(0, 120)}`);
  }

  // 2. Discover remote machine files via PROPFIND.
  const listRes = await fetch(`${baseUrl}/`, {
    method: "PROPFIND",
    headers: { ...headers, depth: "1" },
  });
  if (!listRes.ok && listRes.status !== 207) {
    throw new Error(`List failed (${listRes.status}): ${(await listRes.text()).slice(0, 120)}`);
  }
  const files = parsePropfindFiles(await listRes.text());
  const selfFile = `${machine}.json.gz`;

  // 3. Pull and idempotently merge every other machine into local cc-switch.db.
  const remotes = [];
  let totalInsertedCalls = 0;
  let totalMergedRollups = 0;
  for (const file of files) {
    if (file === selfFile) continue;
    const remoteMachine = sanitizeMachine(file.slice(0, -".json.gz".length));
    const getRes = await fetch(`${baseUrl}/${encodeURIComponent(file)}`, { method: "GET", headers });
    if (!getRes.ok) continue;
    const buf = Buffer.from(await getRes.arrayBuffer());
    const jsonText = file.endsWith(".gz") ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
    const remotePayload = JSON.parse(jsonText);
    const merged = mergeRemoteUsage(db, remotePayload?.machine || remoteMachine, remotePayload);
    totalInsertedCalls += merged.insertedCalls;
    totalMergedRollups += merged.mergedRollups;
    remotes.push(remoteMachine);
  }

  return {
    ok: true,
    machine,
    syncedAt: Date.now(),
    pushedCalls: native.calls.length,
    pushedRollups: native.rollups.length,
    pushedBytes: gz.length,
    machines: [machine, ...remotes],
    insertedCalls: totalInsertedCalls,
    mergedRollups: totalMergedRollups,
  };
}

async function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return (await realpath(entry)) === (await realpath(fileURLToPath(import.meta.url)));
  } catch {
    return false;
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  let home = os.homedir();
  let force = false;
  let configJson = null;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--home" && rest[i + 1]) {
      home = rest[i + 1];
      i += 1;
    } else if (rest[i] === "--force") {
      force = true;
    } else if (rest[i] === "--config" && rest[i + 1]) {
      configJson = rest[i + 1];
      i += 1;
    }
  }

  if (cmd === "read-config") {
    const cfg = await readSyncConfig(home);
    process.stdout.write(`${JSON.stringify(cfg)}\n`);
    return;
  }
  if (cmd === "write-config") {
    const parsed = JSON.parse(configJson || "{}");
    const saved = await writeSyncConfig(parsed, home);
    process.stdout.write(`${JSON.stringify(saved)}\n`);
    return;
  }
  if (cmd === "sync") {
    const result = await runWebdavSync(home, { force });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  throw new Error(`Unknown command: ${cmd || "(none)"}`);
}

if (await isMain()) {
  main().catch((err) => {
    process.stdout.write(`${JSON.stringify({ ok: false, error: err?.message || String(err) })}\n`);
    process.exitCode = 1;
  });
}
