// Agent-centric analytics for the Stats dashboard:
// - Accounts for 100% of ledger rows (both native session events and historical
//   daily rollups, clearly distinguishing rollup-only totals when present).
// - Ranks coding agents (Claude Code, Codex, Antigravity, Pi, OpenCode, etc.)
//   by tokens, cost, requests, or active time, builds an adaptive stacked trend
//   chart over the selected period, and produces a deep-dive for the chosen
//   agent (efficiency KPIs, token composition, model-stacked mini-trend,
//   canonical projects, models, and recent sessions).
//
// Pure functions over snapshot rows. Runs in Node; QuickJS renders only the
// bounded result.
import {
  filterRowsByRange,
  isDay,
  normalizeTokens,
  periodRange,
  rowTokenTotal,
} from "./analytics.js";
import { canonicalProject, isRollupSession, projectKey } from "./projects.js";
import { ANALYSIS_METRICS, buildGroupedSeries, metricOfRow } from "./series.js";

export const AGENT_PERIODS = ["day", "week", "month", "all"];
export const AGENT_METRICS = ANALYSIS_METRICS;
const SESSION_LIMIT = 60;
const PROJECT_BREAKDOWN_LIMIT = 25;
const MODEL_BREAKDOWN_LIMIT = 20;
const PROJECT_FILTER_LIMIT = 60;

const num = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);

function tally() {
  return {
    sessions: new Set(),
    projects: new Set(),
    models: new Set(),
    machines: new Set(),
    requests: 0,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    cost: 0,
    busyMs: 0,
    rollupTokens: 0,
    rollupRequests: 0,
    rollupCost: 0,
    firstMs: 0,
    lastMs: 0,
  };
}

function add(into, row, tokens) {
  const rollup = isRollupSession(row.session);
  if (row.session && !rollup) into.sessions.add(row.session);
  const pKey = projectKey(row.project);
  if (pKey && !rollup) into.projects.add(pKey);
  if (row.model && row.model !== "unknown") into.models.add(row.model);
  into.machines.add(row.machine ?? null);

  const tk = normalizeTokens(row.tokens);
  const reqs = num(row.messages);
  const cost = num(row.cost);
  into.requests += reqs;
  into.tokens += tokens;
  into.input += tk.input;
  into.output += tk.output;
  into.cacheRead += tk.cacheRead;
  into.cacheWrite += tk.cacheWrite;
  into.reasoning += tk.reasoning;
  into.cost += cost;
  into.busyMs += num(row.busyMs);
  if (rollup) {
    into.rollupTokens += tokens;
    into.rollupRequests += reqs;
    into.rollupCost += cost;
  }
  const first = num(row.firstMs);
  const last = num(row.lastMs);
  if (first && (!into.firstMs || first < into.firstMs)) into.firstMs = first;
  if (last > into.lastMs) into.lastMs = last;
}

function plain(entry) {
  const inputSide = entry.input + entry.cacheRead;
  const machines = [...entry.machines].sort((a, b) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)));
  return {
    sessions: entry.sessions.size,
    projectCount: entry.projects.size,
    modelCount: entry.models.size,
    machines,
    requests: entry.requests,
    tokens: entry.tokens,
    input: entry.input,
    output: entry.output,
    cacheRead: entry.cacheRead,
    cacheWrite: entry.cacheWrite,
    reasoning: entry.reasoning,
    cost: entry.cost,
    busyMs: entry.busyMs,
    avgTokensPerReq: entry.requests > 0 ? Math.round(entry.tokens / entry.requests) : 0,
    avgCostPerReq: entry.requests > 0 ? entry.cost / entry.requests : 0,
    cacheHitRate: inputSide > 0 ? entry.cacheRead / inputSide : null,
    rollupTokens: entry.rollupTokens,
    rollupRequests: entry.rollupRequests,
    rollupCost: entry.rollupCost,
    firstMs: entry.firstMs || null,
    lastMs: entry.lastMs || null,
  };
}

function entryMetric(entry, metric) {
  if (metric === "cost") return entry.cost;
  if (metric === "requests") return entry.requests;
  if (metric === "active") return entry.busyMs;
  return entry.tokens;
}

function sorterFor(metric) {
  return (a, b) => (
    entryMetric(b, metric) - entryMetric(a, metric)
    || b.tokens - a.tokens
    || b.requests - a.requests
    || String(a.id ?? a.name ?? "").localeCompare(String(b.id ?? b.name ?? ""))
  );
}

