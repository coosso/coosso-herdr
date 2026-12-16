#!/usr/bin/env node
// Unified CLI for Herdr's standalone usage ledger & v2 WebDAV monthly shard sync.
import { access, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAccountResolver, loadCurrentAccountResolver } from "./account-resolver.mjs";
import { bridgeCcSwitchLogs, ccSwitchDbPath, migrateCcSwitchRollupsOnce } from "./ccswitch-bridge.mjs";
import { DEFAULT_NATIVE_SOURCES, ingestNativeLogs } from "./native-ingest.mjs";
import { recordLiveLimitReport, recordLiveLimitStates } from "./quota-store.mjs";
import {
  createQuotaWriter,
  defaultDataDir,
  ensureLocalMachine,
  listMachines,
  openLedger,
} from "./schema.mjs";
import { syncSharedSettings } from "./shared-settings.mjs";
import { readSyncConfig, runConfiguredWebdavSync, syncManualQuotaMarks, writeSyncConfig } from "./sync.mjs";
import { applyTimeZone, syncTimeZoneSetting, timeZoneInfo, writeTimeZoneSetting } from "./time-zone.mjs";
import { createWebdavTransport } from "./transport.mjs";

function expandHomePath(raw, home) {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(home, value.slice(2));
  return value;
}

async function resolveCcSwitchSource(sources, home) {
  const entry = Array.isArray(sources)
    ? sources.find((s) => s && (s.adapter === "ccswitch" || s.id === "ccswitch"))
    : null;
  if (!entry) return { enabled: true, dbFile: ccSwitchDbPath(home) };
  if (entry.enabled === false) return { enabled: false, dbFile: null };
  const roots = Array.isArray(entry.roots) ? entry.roots : [];
  if (roots.length === 0) return { enabled: true, dbFile: ccSwitchDbPath(home) };
  let fallback = null;
  for (const raw of roots) {
    const expanded = expandHomePath(raw, home);
    if (!expanded) continue;
    let candidate = expanded;
    try {
      const info = await stat(expanded);
      if (info.isDirectory()) candidate = path.join(expanded, "cc-switch.db");
    } catch {
      // Path may not exist yet; keep as configured.
    }
    if (!fallback) fallback = candidate;
    try {
      await access(candidate);
      return { enabled: true, dbFile: candidate };
    } catch {
      // Try next configured root.
    }
  }
  return { enabled: true, dbFile: fallback ?? ccSwitchDbPath(home) };
}

