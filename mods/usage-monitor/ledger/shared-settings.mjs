// Shared analytics settings that travel across machines in `v2/settings.json`
// alongside the statistics time zone, so every device buckets weeks, counts
// cache tokens, and styles heatmaps consistently while keeping local source
// paths machine-specific.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG, migrateLoadedConfig, normalizeConfig } from "../stats/core/config.mjs";
import { loadStore, saveStore } from "../stats/core/store.mjs";
import { withStoreLock } from "../stats/core/util.mjs";
import {
  isTimeZoneSetting,
  readTimeZoneSetting,
  writeTimeZoneSetting,
} from "./time-zone.mjs";

const META_FILE = "shared-settings.json";

export const SHARED_STATS_FIELDS = Object.freeze({
  weekStartsOn: {
    defaultValue: DEFAULT_CONFIG.weekStartsOn,
    valid: (v) => v === 0 || v === 1,
  },
  includeCache: {
    defaultValue: DEFAULT_CONFIG.includeCache,
    valid: (v) => typeof v === "boolean",
  },
  palette: {
    defaultValue: DEFAULT_CONFIG.palette,
    valid: (v) => v === "blue" || v === "green" || v === "purple",
  },
});

const FIELD_KEYS = Object.keys(SHARED_STATS_FIELDS);

const metaFileOf = (dataDir) => path.join(path.resolve(dataDir), META_FILE);
const storeFileOf = (dataDir, storePath) => (storePath ? path.resolve(storePath) : path.join(path.resolve(dataDir), "stats.json"));

