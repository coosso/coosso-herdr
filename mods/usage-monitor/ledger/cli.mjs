#!/usr/bin/env node
// Unified CLI for Herdr's standalone usage ledger & v2 WebDAV monthly shard sync.
import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeCcSwitchLogs, migrateCcSwitchRollupsOnce } from "./ccswitch-bridge.mjs";
import { DEFAULT_NATIVE_SOURCES, ingestNativeLogs } from "./native-ingest.mjs";
import {
  defaultDataDir,
  ensureLocalMachine,
  listMachines,
  openLedger,
} from "./schema.mjs";
import { readSyncConfig, runConfiguredWebdavSync, writeSyncConfig } from "./sync.mjs";

/**
 * Runs a full local ingestion pass into ledger.db:
 * 1. One-time sealed historical rollup migration + pricing sync from CC Switch (read-only).
 * 2. Incremental native log ingestion (Claude, Codex, Antigravity, Pi, OpenCode).
 * 3. Incremental read-only CC Switch proxy/pruned-transcript backfill & cost enrichment.
 */
export async function refreshLocalLedger(db, {
  home = os.homedir(),
  displayName = null,
  machineId = null,
  sources = DEFAULT_NATIVE_SOURCES,
  budgetMs = 15_000,
  forceBridge = false,
} = {}) {
  const local = ensureLocalMachine(db, { machineId, displayName });
  const rollups = await migrateCcSwitchRollupsOnce(db, { home, machineId: local.machineId });
  const native = await ingestNativeLogs(db, { home, machineId: local.machineId, sources, budgetMs });
  const bridge = await bridgeCcSwitchLogs(db, { home, machineId: local.machineId, force: forceBridge });
  return { local, rollups, native, bridge };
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
  let dataDir = null;
  let force = false;
  let configJson = null;

  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--home" && rest[i + 1]) {
      home = rest[i + 1];
      i += 1;
    } else if (rest[i] === "--data-dir" && rest[i + 1]) {
      dataDir = rest[i + 1];
      i += 1;
    } else if (rest[i] === "--force") {
      force = true;
    } else if (rest[i] === "--config" && rest[i + 1]) {
      configJson = rest[i + 1];
      i += 1;
    }
  }

  const resolvedDataDir = dataDir ? path.resolve(dataDir) : defaultDataDir(home);
  const ledgerFile = path.join(resolvedDataDir, "ledger.db");

  if (cmd === "read-config") {
    const cfg = await readSyncConfig({ dataDir: resolvedDataDir, home });
    const db = openLedger(ledgerFile);
    try {
      const local = ensureLocalMachine(db, { machineId: cfg.machineId, displayName: cfg.machine });
      process.stdout.write(`${JSON.stringify({ ...cfg, machineId: local.machineId, machine: local.displayName })}\n`);
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === "write-config") {
    const parsed = JSON.parse(configJson || "{}");
    const db = openLedger(ledgerFile);
    let saved;
    try {
      const local = ensureLocalMachine(db, { machineId: parsed.machineId, displayName: parsed.machine });
      saved = await writeSyncConfig({ ...parsed, machineId: local.machineId, machine: local.displayName }, { dataDir: resolvedDataDir });
    } finally {
      db.close();
    }
    process.stdout.write(`${JSON.stringify(saved)}\n`);
    return;
  }

  if (cmd === "ingest") {
    const cfg = await readSyncConfig({ dataDir: resolvedDataDir, home });
    const db = openLedger(ledgerFile);
    try {
      const res = await refreshLocalLedger(db, {
        home,
        machineId: cfg.machineId,
        displayName: cfg.machine,
        forceBridge: force,
      });
      process.stdout.write(`${JSON.stringify({ ok: true, ...res })}\n`);
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === "sync") {
    const cfg = await readSyncConfig({ dataDir: resolvedDataDir, home });
    if (!force && !cfg.enabled) {
      process.stdout.write(`${JSON.stringify({ ok: true, skipped: true, reason: "disabled" })}\n`);
      return;
    }
    // Always ingest latest local activity before pushing so shards are up to date.
    const db = openLedger(ledgerFile);
    try {
      await refreshLocalLedger(db, {
        home,
        machineId: cfg.machineId,
        displayName: cfg.machine,
        budgetMs: 10_000,
      });
    } finally {
      db.close();
    }
    const result = await runConfiguredWebdavSync({ dataDir: resolvedDataDir, home, ledgerPath: ledgerFile, force });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  if (cmd === "status") {
    const db = openLedger(ledgerFile);
    try {
      const machines = listMachines(db);
      const counts = db.prepare(`
        SELECT machine_id, COUNT(*) AS events,
               SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS tokens,
               ROUND(SUM(cost_usd), 2) AS cost_usd
        FROM usage_events
        GROUP BY machine_id
      `).all();
      const rollups = db.prepare("SELECT COUNT(*) AS count FROM usage_rollups").get();
      const shards = db.prepare("SELECT machine_id, shard_key, direction, event_count, synced_ms FROM sync_shards ORDER BY machine_id, shard_key").all();
      process.stdout.write(`${JSON.stringify({ ok: true, ledgerFile, machines, counts, rollups: rollups.count, shards })}\n`);
    } finally {
      db.close();
    }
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
