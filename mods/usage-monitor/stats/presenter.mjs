#!/usr/bin/env node
// Node presentation helper for Insights.
//
// QuickJS receives only a compact dashboard payload. All usage data lives in
// Herdr's standalone SQLite ledger (`ledger.db`, beside the store file),
// populated by incremental native log ingestors + an optional strict read-only
// CC Switch bridge + v2 WebDAV monthly shard sync.
import { realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PRESENTATION_VERSION,
  compactDashboard,
  deriveDashboard,
  derivePopoverSummary,
  filterRowsByMachine,
  leaderboard,
} from "./analytics.js";
import { readCommittedSnapshot } from "./collector.mjs";
import { buildDashboardHtml } from "./export-html.mjs";
import { deriveProjects, isRollupSession, projectList } from "./projects.js";
import { agentList, deriveAgents } from "./agents.js";
import { defaultConfig, migrateLoadedConfig, normalizeConfig } from "./core/config.mjs";
import { buildRemoteBundle, loadMachineRecords, publishRemoteFile } from "./core/machines.mjs";
import { loadStore, saveStore } from "./core/store.mjs";
import { withStoreLock } from "./core/util.mjs";
import { mergeSnapshots } from "./merge.mjs";
import { timeZoneStoreKey } from "./remote.mjs";
import { refreshLocalLedger } from "../ledger/cli.mjs";
import { snapshotFromLedger } from "../ledger/query.mjs";
import { ledgerPathForStore, openLedger } from "../ledger/schema.mjs";
import { readSyncConfig } from "../ledger/sync.mjs";

function usage() {
  return [
    "Usage:",
    "  presenter.mjs snapshot --store <file> --home <dir> [--options <json>]",
    "  presenter.mjs configure --store <file> --home <dir> --config <json> [--options <json>]",
    "  presenter.mjs prepare --store <file> [--options <json>]",
    "  presenter.mjs status --store <file> [--options <json>]",
    "  presenter.mjs popover --store <file> --home <dir> [--options <json>]",
    "  presenter.mjs export-html --store <file> --home <dir> --out <file> [--app-home <dir>] [--options <json>]",
    "  presenter.mjs bundle",
  ].join("\n");
}

function parseArgs(argv) {
  const command = argv[0];
  const options = {};
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    const match = /^--(store|home|config|options|out|app-home)(?:=(.*))?$/.exec(arg);
    if (!match) throw new Error(`unknown argument ${arg}`);
    const key = match[1];
    let value = match[2];
    if (value === undefined) {
      index += 1;
      value = argv[index];
      if (value === undefined) throw new Error(`--${key} needs a value`);
    }
    options[key] = value;
  }
  return { command, options };
}

function parseOptions(raw) {
  if (raw === undefined) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const invalid = new Error(`invalid --options: ${error.message}`);
    invalid.exitCode = 2;
    throw invalid;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const invalid = new Error("invalid --options: expected one JSON object");
    invalid.exitCode = 2;
    throw invalid;
  }
  return parsed;
}

function compactSnapshot(snapshot, rowCount = 0) {
  const {
    version = 1,
    generatedAt = null,
    lastScanAt = null,
    lastCompletedScanAt = null,
    savedAt = null,
    config = {},
    stats,
    sourceStats,
    scan,
    warnings = [],
    machines = [],
    remoteDisabled = [],
    remoteTimeZone = null,
    remoteWarnings = [],
  } = snapshot ?? {};
  return {
    version,
    generatedAt,
    lastScanAt,
    lastCompletedScanAt,
    savedAt,
    config,
    rowCount: Array.isArray(snapshot?.rows)
      ? snapshot.rows.length
      : Number.isFinite(Number(rowCount))
        ? Number(rowCount)
        : 0,
    stats,
    sourceStats,
    scan: scan && typeof scan === "object" ? scan : null,
    warnings: Array.isArray(warnings) ? warnings : [],
    machines: Array.isArray(machines) ? machines : [],
    remoteDisabled: Array.isArray(remoteDisabled) ? remoteDisabled : [],
    remoteTimeZone,
    remoteWarnings,
  };
}

// Remote files live beside the store: machines/<timezone>/<stem>.{rows,state}.json
// written by main.js, and remote.json {disabled: [names]} from Settings.
async function disabledMachines(dataDir, warnings) {
  let text;
  try {
    text = await readFile(path.join(dataDir, "remote.json"), "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") warnings.push(`remote.json: ${error.message}; ignored.`);
    return [];
  }
  try {
    const disabled = JSON.parse(text)?.disabled;
    return Array.isArray(disabled) ? disabled.filter((name) => typeof name === "string") : [];
  } catch {
    warnings.push("remote.json is not valid JSON; ignored.");
    return [];
  }
}