function readRawMeta(dataDir) {
  try {
    const raw = JSON.parse(readFileSync(metaFileOf(dataDir), "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function writeRawMeta(dataDir, meta) {
  const dir = path.resolve(dataDir);
  mkdirSync(dir, { recursive: true });
  const target = metaFileOf(dir);
  const temporary = `${target}.${randomUUID()}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(meta, null, 2)}\n`, { flag: "wx" });
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function readStoreConfigSync(storePath) {
  try {
    const info = statSync(storePath);
    const parsed = JSON.parse(readFileSync(storePath, "utf8"));
    const cfg = parsed?.config && typeof parsed.config === "object"
      ? migrateLoadedConfig(normalizeConfig(parsed.config)).config
      : null;
    return { config: cfg, mtimeMs: Math.floor(info.mtimeMs) || 0 };
  } catch {
    return { config: null, mtimeMs: 0 };
  }
}

/**
 * Reads local shared analytics settings together with per-field LWW timestamps.
 * Reconciles with `stats.json` so edits made before this metadata file existed
 * (or edited directly in `stats.json`) still carry a non-zero timestamp.
 */
export function readSharedStatsSettings(dataDir, { storePath = null } = {}) {
  const rawMeta = readRawMeta(dataDir);
  const { config, mtimeMs } = readStoreConfigSync(storeFileOf(dataDir, storePath));
  const out = {};
  for (const key of FIELD_KEYS) {
    const spec = SHARED_STATS_FIELDS[key];
    const rec = rawMeta[key];
    const hasRec = Boolean(rec && typeof rec === "object" && spec.valid(rec.value));
    const recMs = hasRec && Number.isSafeInteger(rec.updatedMs) && rec.updatedMs >= 0 ? rec.updatedMs : 0;
    const storeVal = config && spec.valid(config[key]) ? config[key] : null;
    if (hasRec) {
      if (storeVal !== null && storeVal !== rec.value) {
        out[key] = { value: storeVal, updatedMs: Math.max(recMs + 1, mtimeMs || Date.now()) };
      } else {
        out[key] = { value: rec.value, updatedMs: recMs };
      }
    } else if (storeVal !== null) {
      out[key] = {
        value: storeVal,
        updatedMs: storeVal !== spec.defaultValue ? (mtimeMs || 1) : 0,
      };
    } else {
      out[key] = { value: spec.defaultValue, updatedMs: 0 };
    }
  }
  return out;
}

/**
 * Updates per-field timestamps whenever `persistConfig` changes any shared
 * analytics field in `stats.json`.
 */
export function recordSharedStatsSettings(dataDir, prevConfig, nextConfig, nowMs = Date.now(), { storePath = null } = {}) {
  const current = readSharedStatsSettings(dataDir, { storePath });
  const ts = Number.isSafeInteger(nowMs) && nowMs > 0 ? nowMs : Date.now();
  let changed = false;
  for (const key of FIELD_KEYS) {
    const spec = SHARED_STATS_FIELDS[key];
    const nextVal = nextConfig && spec.valid(nextConfig[key]) ? nextConfig[key] : spec.defaultValue;
    const prevVal = prevConfig && spec.valid(prevConfig[key]) ? prevConfig[key] : current[key].value;
    if (nextVal !== prevVal || nextVal !== current[key].value) {
      current[key] = {
        value: nextVal,
        updatedMs: Math.max(ts, current[key].updatedMs + 1),
      };
      changed = true;
    }
  }
  if (changed) writeRawMeta(dataDir, current);
  return { settings: current, changed };
}

async function applyStatsPatchToStore(storePath, patch) {
  await withStoreLock(storePath, async () => {
    const loaded = await loadStore(storePath);
    const baseCfg = loaded.store.config && typeof loaded.store.config === "object"
      ? migrateLoadedConfig(normalizeConfig(loaded.store.config)).config
      : normalizeConfig({});
    loaded.store.config = normalizeConfig({ ...baseCfg, ...patch });
    loaded.store.generation = (Number.isInteger(loaded.store.generation) ? loaded.store.generation : 0) + 1;
    await saveStore(storePath, loaded.store, {
      status: "complete",
      completed: true,
      now: new Date().toISOString(),
    });
  }, { timeoutMs: 8000, meta: { role: "sync-settings" } });
}

/**
 * Synchronizes `timeZone` and shared analytics settings (`weekStartsOn`,
 * `includeCache`, `palette`) via `v2/settings.json` using per-field LWW
 * timestamps, in a single GET and at most one PUT.
 */
export async function syncSharedSettings(transport, dataDir, {
  storePath = null,
  remotePath = "v2/settings.json",
} = {}) {
  const resolvedStore = storeFileOf(dataDir, storePath);
  const localTz = readTimeZoneSetting(dataDir);
  const localStats = readSharedStatsSettings(dataDir, { storePath: resolvedStore });

  let remote = null;
  try {
    const buf = await transport.getBuffer(remotePath);
    remote = buf ? JSON.parse(buf.toString("utf8")) : null;
  } catch {
    remote = null;
  }
  const remoteObj = remote && typeof remote === "object" && !Array.isArray(remote) ? remote : {};
  const nextBody = { ...remoteObj };
  let remoteDirty = false;

  // 1. Statistics time zone
  const remoteTzMs = Number.isSafeInteger(remoteObj.timeZoneUpdatedMs) ? remoteObj.timeZoneUpdatedMs : 0;
  const remoteZone = isTimeZoneSetting(remoteObj.timeZone) ? remoteObj.timeZone : null;
  let tzSetting = localTz;
  let timeZoneChanged = false;
  if (remoteZone !== null && remoteTzMs > localTz.updatedMs) {
    timeZoneChanged = remoteZone !== localTz.timeZone;
    tzSetting = writeTimeZoneSetting(dataDir, { timeZone: remoteZone, updatedMs: remoteTzMs });
  } else if (localTz.updatedMs > remoteTzMs) {
    nextBody.timeZone = localTz.timeZone;
    nextBody.timeZoneUpdatedMs = localTz.updatedMs;
    remoteDirty = true;
  }

  // 2. Shared analytics settings (`weekStartsOn`, `includeCache`, `palette`)
  const statsPatch = {};
  let settingsChanged = false;
  let metaDirty = false;

  for (const key of FIELD_KEYS) {
    const spec = SHARED_STATS_FIELDS[key];
    const tsKey = `${key}UpdatedMs`;
    const localEntry = localStats[key];
    const remoteMs = Number.isSafeInteger(remoteObj[tsKey]) && remoteObj[tsKey] > 0 ? remoteObj[tsKey] : 0;
    const remoteVal = spec.valid(remoteObj[key]) ? remoteObj[key] : null;
    if (remoteVal !== null && remoteMs > localEntry.updatedMs) {
      if (remoteVal !== localEntry.value) {
        statsPatch[key] = remoteVal;
        settingsChanged = true;
      }
      localStats[key] = { value: remoteVal, updatedMs: remoteMs };
      metaDirty = true;
    } else if (localEntry.updatedMs > remoteMs) {
      nextBody[key] = localEntry.value;
      nextBody[tsKey] = localEntry.updatedMs;
      remoteDirty = true;
    }
  }

  if (Object.keys(statsPatch).length > 0) {
    await applyStatsPatchToStore(resolvedStore, statsPatch);
  }
  if (metaDirty) {
    writeRawMeta(dataDir, localStats);
  }
  if (remoteDirty) {
    await transport.putBuffer(remotePath, Buffer.from(`${JSON.stringify(nextBody, null, 2)}\n`, "utf8"), "application/json");
  }

  return {
    timeZone: tzSetting,
    timeZoneChanged,
    settings: Object.fromEntries(FIELD_KEYS.map((k) => [k, localStats[k].value])),
    settingsChanged,
    pushed: remoteDirty,
  };
}
