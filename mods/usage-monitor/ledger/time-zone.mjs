// The statistics time zone: one IANA zone whose midnight-to-midnight days every
// machine uses, whatever its own clock says. Usage is stored as UTC
// timestamps, so changing the zone re-buckets all history without losing any.
//
// Node helpers call applyTimeZone() first thing: with process.env.TZ set, every
// local Date getter in the helper (day keys, hourly buckets) follows the zone.
// The mod's QuickJS runtime has no Intl, so it gets an offset table instead.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

const FILE = "time-zone.json";
const DAY_MS = 24 * 3600 * 1000;
const SAMPLE_MS = 6 * 3600 * 1000;
// History in the ledger reaches back years; the table covers it plus a year ahead.
const TABLE_PAST_MS = 4 * 366 * DAY_MS;
const TABLE_AHEAD_MS = 366 * DAY_MS;

export function isTimeZoneSetting(value) {
  if (value === "") return true;
  if (typeof value !== "string" || value.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const fileOf = (dataDir) => path.join(dataDir, FILE);

/** `{ timeZone: "" | IANA id, updatedMs }`; "" follows the system clock. */
export function readTimeZoneSetting(dataDir) {
  try {
    const raw = JSON.parse(readFileSync(fileOf(dataDir), "utf8"));
    const timeZone = isTimeZoneSetting(raw?.timeZone) ? raw.timeZone : "";
    const updatedMs = Number.isSafeInteger(raw?.updatedMs) && raw.updatedMs > 0 ? raw.updatedMs : 0;
    return { timeZone, updatedMs };
  } catch {
    return { timeZone: "", updatedMs: 0 };
  }
}

export function writeTimeZoneSetting(dataDir, { timeZone, updatedMs = Date.now() }) {
  if (!isTimeZoneSetting(timeZone)) throw new Error(`Unknown time zone: ${timeZone}`);
  mkdirSync(dataDir, { recursive: true });
  const setting = { timeZone, updatedMs };
  const temporary = `${fileOf(dataDir)}.${randomUUID()}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(setting)}\n`, { flag: "wx" });
    renameSync(temporary, fileOf(dataDir));
  } finally {
    rmSync(temporary, { force: true });
  }
  return setting;
}

// The machine's own zone, read before applyTimeZone() replaces it.
let systemZone = null;

/** Points this process's local time at the configured zone. */
export function applyTimeZone(dataDir) {
  systemZone ??= Intl.DateTimeFormat().resolvedOptions().timeZone;
  const setting = readTimeZoneSetting(dataDir);
  if (setting.timeZone) process.env.TZ = setting.timeZone;
  return setting;
}

const offsetAt = (ms) => -new Date(ms).getTimezoneOffset();

/**
 * `[[fromMs, offsetMinutes], ...]` for the current local zone, ascending; each
 * entry holds until the next. Transitions are exact to the millisecond.
 */
export function offsetTable(nowMs = Date.now()) {
  const start = nowMs - TABLE_PAST_MS;
  const end = nowMs + TABLE_AHEAD_MS;
  const table = [[start, offsetAt(start)]];
  let previous = start;
  let offset = table[0][1];
  for (let ms = start + SAMPLE_MS; ms <= end; ms += SAMPLE_MS) {
    const next = offsetAt(ms);
    if (next === offset) {
      previous = ms;
      continue;
    }
    let lo = previous;
    let hi = ms;
    while (hi - lo > 1) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (offsetAt(mid) === offset) lo = mid;
      else hi = mid;
    }
    table.push([hi, next]);
    offset = next;
    previous = ms;
  }
  return table;
}

/** What the mod needs to show dates in the zone: its id and offset table. */
export function timeZoneInfo(setting, nowMs = Date.now()) {
  const id = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    id,
    system: systemZone ?? id,
    setting: setting?.timeZone ?? "",
    updatedMs: setting?.updatedMs ?? 0,
    table: offsetTable(nowMs),
  };
}

/**
 * WebDAV: the newer of the local and shared settings wins. Returns the
 * setting now in force and whether it changed locally.
 */
export async function syncTimeZoneSetting(transport, dataDir, remotePath = "v2/settings.json") {
  const local = readTimeZoneSetting(dataDir);
  let remote = null;
  try {
    const buf = await transport.getBuffer(remotePath);
    remote = buf ? JSON.parse(buf.toString("utf8")) : null;
  } catch {
    remote = null;
  }
  const remoteMs = Number.isSafeInteger(remote?.timeZoneUpdatedMs) ? remote.timeZoneUpdatedMs : 0;
  const remoteZone = isTimeZoneSetting(remote?.timeZone) ? remote.timeZone : null;
  if (remoteZone !== null && remoteMs > local.updatedMs) {
    const changed = remoteZone !== local.timeZone;
    const setting = writeTimeZoneSetting(dataDir, { timeZone: remoteZone, updatedMs: remoteMs });
    return { setting, changed };
  }
  if (local.updatedMs > remoteMs) {
    const body = { ...(remote && typeof remote === "object" ? remote : {}), timeZone: local.timeZone, timeZoneUpdatedMs: local.updatedMs };
    await transport.putBuffer(remotePath, Buffer.from(`${JSON.stringify(body, null, 2)}\n`, "utf8"), "application/json");
  }
  return { setting: local, changed: false };
}