async function withMachines(snapshot, storePath) {
  const dataDir = path.dirname(storePath);
  const warnings = [];
  let records = [];
  let disabled = [];
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    disabled = await disabledMachines(dataDir, warnings);
    const loaded = await loadMachineRecords(path.join(dataDir, "machines", timeZoneStoreKey(timeZone)), { disabled });
    records = loaded.records;
    warnings.push(...loaded.warnings);
  } catch (error) {
    warnings.push(`remote machines: ${error.message}; ignored.`);
  }
  const merged = mergeSnapshots(snapshot, records);
  merged.remoteWarnings = [...merged.warnings.slice(snapshot?.warnings?.length ?? 0), ...warnings];
  merged.warnings.push(...warnings);
  merged.remoteDisabled = disabled;
  merged.remoteTimeZone = timeZone;
  return merged;
}

function presentation(command, snapshot, options, dashboard, error) {
  return {
    version: PRESENTATION_VERSION,
    kind: "insights-presentation",
    command,
    options,
    snapshot: compactSnapshot(snapshot),
    dashboard: dashboard ? compactDashboard(dashboard) : null,
    error: error ? String(error.message ?? error) : null,
  };
}

function deriveOverviewQuick(rows, includeCache) {
  const modelBoard = leaderboard(rows, null, { groupBy: "model", metric: "tokens", includeCache, limit: 5 });
  const { list: allAgents, totalValue: totalAgentTokens } = agentList(rows, includeCache, "tokens");
  const eventRows = (rows ?? []).filter((row) => !isRollupSession(row.session));
  const { list: allProjects, attributedTotal: totalProjectTokens } = projectList(eventRows, includeCache, "tokens");
  return {
    modelCount: modelBoard.totalGroups,
    totalModelTokens: modelBoard.totalTokens,
    topModels: modelBoard.entries.map((m) => ({
      name: m.name,
      provider: m.provider,
      tokens: m.tokens,
      cost: m.cost,
      requests: m.requests,
      sessions: m.sessions,
      share: m.share,
    })),
    projectCount: allProjects.length,
    totalProjectTokens,
    topProjects: allProjects.slice(0, 5).map((p) => ({
      key: p.key,
      name: p.name,
      kind: p.kind,
      agents: p.agents.slice(0, 3),
      tokens: p.tokens,
      cost: p.cost,
      requests: p.requests,
      sessions: p.sessions,
      busyMs: p.busyMs,
      lastMs: p.lastMs,
      share: p.share,
    })),
    agentCount: allAgents.length,
    totalAgentTokens,
    topAgents: allAgents.slice(0, 5).map((a) => ({
      id: a.id,
      tokens: a.tokens,
      cost: a.cost,
      requests: a.requests,
      sessions: a.sessions,
      busyMs: a.busyMs,
      share: a.share,
    })),
  };
}

function derive(snapshot, options) {
  try {
    const dashboard = deriveDashboard(snapshot, options);
    const allRows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
    const projectRows = typeof options?.projectMachine === "string" && options.projectMachine
      ? filterRowsByMachine(allRows, options.projectMachine)
      : dashboard.rows;
    const agentRows = typeof options?.agentMachine === "string" && options.agentMachine
      ? filterRowsByMachine(allRows, options.agentMachine)
      : dashboard.rows;
    dashboard.projects = deriveProjects(projectRows, {
      today: dashboard.today,
      period: options?.projectPeriod,
      metric: options?.projectMetric,
      agent: options?.projectAgent,
      selected: options?.project,
      includeCache: dashboard.includeCache,
      weekStartsOn: dashboard.config?.weekStartsOn,
      dayStartHour: dashboard.config?.dayStartHour,
    });
    dashboard.agents = deriveAgents(agentRows, {
      today: dashboard.today,
      period: options?.agentPeriod,
      metric: options?.agentMetric,
      project: options?.agentProject,
      selected: options?.agent,
      includeCache: dashboard.includeCache,
      weekStartsOn: dashboard.config?.weekStartsOn,
      dayStartHour: dashboard.config?.dayStartHour,
    });
    dashboard.overviewQuick = deriveOverviewQuick(dashboard.rows, dashboard.includeCache);
    return { dashboard, error: null };
  } catch (error) {
    return { dashboard: null, error };
  }
}

