// Pure geometry behind the 7d timeline in stats/plan-usage-view.js, kept apart so
// tests can load it. A bar is a week: its `plan`, the tokens it `actual`ly used, its
// full quota `est`imate and its plan's `baseline` (either may be null), oldest first.

// How many times taller than the main plan's bars another plan's may make the scale.
const MAX_STRETCH = 2;
// Scale given to a bar whose estimate runs off, over the tokens it used.
const RUN_OFF_ROOM = 1.25;

/**
 * The tallest value the scale has to fit. Plans differ a lot in size (Codex Pro is
 * about ten times Plus), so it suits the plan most weeks are on, the newer one in a
 * tie: a far larger plan's estimate runs off the top instead of flattening the rest.
 * Tokens really used always fit, with room for such an estimate above them.
 */
export function timelineMax(bars) {
  const plans = new Map();
  for (const b of bars) {
    const p = plans.get(b.plan) ?? { weeks: 0, top: 0 };
    p.weeks += 1;
    p.top = Math.max(p.top, b.actual, b.est ?? 0, b.baseline ?? 0);
    plans.set(b.plan, p);
  }
  let main = { weeks: 0, top: 0 };
  for (const p of plans.values()) if (p.weeks >= main.weeks) main = p;
  let max = 1;
  for (const b of bars) {
    const { top } = plans.get(b.plan);
    if (top <= main.top * MAX_STRETCH) max = Math.max(max, top);
    else max = Math.max(max, (b.est ?? 0) > b.actual ? Math.min(b.est, b.actual * RUN_OFF_ROOM) : b.actual);
  }
  return max;
}

/** Runs of neighbouring weeks with one baseline: bars `from` up to, not including, `to`. */
export function baselineRuns(bars) {
  const runs = [];
  bars.forEach((b, i) => {
    if (b.baseline == null) return;
    const last = runs.at(-1);
    if (last && last.to === i && last.plan === b.plan) last.to = i + 1;
    else runs.push({ plan: b.plan, value: b.baseline, from: i, to: i + 1 });
  });
  return runs;
}
