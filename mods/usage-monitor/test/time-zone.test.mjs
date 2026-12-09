import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  dayKeyAt, formatTimestamp, setZoneTable, startOfZonedDayMs, todayKey, zoneOffsetMinutes,
} from "../stats/analytics.js";
import { parse as parsePi } from "../limits/providers/pi.js";
import {
  isTimeZoneSetting, offsetTable, readTimeZoneSetting, syncTimeZoneSetting, writeTimeZoneSetting,
} from "../ledger/time-zone.mjs";

function withTz(tz, fn) {
  const saved = process.env.TZ;
  process.env.TZ = tz;
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

const tableFor = (tz, now) => withTz(tz, () => offsetTable(now));

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "um-zone-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the offset table follows DST to the minute", () => {
  const now = Date.UTC(2026, 11, 8, 12);
  const table = tableFor("America/Los_Angeles", now);
  // PST, then PDT from 2026-03-08 10:00 UTC, PST again from 2026-11-01 09:00 UTC.
  setZoneTable(table);
  try {
    assert.equal(zoneOffsetMinutes(Date.UTC(2026, 2, 8, 9, 59)), -480);
    assert.equal(zoneOffsetMinutes(Date.UTC(2026, 2, 8, 10, 0)), -420);
    assert.equal(zoneOffsetMinutes(Date.UTC(2026, 10, 1, 9, 0)), -480);
  } finally {
    setZoneTable(null);
  }
  assert.deepEqual(tableFor("Asia/Shanghai", now).map(([, offset]) => offset), [480]);
});

test("every machine reads the same day for the same instant", () => {
  const instant = Date.UTC(2026, 11, 9, 2, 30); // 18:30 Dec 8 in LA, 10:30 Dec 9 in Shanghai
  setZoneTable(tableFor("America/Los_Angeles", instant));
  try {
    assert.equal(dayKeyAt(instant), "2026-12-08");
    assert.equal(todayKey(new Date(instant)), "2026-12-08");
    assert.equal(formatTimestamp(new Date(instant).toISOString(), { lang: "zh", today: "2026-12-08" }), "今天 18:30");
    assert.equal(startOfZonedDayMs(instant), Date.UTC(2026, 11, 8, 8));
  } finally {
    setZoneTable(null);
  }
  setZoneTable(tableFor("Asia/Shanghai", instant));
  try {
    assert.equal(dayKeyAt(instant), "2026-12-09");
    assert.equal(startOfZonedDayMs(instant), Date.UTC(2026, 11, 8, 16));
  } finally {
    setZoneTable(null);
  }
});

test("a day that starts on a DST change starts at its real midnight", () => {
  const instant = Date.UTC(2026, 2, 8, 20); // Mar 8 in LA, the day clocks spring forward
  setZoneTable(tableFor("America/Los_Angeles", instant));
  try {
    assert.equal(startOfZonedDayMs(instant), Date.UTC(2026, 2, 8, 8));
  } finally {
    setZoneTable(null);
  }
});

test("Pi's today total uses the statistics time zone", () => {
  const now = Date.UTC(2026, 11, 9, 2, 30);
  const line = (ms, n) => `${new Date(ms).toISOString()} ${n}`;
  const text = [
    line(Date.UTC(2026, 11, 8, 7), 5), // 23:00 Dec 7 LA
    line(Date.UTC(2026, 11, 8, 9), 7), // 01:00 Dec 8 LA
    line(Date.UTC(2026, 11, 9, 1), 11), // 17:00 Dec 8 LA
  ].join("\n");
  setZoneTable(tableFor("America/Los_Angeles", now));
  try {
    assert.equal(parsePi(text, now / 1000).spend.today, 18);
  } finally {
    setZoneTable(null);
  }
  setZoneTable(tableFor("Asia/Shanghai", now));
  try {
    assert.equal(parsePi(text, now / 1000).spend.today, 11);
  } finally {
    setZoneTable(null);
  }
});

test("the setting accepts IANA zones and the system default only", (t) => {
  const dir = tempDir(t);
  assert.deepEqual(readTimeZoneSetting(dir), { timeZone: "", updatedMs: 0 });
  assert.equal(isTimeZoneSetting("America/Los_Angeles"), true);
  assert.equal(isTimeZoneSetting(""), true);
  assert.equal(isTimeZoneSetting("Mars/Base"), false);
  assert.throws(() => writeTimeZoneSetting(dir, { timeZone: "Mars/Base" }));
  writeTimeZoneSetting(dir, { timeZone: "Asia/Shanghai", updatedMs: 5 });
  assert.deepEqual(readTimeZoneSetting(dir), { timeZone: "Asia/Shanghai", updatedMs: 5 });
});

function memoryTransport() {
  const files = new Map();
  return {
    files,
    async getBuffer(name) { return files.get(name) ?? null; },
    async putBuffer(name, buf) { files.set(name, Buffer.from(buf)); },
  };
}

test("WebDAV shares the most recently chosen zone", async (t) => {
  const transport = memoryTransport();
  const mac = tempDir(t);
  const win = tempDir(t);
  writeTimeZoneSetting(mac, { timeZone: "America/Los_Angeles", updatedMs: 100 });
  writeTimeZoneSetting(win, { timeZone: "Asia/Shanghai", updatedMs: 50 });

  assert.deepEqual(await syncTimeZoneSetting(transport, mac), { setting: { timeZone: "America/Los_Angeles", updatedMs: 100 }, changed: false });
  const pulled = await syncTimeZoneSetting(transport, win);
  assert.equal(pulled.changed, true);
  assert.deepEqual(readTimeZoneSetting(win), { timeZone: "America/Los_Angeles", updatedMs: 100 });

  // A later choice on the other machine wins everywhere.
  writeTimeZoneSetting(win, { timeZone: "UTC", updatedMs: 200 });
  await syncTimeZoneSetting(transport, win);
  assert.equal((await syncTimeZoneSetting(transport, mac)).changed, true);
  assert.equal(readTimeZoneSetting(mac).timeZone, "UTC");
  const shared = JSON.parse(transport.files.get("v2/settings.json").toString("utf8"));
  assert.deepEqual(shared, { timeZone: "UTC", timeZoneUpdatedMs: 200 });
});
