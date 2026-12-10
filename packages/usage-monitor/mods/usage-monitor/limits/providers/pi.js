import { spendReport } from "../lib/report.js";
import { startOfZonedDayMs } from "../../stats/analytics.js";

const SOURCE = "Pi session files";
const LINE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) (\d+)$/;

export function parse(text, now) {
  // "Today" is the statistics time zone's day, like everywhere else in the mod.
  const today = startOfZonedDayMs(now * 1000);
  const weekStart = startOfZonedDayMs(today - 6 * 24 * 3600 * 1000 + 12 * 3600 * 1000);
  let day = 0;
  let week = 0;
  for (const line of String(text ?? "").split("\n")) {
    const m = LINE.exec(line.trim());
    if (!m) continue;
    const at = Date.parse(m[1]);
    const n = Number(m[2]);
    if (!Number.isFinite(at) || !Number.isSafeInteger(n)) continue;
    if (at >= weekStart) week += n;
    if (at >= today) day += n;
  }
  return spendReport(SOURCE, now, day, week);
}

export default {
  id: "pi",
  name: "Pi",
  icon: "icons/pi.svg",
  kind: "spend",
  oneColorGlyph: true,
  helper: "helpers/pi-spend.sh",
  parse,
};
