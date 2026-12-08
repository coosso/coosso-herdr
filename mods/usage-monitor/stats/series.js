// Shared adaptive stacked time-series builder for Projects, Agents, and
// per-entity detail mini-trends. Pure functions over snapshot rows (runs in
// Node presenter; QuickJS renders only the bounded result).
import {
  PERIODS,
  addDays,
  clampDayStartHour,
  dayLabel,
  isDay,
  parseDay,
  rowTokenTotal,
  startOfWeek,
  todayKey,
} from "./analytics.js";

export const ANALYSIS_METRICS = ["tokens", "cost", "requests", "active"];

const num = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);

export function metricOfRow(row, metric = "tokens", includeCache = true) {
  if (metric === "cost") return num(row?.cost);
  if (metric === "requests") return num(row?.messages);
  if (metric === "active") return num(row?.busyMs);
  return rowTokenTotal(row, includeCache);
}

export function metricOfSlot(slot, row, metric = "tokens", includeCache = true) {
  if (metric === "cost") return num(slot?.cost);
  if (metric === "requests") return num(slot?.messages);
  if (metric === "active") {
    if (num(slot?.busyMs) > 0) return num(slot.busyMs);
    const totalReq = num(row?.messages);
    const slotReq = num(slot?.messages);
    return totalReq > 0 && slotReq > 0 ? (num(row?.busyMs) * slotReq) / totalReq : 0;
  }
  return rowTokenTotal(slot, includeCache);
}

function dayDiff(startDay, endDay) {
  const a = parseDay(startDay);
  const b = parseDay(endDay);
  if (!a || !b) return 0;
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86_400_000));
}

/**
 * Builds an adaptive stacked bar series grouped by `groupKey(row)`.
 *
 * - `day`: 24 local hours (if hourly slots exist) or 1 day.
 * - `week`: 7 daily buckets.
 * - `month`: 30 daily buckets.
 * - `all`: adapts cleanly to the actual active span so shorter histories
 *   (e.g., 30 days of project events) fill the chart with daily bars instead
 *   of leaving 20 empty weeks on the left, while multi-month histories use
 *   trailing weekly buckets (up to `maxWeeks`).
 */