async function loadSavedConfig(storePath) {
  try {
    const cached = await readCommittedSnapshot(storePath);
    if (cached?.config && typeof cached.config === "object") {
      return migrateLoadedConfig(normalizeConfig(cached.config)).config;
    }
  } catch {
    // Fall back to defaults when no store exists yet.
  }
  return defaultConfig();
}

async function persistConfig(storePath, rawConfig) {
  let config;
  try {
    const parsed = typeof rawConfig === "string" ? JSON.parse(rawConfig) : rawConfig;
    config = migrateLoadedConfig(normalizeConfig(parsed)).config;
  } catch (error) {
    const invalid = new Error(`invalid --config: ${error.message}`);
    invalid.exitCode = 2;
    throw invalid;
  }
  await withStoreLock(storePath, async () => {
    const loaded = await loadStore(storePath);
    loaded.store.config = config;
    loaded.store.generation = (Number.isInteger(loaded.store.generation) ? loaded.store.generation : 0) + 1;
    const nowIso = new Date().toISOString();
    await saveStore(storePath, loaded.store, { status: "complete", completed: true, now: nowIso });
  }, { timeoutMs: 8000, meta: { role: "configure" } });
  return config;
}

function buildSourceStats(ingestResult, config) {
  const out = {};
  const bySource = ingestResult?.native?.bySource ?? {};
  for (const src of config?.sources ?? []) {
    const entry = bySource[src.id];
    if (!entry) continue;
    out[src.id] = {
      status: entry.errors > 0 ? "error" : (entry.files > 0 ? "ok" : "empty"),
      files: entry.files,
      filesRead: entry.read,
      unchangedFiles: entry.skipped,
      errors: entry.errors,
    };
  }
  return out;
}

async function loadLedgerSnapshot(storePath, home, {
  config = null,
  ingest = false,
  dayStartHour = undefined,
  touchTimestamps = false,
  budgetMs = 10_000,
} = {}) {
  const effectiveConfig = config ?? await loadSavedConfig(storePath);
  const dataDir = path.dirname(storePath);
  const ledgerFile = ledgerPathForStore(storePath);
  const syncCfg = await readSyncConfig({ dataDir, home });

  const db = openLedger(ledgerFile);
  let ingestResult = null;
  try {
    const hasAnyData = Boolean(
      db.prepare("SELECT 1 FROM usage_events LIMIT 1").get()
      || db.prepare("SELECT 1 FROM usage_rollups LIMIT 1").get(),
    );
    if (ingest || !hasAnyData) {
      ingestResult = await refreshLocalLedger(db, {
        home,
        machineId: syncCfg.machineId,
        displayName: syncCfg.machine,
        sources: effectiveConfig.sources,
        budgetMs,
      });
    }
    const effectiveHour = dayStartHour ?? effectiveConfig.dayStartHour ?? 0;
    const baseSnapshot = {
      config: effectiveConfig,
      warnings: [],
      warningCount: 0,
      stats: {
        files: ingestResult?.native?.filesTotal ?? 0,
        filesRead: ingestResult?.native?.filesRead ?? 0,
        unchangedFiles: ingestResult?.native?.filesSkipped ?? 0,
        bytesRead: 0,
        decompressedBytes: 0,
        errors: ingestResult?.native?.errors ?? 0,
      },
      sourceStats: ingestResult ? buildSourceStats(ingestResult, effectiveConfig) : undefined,
      scan: {
        status: "complete",
        generation: 1,
        processed: ingestResult?.native?.filesTotal ?? 0,
        total: ingestResult?.native?.filesTotal ?? 0,
        files: ingestResult?.native?.filesTotal ?? 0,
        filesRead: ingestResult?.native?.filesRead ?? 0,
        bytesRead: 0,
        decompressedBytes: 0,
        errors: ingestResult?.native?.errors ?? 0,
        currentFile: null,
        pendingFile: null,
        workerPid: null,
        error: null,
      },
    };
    return snapshotFromLedger(db, baseSnapshot, { dayStartHour: effectiveHour, touchTimestamps });
  } finally {
    db.close();
  }
}