/**
 * Runs a full local ingestion pass into ledger.db:
 * 1. One-time sealed historical rollup migration + pricing sync from CC Switch (read-only).
 * 2. Incremental native log ingestion (Claude, Codex, Antigravity, Pi, DSH, Copilot, OpenCode).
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
  const ccCfg = await resolveCcSwitchSource(sources, home);
  const rollups = ccCfg.enabled
    ? await migrateCcSwitchRollupsOnce(db, { home, machineId: local.machineId, dbFile: ccCfg.dbFile })
    : { available: false, migrated: false, disabled: true, rollupsImported: 0, pricingSynced: 0 };
  const native = await ingestNativeLogs(db, { home, machineId: local.machineId, sources, budgetMs });
  const bridge = ccCfg.enabled
    ? await bridgeCcSwitchLogs(db, { home, machineId: local.machineId, dbFile: ccCfg.dbFile, force: forceBridge })
    : { available: false, skipped: true, disabled: true, inserted: 0, merged: 0, pricingSynced: 0 };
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
  let zone = null;
  let payloadJson = null;

  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--home" && rest[i + 1]) {
      home = rest[i + 1];
      i += 1;
    } else if (rest[i] === "--data-dir" && rest[i + 1]) {
      dataDir = rest[i + 1];
      i += 1;
    } else if (rest[i] === "--force") {
      force = true;
    } else if (rest[i] === "--zone" && rest[i + 1] !== undefined) {
      zone = rest[i + 1];
      i += 1;
    } else if (rest[i] === "--config" && rest[i + 1]) {
      configJson = rest[i + 1];
      i += 1;
    } else if (rest[i] === "--payload" && rest[i + 1]) {
      payloadJson = rest[i + 1];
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
    if (result?.timeZone) result.zone = timeZoneInfo(applyTimeZone(resolvedDataDir));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  if (cmd === "set-time-zone") {
    // "" follows the system clock. Shared right away when WebDAV is set up;
    // the regular sync retries otherwise.
    const setting = writeTimeZoneSetting(resolvedDataDir, { timeZone: zone ?? "" });
    let shared = false;
    try {
      const cfg = await readSyncConfig({ dataDir: resolvedDataDir, home });
      if (cfg.enabled && cfg.url) {
        const transport = createWebdavTransport({ url: cfg.url, username: cfg.username, password: cfg.password });
        await syncTimeZoneSetting(transport, resolvedDataDir);
        shared = true;
      }
    } catch {
      shared = false;
    }
    applyTimeZone(resolvedDataDir);
    process.stdout.write(`${JSON.stringify({ ok: true, shared, zone: timeZoneInfo(setting) })}\n`);
    return;
  }

  if (cmd === "time-zone") {
    const setting = applyTimeZone(resolvedDataDir);
    process.stdout.write(`${JSON.stringify({ ok: true, zone: timeZoneInfo(setting) })}\n`);
    return;
  }

  if (cmd === "record-quota") {
    const parsed = JSON.parse(payloadJson || "{}");
    const resolver = await loadCurrentAccountResolver(home);
    const db = openLedger(ledgerFile);
    try {
      const local = ensureLocalMachine(db);
      let recorded = 0;
      if (parsed?.providerId && parsed?.report) {
        recorded = recordLiveLimitReport(db, {
          providerId: parsed.providerId,
          report: parsed.report,
          machineId: local.machineId,
          source: "live",
          resolver,
        });
      } else if (parsed?.states && typeof parsed.states === "object") {
        recorded = recordLiveLimitStates(db, parsed.states, local.machineId, resolver);
      }
      process.stdout.write(`${JSON.stringify({ ok: true, recorded })}\n`);
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === "mark-exhausted") {
    const parsed = JSON.parse(payloadJson || "{}");
    const db = openLedger(ledgerFile);
    try {
      const local = ensureLocalMachine(db);
      const writer = createQuotaWriter(db);
      const res = writer.setManualExhausted({
        accountId: parsed.accountId,
        harness: parsed.harness,
        poolId: parsed.poolId || "default",
        windowKind: parsed.windowKind || "7d",
        resetsAtMs: parsed.resetsAtMs,
        exhausted: parsed.exhausted !== false,
        machineId: local.machineId,
      });
      let shared = false;
      try {
        const cfg = await readSyncConfig({ dataDir: resolvedDataDir, home });
        if (cfg.enabled && cfg.url) {
          const resolver = await loadAccountResolver(home).catch(() => null);
          const transport = createWebdavTransport({
            url: cfg.url,
            username: cfg.username,
            password: cfg.password,
            retries: 0,
          });
          await syncManualQuotaMarks(db, transport, { resolver });
          shared = true;
        }
      } catch {
        shared = false;
      }
      process.stdout.write(`${JSON.stringify({ ok: true, shared, ...res })}\n`);
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === "sync-settings") {
    let shared = false;
    let res = null;
    try {
      const cfg = await readSyncConfig({ dataDir: resolvedDataDir, home });
      if (cfg.enabled && cfg.url) {
        const transport = createWebdavTransport({
          url: cfg.url,
          username: cfg.username,
          password: cfg.password,
          retries: 0,
        });
        res = await syncSharedSettings(transport, resolvedDataDir);
        shared = true;
      }
    } catch {
      shared = false;
    }
    process.stdout.write(`${JSON.stringify({ ok: true, shared, ...(res ?? {}) })}\n`);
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
      const quotas = db.prepare("SELECT COUNT(*) AS count FROM quota_snapshots").get();
      const manualMarks = db.prepare("SELECT COUNT(*) AS count FROM manual_quota_marks WHERE exhausted = 1").get();
      const shards = db.prepare("SELECT machine_id, shard_key, direction, event_count, synced_ms FROM sync_shards ORDER BY machine_id, shard_key").all();
      process.stdout.write(`${JSON.stringify({ ok: true, ledgerFile, machines, counts, rollups: rollups.count, quotas: quotas.count, manualMarks: manualMarks.count, shards })}\n`);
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