/** Agents ranked by the selected metric across all scoped rows. */
export function agentList(rows, includeCache = true, metric = "tokens") {
  const agents = new Map();
  for (const row of rows ?? []) {
    const id = row.harness || "unknown";
    let entry = agents.get(id);
    if (!entry) {
      entry = { id, total: tally(), models: new Map() };
      agents.set(id, entry);
    }
    const tokens = rowTokenTotal(row, includeCache);
    const weight = metricOfRow(row, metric, includeCache) || num(row.messages) || 1;
    add(entry.total, row, tokens);
    const model = row.model || "unknown";
    entry.models.set(model, (entry.models.get(model) ?? 0) + weight);
  }

  let totalValue = 0;
  const list = [...agents.values()].map((entry) => {
    const p = plain(entry.total);
    const value = entryMetric(p, metric);
    totalValue += value;
    const topModels = [...entry.models.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([name]) => name);
    return {
      id: entry.id,
      topModels,
      ...p,
      value,
      share: 0,
    };
  }).sort(sorterFor(metric));

  for (const item of list) {
    item.share = totalValue > 0 ? item.value / totalValue : 0;
  }

  return { list, totalValue };
}

/** Deep-dive for one selected agent: KPIs, token composition, model trend, projects, models, sessions. */
export function agentDetail(rows, agentId, includeCache = true, options = {}) {
  const metric = AGENT_METRICS.includes(options.metric) ? options.metric : "tokens";
  const total = tally();
  const projects = new Map();
  const projectNames = new Map();
  const models = new Map();
  const sessions = new Map();
  const matchedRows = [];

  for (const row of rows ?? []) {
    if ((row.harness || "unknown") !== agentId) continue;
    matchedRows.push(row);
    const tokens = rowTokenTotal(row, includeCache);
    const weight = metricOfRow(row, metric, includeCache) || num(row.messages) || 1;
    add(total, row, tokens);

    const model = row.model || "unknown";
    if (!models.has(model)) models.set(model, tally());
    add(models.get(model), row, tokens);

    const rollup = isRollupSession(row.session);
    const proj = canonicalProject(row.project);
    if (proj.key && !rollup) {
      if (!projects.has(proj.key)) projects.set(proj.key, tally());
      add(projects.get(proj.key), row, tokens);
      if (!projectNames.has(proj.key)) projectNames.set(proj.key, new Map());
      const nm = projectNames.get(proj.key);
      nm.set(proj.name, (nm.get(proj.name) ?? 0) + weight);
    }

    if (!row.session || rollup) continue;
    let session = sessions.get(row.session);
    if (!session) {
      session = {
        id: row.session,
        machine: row.machine ?? null,
        firstDay: row.day,
        projectKey: proj.key,
        projectName: proj.name,
        models: new Map(),
        total: tally(),
      };
      sessions.set(row.session, session);
    } else if (!session.projectKey && proj.key) {
      session.projectKey = proj.key;
      session.projectName = proj.name;
    }
    add(session.total, row, tokens);
    if (isDay(row.day) && row.day < session.firstDay) session.firstDay = row.day;
    session.models.set(model, (session.models.get(model) ?? 0) + num(row.messages));
  }

  if (total.requests === 0 && total.tokens === 0 && total.cost === 0) return null;

  const totalsPlain = plain(total);
  const totalMetric = entryMetric(totalsPlain, metric);

  const projectTotalMetric = [...projects.values()].reduce((sum, e) => sum + entryMetric(plain(e), metric), 0);
  const projectList = [...projects.entries()].map(([key, entry]) => {
    const p = plain(entry);
    const value = entryMetric(p, metric);
    const nameMap = projectNames.get(key);
    const name = nameMap
      ? [...nameMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? key
      : key;
    return {
      key,
      name,
      ...p,
      value,
      share: projectTotalMetric > 0 ? value / projectTotalMetric : 0,
    };
  }).sort(sorterFor(metric)).slice(0, PROJECT_BREAKDOWN_LIMIT);

  const modelList = [...models.entries()].map(([name, entry]) => {
    const p = plain(entry);
    const value = entryMetric(p, metric);
    return {
      name,
      ...p,
      value,
      share: totalMetric > 0 ? value / totalMetric : 0,
    };
  }).sort(sorterFor(metric)).slice(0, MODEL_BREAKDOWN_LIMIT);

  const sessionList = [...sessions.values()].map((session) => {
    const ranked = [...session.models.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
    return {
      id: session.id,
      machine: session.machine,
      firstDay: session.firstDay,
      projectKey: session.projectKey,
      projectName: session.projectName,
      model: ranked[0] ?? "unknown",
      otherModels: Math.max(0, ranked.length - 1),
      ...plain(session.total),
    };
  }).sort((a, b) => (b.lastMs ?? 0) - (a.lastMs ?? 0) || b.firstDay.localeCompare(a.firstDay) || a.id.localeCompare(b.id));

  const trend = options.today
    ? buildGroupedSeries(matchedRows, {
      groupKey: (row) => row.model || "unknown",
      labelOf: (name) => name,
      period: options.period ?? "all",
      startDay: options.range?.start,
      endDay: options.range?.end ?? options.today,
      today: options.today,
      weekStartsOn: options.weekStartsOn,
      metric,
      includeCache,
      limit: 6,
    })
    : null;

  const compTotal = totalsPlain.input + totalsPlain.output + totalsPlain.cacheWrite + totalsPlain.cacheRead;
  const composition = {
    input: totalsPlain.input,
    output: totalsPlain.output,
    cacheWrite: totalsPlain.cacheWrite,
    cacheRead: totalsPlain.cacheRead,
    reasoning: totalsPlain.reasoning,
    total: compTotal,
  };

  return {
    id: agentId,
    ...totalsPlain,
    composition,
    trend,
    projects: projectList,
    models: modelList,
    sessionList: sessionList.slice(0, SESSION_LIMIT),
    sessionCount: sessionList.length,
  };
}

/** The Agents workspace for the chosen period, project filter, metric, and selected agent. */
export function deriveAgents(rows, options = {}) {
  const today = isDay(options.today) ? options.today : null;
  if (!today) return null;
  const period = AGENT_PERIODS.includes(options.period) ? options.period : "all";
  const metric = AGENT_METRICS.includes(options.metric) ? options.metric : "tokens";
  const projectFilter = typeof options.project === "string" && options.project && options.project !== "all"
    ? options.project.toLowerCase()
    : "all";
  const includeCache = options.includeCache !== false;
  const range = periodRange(period, { today, weekStartsOn: options.weekStartsOn });

  const inRange = filterRowsByRange(rows, range);

  // Build project filter dropdown options from canonical non-rollup rows in range.
  const projMap = new Map();
  const projNames = new Map();
  for (const row of inRange) {
    if (isRollupSession(row.session)) continue;
    const proj = canonicalProject(row.project);
    if (!proj.key) continue;
    const weight = metricOfRow(row, metric, includeCache) || num(row.messages) || 1;
    if (!projMap.has(proj.key)) projMap.set(proj.key, tally());
    add(projMap.get(proj.key), row, rowTokenTotal(row, includeCache));
    if (!projNames.has(proj.key)) projNames.set(proj.key, new Map());
    const nm = projNames.get(proj.key);
    nm.set(proj.name, (nm.get(proj.name) ?? 0) + weight);
  }
  const projectOptions = [...projMap.entries()].map(([key, entry]) => {
    const p = plain(entry);
    const nm = projNames.get(key);
    const name = nm ? [...nm.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? key : key;
    return {
      key,
      name,
      tokens: p.tokens,
      cost: p.cost,
      requests: p.requests,
      busyMs: p.busyMs,
      sessions: p.sessions,
      value: entryMetric(p, metric),
    };
  }).sort(sorterFor(metric)).slice(0, PROJECT_FILTER_LIMIT);

  const scoped = projectFilter === "all"
    ? inRange
    : inRange.filter((row) => !isRollupSession(row.session) && projectKey(row.project) === projectFilter);

  const { list, totalValue } = agentList(scoped, includeCache, metric);
  const selected = list.find((agent) => agent.id === options.selected)?.id ?? list[0]?.id ?? null;

  const series = buildGroupedSeries(scoped, {
    groupKey: (row) => row.harness || "unknown",
    labelOf: (id) => id,
    period,
    startDay: range.start,
    endDay: range.end,
    today,
    weekStartsOn: options.weekStartsOn,
    metric,
    includeCache,
    limit: 6,
  });

  // Each agent's tokens over the last 30 days, whatever the period: the trend
  // legend ranks agents by it.
  const monthTokens = {};
  const monthRange = periodRange("month", { today, weekStartsOn: options.weekStartsOn });
  for (const row of filterRowsByRange(rows, monthRange)) {
    if (projectFilter !== "all" && (isRollupSession(row.session) || projectKey(row.project) !== projectFilter)) continue;
    const key = row.harness || "unknown";
    monthTokens[key] = (monthTokens[key] ?? 0) + rowTokenTotal(row, includeCache);
  }

  const summary = {
    totalAgents: list.length,
    totalTokens: list.reduce((sum, a) => sum + a.tokens, 0),
    totalCost: list.reduce((sum, a) => sum + a.cost, 0),
    totalRequests: list.reduce((sum, a) => sum + a.requests, 0),
    totalSessions: list.reduce((sum, a) => sum + a.sessions, 0),
    totalBusyMs: list.reduce((sum, a) => sum + a.busyMs, 0),
    rollupTokens: list.reduce((sum, a) => sum + a.rollupTokens, 0),
    rollupRequests: list.reduce((sum, a) => sum + a.rollupRequests, 0),
    totalValue,
  };

  return {
    period,
    metric,
    projectFilter,
    projectOptions,
    range: { start: range.start, end: range.end },
    includeCache,
    summary,
    series,
    monthTokens,
    list,
    selected,
    detail: selected
      ? agentDetail(scoped, selected, includeCache, {
        metric,
        period,
        range,
        today,
        weekStartsOn: options.weekStartsOn,
      })
      : null,
  };
}
