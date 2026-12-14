// Pure helpers behind stats/trend-forms.js, kept apart so tests can load them.

/**
 * The last quarter of the window (at least one bucket) against the same
 * span just before it: +0.25 is a quarter more. Null when neither span had
 * any use; Infinity when only the recent one did.
 */
export function recentChange(values) {
  const span = Math.max(1, Math.floor(values.length / 4));
  if (values.length < span * 2) return null;
  const sum = (from, to) => values.slice(from, to).reduce((a, v) => a + (v > 0 ? v : 0), 0);
  const recent = sum(values.length - span, values.length);
  const before = sum(values.length - 2 * span, values.length - span);
  if (before <= 0) return recent > 0 ? Infinity : null;
  return recent / before - 1;
}

/**
 * The legend's rows top-down: agents by their last-30-day tokens (rankOf),
 * biggest first, ties and missing ranks by the window total; "Other" last.
 */
export function legendOrder(items, rankOf = null) {
  const rank = (item) => {
    const r = rankOf ? Number(rankOf(item)) : NaN;
    return Number.isFinite(r) ? r : 0;
  };
  return [
    ...items.filter((item) => item.key !== "Other")
      .sort((a, b) => (rank(b) - rank(a)) || (b.total - a.total) || String(a.key).localeCompare(String(b.key))),
    ...items.filter((item) => item.key === "Other"),
  ];
}

// Five steps of one hue (the project's own), zero in the muted track.
export const STEPS = ["40", "66", "99", "cc", "ff"];

export function activityLevel(value, max) {
  if (!(value > 0) || !(max > 0)) return -1;
  // Square root: spreads the steps more than a log would, yet a light day
  // beside a heavy one still shows.
  const t = Math.sqrt(value / max);
  return Math.min(STEPS.length - 1, Math.floor(t * STEPS.length));
}