export async function run(argv, environment = {}) {
  if (argv[0] === "publish-remote") {
    const [, staged, destination, kind] = argv;
    if (!staged || !destination || !["settings", "data"].includes(kind)) throw new Error("Missing remote publish arguments.");
    const disabled = await publishRemoteFile(staged, destination, kind);
    return { exitCode: 0, stdout: `${JSON.stringify(disabled)}\n`, stderr: "" };
  }
  const { command, options } = parseArgs(argv);
  if (options.help || !command) {
    return { exitCode: 0, stdout: "", stderr: `${usage()}\n` };
  }
  if (command === "bundle") {
    const bundle = await buildRemoteBundle(path.dirname(fileURLToPath(import.meta.url)));
    return { exitCode: 0, stdout: `${JSON.stringify(bundle)}\n`, stderr: "" };
  }
  if (!["snapshot", "configure", "prepare", "status", "popover", "export-html"].includes(command)) {
    return { exitCode: 2, stdout: "", stderr: `unknown command ${command}\n${usage()}\n` };
  }
  if (!options.store) {
    return { exitCode: 2, stdout: "", stderr: "--store is required\n" };
  }
  if (command === "configure" && options.config === undefined) {
    return { exitCode: 2, stdout: "", stderr: "--config is required\n" };
  }
  if (command === "export-html" && !options.out) {
    return { exitCode: 2, stdout: "", stderr: "--out is required\n" };
  }

  const storePath = path.resolve(options.store);
  const home = path.resolve(options.home ?? environment.home ?? os.homedir());
  const dashboardOptions = parseOptions(options.options);

  if (command === "export-html") {
    const base = await loadLedgerSnapshot(storePath, home, { ingest: false });
    const snapshot = await withMachines(base, storePath);
    const outPath = path.resolve(options.out);
    const appHome = options["app-home"]
      ? path.resolve(options["app-home"])
      : path.resolve(path.dirname(storePath), "../..");
    const modDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const html = await buildDashboardHtml({
      snapshot,
      limits: dashboardOptions.limits ?? null,
      initial: dashboardOptions.initial ?? {},
      exportedAt: dashboardOptions.exportedAt ?? new Date().toISOString(),
    }, { modDir, appHome });
    await writeFile(outPath, html, "utf8");
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({ ok: true, path: outPath, bytes: Buffer.byteLength(html, "utf8") })}\n`,
      stderr: "",
    };
  }

  if (command === "popover") {
    const dayStartHour = dashboardOptions.dayStartHour;
    const base = await loadLedgerSnapshot(storePath, home, { ingest: true, dayStartHour });
    const snapshot = await withMachines(base, storePath);
    const summary = derivePopoverSummary(snapshot, { dayStartHour });
    return { exitCode: 0, stdout: `${JSON.stringify(summary)}\n`, stderr: "" };
  }

  if (command === "prepare" || command === "status") {
    const base = await loadLedgerSnapshot(storePath, home, { ingest: false });
    const snapshot = await withMachines(base, storePath);
    const derived = derive(snapshot, dashboardOptions);
    return {
      exitCode: 0,
      stdout: `${JSON.stringify(presentation(command, snapshot, dashboardOptions, derived.dashboard, derived.error))}\n`,
      stderr: "",
    };
  }

  if (command === "configure") {
    const config = await persistConfig(storePath, options.config);
    const base = await loadLedgerSnapshot(storePath, home, { config, ingest: true, touchTimestamps: true });
    const snapshot = await withMachines(base, storePath);
    const derived = derive(snapshot, dashboardOptions);
    return {
      exitCode: 0,
      stdout: `${JSON.stringify(presentation(command, snapshot, dashboardOptions, derived.dashboard, derived.error))}\n`,
      stderr: "",
    };
  }

  // `snapshot`: incremental native ingest + read-only CC Switch bridge -> ledger snapshot.
  const base = await loadLedgerSnapshot(storePath, home, { ingest: true, touchTimestamps: true });
  const snapshot = await withMachines(base, storePath);
  const derived = derive(snapshot, dashboardOptions);
  return {
    exitCode: 0,
    stdout: `${JSON.stringify(presentation(command, snapshot, dashboardOptions, derived.dashboard, derived.error))}\n`,
    stderr: "",
  };
}

function isEntryPoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(path.resolve(entry)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function main() {
  try {
    const result = await run(process.argv.slice(2));
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stdout.write(result.stderr);
    process.exitCode = result.exitCode;
  } catch (error) {
    if (error.stderr) process.stderr.write(String(error.stderr));
    else process.stderr.write(`insights presenter: ${error.message}\n`);
    process.exitCode = error.exitCode ?? 1;
  }
}

if (isEntryPoint()) await main();
