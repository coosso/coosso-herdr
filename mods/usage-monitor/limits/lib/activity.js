// When to ask an agent's account for its quota: only around real use.
// Activity is the newest write to the agent's conversation logs, so a new
// message in an existing conversation counts as much as a new one.

export const ACTIVE_S = 5 * 60;
export const IDLE_S = 60 * 60;
export const SLEEP_GAP_FACTOR = 2;

// A periodic tick that arrives much later than expected means the machine was
// asleep (including brief macOS DarkWakes). Skip background polling on that
// tick so helper CLIs aren't launched mid-sleep or before the network settles.
export function wokeFromSleep(lastTickMs, nowMs, tickMs) {
  if (typeof lastTickMs !== "number" || !Number.isFinite(lastTickMs)) return false;
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs) || !(tickMs > 0)) return false;
  return nowMs - lastTickMs >= tickMs * SLEEP_GAP_FACTOR;
}

export const activityRootsOf = (p) => (Array.isArray(p?.activityRoots) ? p.activityRoots : null);

export const tracksActivity = (p) => activityRootsOf(p) != null;

export const activityRootsById = (providers) => Object.fromEntries(
  providers.filter(tracksActivity).map((p) => [p.id, activityRootsOf(p)]),
);

const newest = (times) => times.reduce((max, t) => (Number.isFinite(t) && (max == null || t > max) ? t : max), null);

// All times are epoch seconds. own: this agent's last activity; any: the
// newest activity of every agent; fetchedAt: when its quota was last asked;
// every: the normal fetch interval.
export function agentFetchDue({ now, fetchedAt = 0, own = null, any = null, every = ACTIVE_S }) {
  const since = now - fetchedAt;
  if (since < every) return false;
  // No agent used for an hour: nothing is read.
  if (any == null || now - any >= IDLE_S) return false;
  // Used in the last 5 minutes, or since the last reading: read it again.
  if (own != null && (now - own < ACTIVE_S || own > fetchedAt)) return true;
  // Idle for an hour while other agents are in use: refresh it hourly.
  const idleForAnHour = own == null || now - own >= IDLE_S;
  return idleForAnHour && since >= IDLE_S;
}

// A skipped agent's good reading still holds when the agent wasn't used after
// it: mark it confirmed now, so an idle account doesn't read as stale.
export function confirmedStates(skipped, activity, states, now) {
  const out = {};
  for (const p of skipped) {
    const st = states?.[p.id];
    const reading = st?.report?.status === "ok" ? st.report : null;
    if (reading && (activity?.[p.id] ?? 0) <= reading.observedAt) out[p.id] = { ...st, confirmedAt: now };
  }
  return out;
}

export function dueAgents(providers, activity, { now, fetchedAt = {}, every = ACTIVE_S }) {
  const any = newest(Object.values(activity ?? {}));
  return providers.filter((p) => agentFetchDue({
    now, fetchedAt: fetchedAt[p.id] ?? 0, own: activity?.[p.id] ?? null, any, every,
  }));
}