export function buildGroupedSeries(rows, options = {}) {
  const groupKey = options.groupKey ?? ((row) => row?.model || "unknown");
  const labelOf = options.labelOf ?? ((key) => key);
  const metric = ANALYSIS_METRICS.includes(options.metric) ? options.metric : "tokens";
  const period = PERIODS.includes(options.period) ? options.period : "all";
  const includeCache = options.includeCache !== false;
  const weekStartsOn = options.weekStartsOn === 1 ? 1 : 0;
  const startHour = clampDayStartHour(options.dayStartHour);
  const limit = Math.max(1, Math.floor(Number(options.limit) || 6));
  const maxWeeks = Math.max(1, Math.floor(Number(options.maxWeeks) || 26));
  const endDay = isDay(options.endDay)
    ? options.endDay
    : isDay(options.today)
      ? options.today
      : todayKey();

  let granularity = "week";
  let startDay = endDay;
  let bucketKey = (day) => day;
  const slots = [];

  if (period === "day") {
    startDay = endDay;
    const dayRows = (rows ?? []).filter((row) => row?.day === endDay);
    const hasHourly = dayRows.some((row) => row?.hourly && typeof row.hourly === "object");
    if (hasHourly) {
      granularity = "hour";
      for (let i = 0; i < 24; i += 1) {
        const h = (startHour + i) % 24;
        const hh = String(h).padStart(2, "0");
        slots.push({
          key: hh,
          start: endDay,
          label: `${h}h`,
          tooltipTitle: `Today ${hh}:00–${hh}:59`,
        });
      }
    } else {
      granularity = "day";
      slots.push({
        key: endDay,
        start: endDay,
        label: dayLabel(endDay, { year: false }),
        tooltipTitle: dayLabel(endDay, { weekday: true }),
      });
    }
  } else if (period === "week" || period === "month") {
    granularity = "day";
    const totalDays = period === "week" ? 7 : 30;
    startDay = isDay(options.startDay) ? options.startDay : addDays(endDay, -(totalDays - 1));
    bucketKey = (day) => day;
    for (let i = 0; i < totalDays; i += 1) {
      const day = addDays(startDay, i);
      slots.push({
        key: day,
        start: day,
        label: dayLabel(day, { year: false }),
        tooltipTitle: dayLabel(day, { weekday: true }),
      });
    }
  } else {
    // Adaptive all-time window: inspect earliest non-zero day within trailing maxWeeks.
    const endWeekStart = startOfWeek(endDay, weekStartsOn);
    const earliestCap = addDays(endWeekStart, -(maxWeeks - 1) * 7);
    let earliest = null;
    for (const row of rows ?? []) {
      if (!isDay(row?.day) || row.day > endDay) continue;
      if (metricOfRow(row, metric, includeCache) <= 0) continue;
      if (!earliest || row.day < earliest) earliest = row.day;
    }
    const clampedStart = earliest && earliest > earliestCap ? earliest : earliestCap;
    const spanDays = earliest ? dayDiff(clampedStart, endDay) + 1 : 0;

    if (spanDays > 0 && spanDays <= 45) {
      granularity = "day";
      const totalDays = Math.max(7, spanDays);
      startDay = addDays(endDay, -(totalDays - 1));
      bucketKey = (day) => day;
      for (let i = 0; i < totalDays; i += 1) {
        const day = addDays(startDay, i);
        slots.push({
          key: day,
          start: day,
          label: dayLabel(day, { year: false }),
          tooltipTitle: dayLabel(day, { weekday: true }),
        });
      }
    } else {
      granularity = "week";
      const firstWeek = earliest ? startOfWeek(clampedStart, weekStartsOn) : earliestCap;
      const weekCount = Math.max(4, Math.min(maxWeeks, Math.floor(dayDiff(firstWeek, endWeekStart) / 7) + 1));
      startDay = addDays(endWeekStart, -(weekCount - 1) * 7);
      bucketKey = (day) => startOfWeek(day, weekStartsOn);
      for (let i = 0; i < weekCount; i += 1) {
        const weekStart = addDays(startDay, i * 7);
        slots.push({
          key: weekStart,
          start: weekStart,
          label: dayLabel(weekStart, { year: false }),
          tooltipTitle: `Week of ${dayLabel(weekStart)}`,
        });
      }
    }
  }

  const groupTotals = new Map();
  const groupLabels = new Map();
  const buckets = new Map();

  const addToBucket = (bKey, gKey, value) => {
    if (value <= 0) return;
    groupTotals.set(gKey, (groupTotals.get(gKey) ?? 0) + value);
    let bucket = buckets.get(bKey);
    if (!bucket) {
      bucket = new Map();
      buckets.set(bKey, bucket);
    }
    bucket.set(gKey, (bucket.get(gKey) ?? 0) + value);
  };

  for (const row of rows ?? []) {
    if (!isDay(row?.day) || row.day < startDay || row.day > endDay) continue;
    const gKey = groupKey(row);
    if (!gKey) continue;
    if (!groupLabels.has(gKey)) groupLabels.set(gKey, labelOf(gKey, row));

    if (granularity === "hour" && row?.hourly && typeof row.hourly === "object") {
      for (const [hh, slot] of Object.entries(row.hourly)) {
        const value = metricOfSlot(slot, row, metric, includeCache);
        addToBucket(hh, gKey, value);
      }
      continue;
    }
    const value = metricOfRow(row, metric, includeCache);
    if (value <= 0) continue;
    const bKey = granularity === "hour" ? String(startHour).padStart(2, "0") : bucketKey(row.day);
    addToBucket(bKey, gKey, value);
  }

  const top = [...groupTotals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key]) => key);
  const keep = new Set(top);

  const weeks = [];
  let maxTotal = 0;
  let windowTotal = 0;
  let hasOther = false;

  for (const slot of slots) {
    const bucket = buckets.get(slot.key ?? slot.start);
    const segments = [];
    let total = 0;
    for (const key of top) {
      const value = bucket?.get(key) ?? 0;
      if (value > 0) {
        segments.push({ key, name: groupLabels.get(key) ?? key, value });
        total += value;
      }
    }
    let other = 0;
    if (bucket) {
      for (const [key, value] of bucket) {
        if (!keep.has(key)) other += value;
      }
    }
    if (other > 0) {
      hasOther = true;
      segments.push({ key: "Other", name: "Other", value: other });
      total += other;
    }
    if (total > maxTotal) maxTotal = total;
    windowTotal += total;
    weeks.push({ start: slot.start, label: slot.label, tooltipTitle: slot.tooltipTitle, total, segments });
  }

  const keys = hasOther ? [...top, "Other"] : top;
  const items = keys.map((key) => ({
    key,
    name: key === "Other" ? "Other" : (groupLabels.get(key) ?? key),
    total: key === "Other"
      ? [...groupTotals.entries()].filter(([k]) => !keep.has(k)).reduce((sum, [, v]) => sum + v, 0)
      : (groupTotals.get(key) ?? 0),
  }));

  return {
    metric,
    period,
    granularity,
    weeks,
    items,
    keys,
    maxTotal,
    windowTotal,
    includeCache,
    range: { start: startDay, end: endDay },
  };
}
