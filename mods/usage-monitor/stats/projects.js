// Project tracking & analytics for the Stats dashboard:
// - Canonicalizes checkout paths across machines, OSes, git worktrees, venvs,
//   and inner source directories so one project counts once while preserving
//   transparent subpath attribution.
// - Ranks projects by tokens, cost, turns, or active time, builds an adaptive
//   stacked trend chart over the selected period, and produces a bounded
//   deep-dive for the chosen project (KPIs, agent-stacked mini-trend, agents,
//   models, subpaths, and recent sessions).
//
// Pure functions over snapshot rows (one row per machine, day, session and
// model). Runs in the Node presentation helper; QuickJS receives only the
// bounded result.
import {
  filterRowsByRange,
  isDay,
  normalizeTokens,
  periodRange,
  projectName,
  rowTokenTotal,
} from "./analytics.js";
import { ANALYSIS_METRICS, buildGroupedSeries, metricOfRow } from "./series.js";

export const PROJECT_PERIODS = ["day", "week", "month", "all"];
export const PROJECT_METRICS = ANALYSIS_METRICS;
const LIST_LIMIT = 100;
const SESSION_LIMIT = 60;
const BREAKDOWN_LIMIT = 20;
const SUBPATH_LIMIT = 12;

const num = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);
// Imported daily rollups carry no session or project.
export const isRollupSession = (session) => /(^|[:/])rollup-/.test(String(session ?? ""));

// Workspace containers above actual project repositories.
const WORKSPACE_CONTAINERS = new Set([
  "workspace",
  "workspaces",
  "work",
  "github",
  "projects",
  "repos",
  "code",
  "dev",
  "zoom",
  "program",
  "programs",
  "documents",
  "desktop",
  "downloads",
]);

// Internal tooling, worktree, dependency, and source subdirectories that roll
// up into their enclosing project root.
const INTERNAL_SUBDIRS = new Set([
  ".claude",
  ".worktrees",
  ".git",
  ".venv",
  "venv",
  "node_modules",
  "__pycache__",
  ".tox",
  ".pytest_cache",
  "src",
  "src-tauri",
  "packages",
  "apps",
  "mods",
  "crates",
  "examples",
  "docs",
  "third_party",
  "web",
  "lib",
  "tests",
  "test",
  "scripts",
  "dist",
  "build",
  "target",
]);

/**
 * Resolves a raw filesystem path into a canonical project identity while
 * preserving any rolled-up internal subpath for transparent inspection.
 */
export function canonicalProject(rawPath) {
  if (!rawPath || rawPath === "unknown") {
    return { key: null, name: null, kind: "unknown", rootPath: null, subpath: null };
  }
  const norm = String(rawPath).trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!norm || norm.toLowerCase() === "unknown") {
    return { key: null, name: null, kind: "unknown", rootPath: null, subpath: null };
  }

  // Home directory root across macOS, Linux, and Windows.
  if (/^(?:[a-zA-Z]:)?\/(?:Users|home)\/[^/]+$/i.test(norm)) {
    return { key: "~", name: "~", kind: "home", rootPath: norm, subpath: null };
  }

  // Codex Desktop scratch chat folders (Documents/Codex/YYYY-MM-DD/new-chat).
  const codexMatch = /^(.*\/Documents\/Codex)(?:\/(.+))?$/i.exec(norm);
  if (codexMatch) {
    return {
      key: "codex-chats",
      name: "Codex Chats",
      kind: "scratch",
      rootPath: codexMatch[1],
      subpath: codexMatch[2] || null,
    };
  }

  // OS temporary directories.
  if (
    /^(?:\/private)?\/(?:tmp|var\/folders)(?:\/|$)/i.test(norm)
    || /^[a-zA-Z]:\/Users\/[^/]+\/AppData\/Local\/Temp(?:\/|$)/i.test(norm)
  ) {
    return { key: "temp", name: "Temp", kind: "temp", rootPath: norm, subpath: null };
  }

  const parts = norm.split("/").filter(Boolean);
  if (parts.length === 0) {
    return { key: null, name: null, kind: "unknown", rootPath: null, subpath: null };
  }

  let startIdx = 0;
  if (/^[a-zA-Z]:$/.test(parts[0])) startIdx = 1;
  if (
    (parts[startIdx]?.toLowerCase() === "users" || parts[startIdx]?.toLowerCase() === "home")
    && parts[startIdx + 1]
  ) {
    startIdx += 2;
  }

  // Advance past generic workspace container directories while leaving at least
  // one final segment so direct workspace-level sessions remain intact.
  let rootIdx = startIdx;
  while (rootIdx < parts.length - 1 && WORKSPACE_CONTAINERS.has(parts[rootIdx].toLowerCase())) {
    rootIdx += 1;
  }

  // Roll up internal subdirs (worktrees, venvs, src, packages, mods, etc.) into
  // their enclosing project directory.
  let cutIdx = parts.length;
  for (let i = rootIdx + 1; i < parts.length; i += 1) {
    if (INTERNAL_SUBDIRS.has(parts[i].toLowerCase())) {
      cutIdx = i;
      break;
    }
  }

  const rootParts = parts.slice(0, cutIdx);
  const subParts = parts.slice(cutIdx);
  const name = rootParts[rootParts.length - 1] || projectName(rawPath);
  const rootPath = (norm.startsWith("/") ? "/" : "") + rootParts.join("/");
  return {
    key: name.toLowerCase(),
    name,
    kind: "repo",
    rootPath,
    subpath: subParts.length ? subParts.join("/") : null,
  };
}

/**
 * One key per canonical project checkout, so the same repository across
 * machines, operating systems, worktrees, or inner source subdirectories counts
 * once. Rows without a project have no key.
 */
export function projectKey(path) {
  return canonicalProject(path).key;
}

function tally() {
  return {
    sessions: new Set(),
    requests: 0,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    cost: 0,
    busyMs: 0,
    firstMs: 0,
    lastMs: 0,
  };
}

function add(into, row, tokens) {
  if (row.session && !isRollupSession(row.session)) into.sessions.add(row.session);
  const tk = normalizeTokens(row.tokens);
  into.requests += num(row.messages);
  into.tokens += tokens;
  into.input += tk.input;
  into.output += tk.output;
  into.cacheRead += tk.cacheRead;
  into.cacheWrite += tk.cacheWrite;
  into.reasoning += tk.reasoning;
  into.cost += num(row.cost);
  into.busyMs += num(row.busyMs);
  const first = num(row.firstMs);
  const last = num(row.lastMs);
  if (first && (!into.firstMs || first < into.firstMs)) into.firstMs = first;
  if (last > into.lastMs) into.lastMs = last;
}

function plain(entry) {
  return {
    sessions: entry.sessions.size,
    requests: entry.requests,
    tokens: entry.tokens,
    input: entry.input,
    output: entry.output,
    cacheRead: entry.cacheRead,
    cacheWrite: entry.cacheWrite,
    reasoning: entry.reasoning,
    cost: entry.cost,
    busyMs: entry.busyMs,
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
    || String(a.name ?? "").localeCompare(String(b.name ?? ""))
  );
}

function breakdown(map, metric, totalMetric = 0, limit = BREAKDOWN_LIMIT) {
  const sorted = [...map.entries()]
    .map(([name, entry]) => {
      const p = plain(entry);
      const value = entryMetric(p, metric);
      return {
        name,
        ...p,
        value,
        share: totalMetric > 0 ? value / totalMetric : 0,
      };
    })
    .sort(sorterFor(metric));
  return limit > 0 ? sorted.slice(0, limit) : sorted;
}

/** Projects ranked by the chosen metric (default turns for legacy callers), each with its agents. */
export function projectList(rows, includeCache = true, metric = "requests") {
  const projects = new Map();
  const unknown = tally();

  for (const row of rows ?? []) {
    const tokens = rowTokenTotal(row, includeCache);
    const info = canonicalProject(row.project);
    if (!info.key) {
      add(unknown, row, tokens);
      continue;
    }
    let project = projects.get(info.key);
    if (!project) {
      project = {
        key: info.key,
        kind: info.kind,
        names: new Map(),
        paths: new Map(),
        agents: new Map(),
        machines: new Set(),
        total: tally(),
      };
      projects.set(info.key, project);
    }
    const weight = metricOfRow(row, metric, includeCache) || num(row.messages) || 1;
    add(project.total, row, tokens);
    project.names.set(info.name, (project.names.get(info.name) ?? 0) + weight);
    project.paths.set(row.project, (project.paths.get(row.project) ?? 0) + weight);
    const agent = row.harness || "unknown";
    if (!project.agents.has(agent)) project.agents.set(agent, tally());
    add(project.agents.get(agent), row, tokens);
    project.machines.add(row.machine ?? null);
  }

  let attributedTotal = 0;
  const built = [...projects.values()].map((project) => {
    const p = plain(project.total);
    const value = entryMetric(p, metric);
    attributedTotal += value;
    const bestName = [...project.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? project.key;
    const agentEntries = breakdown(project.agents, metric, value, 0);
    const machines = [...project.machines].sort((a, b) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)));
    return {
      key: project.key,
      name: bestName,
      kind: project.kind,
      paths: [...project.paths.entries()].sort((a, b) => b[1] - a[1]).map(([pStr]) => pStr),
      agents: agentEntries.map((entry) => entry.name),
      agentShares: agentEntries.map((entry) => ({
        name: entry.name,
        value: entry.value,
        share: entry.share,
        tokens: entry.tokens,
        cost: entry.cost,
        requests: entry.requests,
        busyMs: entry.busyMs,
      })),
      machines,
      ...p,
      value,
      share: 0,
    };
  }).sort(sorterFor(metric));

  for (const item of built) {
    item.share = attributedTotal > 0 ? item.value / attributedTotal : 0;
  }

  const unknownPlain = plain(unknown);
  return {
    list: built,
    attributedTotal,
    unknownRequests: unknownPlain.requests,
    unknownTokens: unknownPlain.tokens,
    unknownCost: unknownPlain.cost,
    unknownBusyMs: unknownPlain.busyMs,
    unknownSessions: unknownPlain.sessions,
  };
}

/** One project: totals, agent-stacked mini-trend, agents, models, subpaths and newest sessions. */
export function projectDetail(rows, key, includeCache = true, options = {}) {
  const metric = PROJECT_METRICS.includes(options.metric) ? options.metric : "requests";
  const total = tally();
  const agents = new Map();
  const models = new Map();
  const sessions = new Map();
  const subpaths = new Map();
  const paths = new Map();
  const machines = new Set();
  const matchedRows = [];

  for (const row of rows ?? []) {
    const info = canonicalProject(row.project);
    if (info.key !== key) continue;
    matchedRows.push(row);
    const tokens = rowTokenTotal(row, includeCache);
    const weight = metricOfRow(row, metric, includeCache) || num(row.messages) || 1;
    add(total, row, tokens);
    paths.set(row.project, (paths.get(row.project) ?? 0) + weight);
    machines.add(row.machine ?? null);

    const subpathKey = info.subpath || "__root__";
    if (!subpaths.has(subpathKey)) subpaths.set(subpathKey, tally());
    add(subpaths.get(subpathKey), row, tokens);

    const agent = row.harness || "unknown";
    if (!agents.has(agent)) agents.set(agent, tally());
    add(agents.get(agent), row, tokens);

    const model = row.model || "unknown";
    if (!models.has(model)) models.set(model, tally());
    add(models.get(model), row, tokens);

    if (!row.session || isRollupSession(row.session)) continue;
    let session = sessions.get(row.session);
    if (!session) {
      session = {
        id: row.session,
        agent,
        machine: row.machine ?? null,
        firstDay: row.day,
        models: new Map(),
        subpaths: new Map(),
        total: tally(),
      };
      sessions.set(row.session, session);
    }
    add(session.total, row, tokens);
    if (isDay(row.day) && row.day < session.firstDay) session.firstDay = row.day;
    session.models.set(model, (session.models.get(model) ?? 0) + num(row.messages));
    if (info.subpath) session.subpaths.set(info.subpath, (session.subpaths.get(info.subpath) ?? 0) + num(row.messages));
  }

  if (total.requests === 0 && total.tokens === 0 && total.cost === 0) return null;

  const totalsPlain = plain(total);
  const totalMetric = entryMetric(totalsPlain, metric);

  const sessionList = [...sessions.values()].map((session) => {
    const ranked = [...session.models.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
    const topSubpath = [...session.subpaths.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return {
      id: session.id,
      agent: session.agent,
      machine: session.machine,
      firstDay: session.firstDay,
      model: ranked[0] ?? "unknown",
      otherModels: Math.max(0, ranked.length - 1),
      subpath: topSubpath,
      ...plain(session.total),
    };
  }).sort((a, b) => (b.lastMs ?? 0) - (a.lastMs ?? 0) || b.firstDay.localeCompare(a.firstDay) || a.id.localeCompare(b.id));

  const trend = options.today
    ? buildGroupedSeries(matchedRows, {
      groupKey: (row) => row.harness || "unknown",
      labelOf: (id) => id,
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

  const subpathList = breakdown(subpaths, metric, totalMetric, SUBPATH_LIMIT);
  const orderedMachines = [...machines].sort((a, b) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)));

  return {
    key,
    paths: [...paths.entries()].sort((a, b) => b[1] - a[1]).map(([pStr]) => pStr),
    machines: orderedMachines,
    ...totalsPlain,
    agentCount: agents.size,
    modelCount: models.size,
    avgTokensPerReq: totalsPlain.requests > 0 ? Math.round(totalsPlain.tokens / totalsPlain.requests) : 0,
    agents: breakdown(agents, metric, totalMetric, BREAKDOWN_LIMIT),
    models: breakdown(models, metric, totalMetric, BREAKDOWN_LIMIT),
    subpaths: subpathList,
    trend,
    sessionList: sessionList.slice(0, SESSION_LIMIT),
    sessionCount: sessionList.length,
  };
}

/** The Projects workspace for the chosen period, agent filter, metric, and selected project. */
export function deriveProjects(rows, options = {}) {
  const today = isDay(options.today) ? options.today : null;
  if (!today) return null;
  const period = PROJECT_PERIODS.includes(options.period) ? options.period : "all";
  const metric = PROJECT_METRICS.includes(options.metric) ? options.metric : "tokens";
  const agentFilter = typeof options.agent === "string" && options.agent && options.agent !== "all"
    ? options.agent
    : "all";
  const includeCache = options.includeCache !== false;
  const range = periodRange(period, { today, weekStartsOn: options.weekStartsOn });

  const inRange = filterRowsByRange(rows, range);
  let rollupTokens = 0;
  let rollupRequests = 0;
  const eventRows = [];
  for (const row of inRange) {
    if (isRollupSession(row.session)) {
      rollupTokens += rowTokenTotal(row, includeCache);
      rollupRequests += num(row.messages);
    } else {
      eventRows.push(row);
    }
  }

  // Agent filter options (from all non-rollup rows with a canonical project in range).
  const agentMap = new Map();
  for (const row of eventRows) {
    if (!projectKey(row.project)) continue;
    const id = row.harness || "unknown";
    if (!agentMap.has(id)) agentMap.set(id, tally());
    add(agentMap.get(id), row, rowTokenTotal(row, includeCache));
  }
  const agentOptions = breakdown(agentMap, metric, 0, 0).map((entry) => ({
    id: entry.name,
    tokens: entry.tokens,
    cost: entry.cost,
    requests: entry.requests,
    busyMs: entry.busyMs,
    sessions: entry.sessions,
    value: entry.value,
  }));

  const scoped = agentFilter === "all"
    ? eventRows
    : eventRows.filter((row) => (row.harness || "unknown") === agentFilter);

  const {
    list,
    attributedTotal,
    unknownRequests,
    unknownTokens,
    unknownCost,
    unknownBusyMs,
    unknownSessions,
  } = projectList(scoped, includeCache, metric);

  const selected = list.find((project) => project.key === options.selected)?.key ?? list[0]?.key ?? null;
  const shown = list.slice(0, LIST_LIMIT);
  if (selected && !shown.some((project) => project.key === selected)) {
    shown.push(list.find((project) => project.key === selected));
  }

  const nameByKey = new Map(list.map((project) => [project.key, project.name]));
  const attributedRows = scoped.filter((row) => Boolean(projectKey(row.project)));
  const series = buildGroupedSeries(attributedRows, {
    groupKey: (row) => projectKey(row.project),
    labelOf: (key) => nameByKey.get(key) ?? key,
    period,
    startDay: range.start,
    endDay: range.end,
    today,
    weekStartsOn: options.weekStartsOn,
    metric,
    includeCache,
    limit: 6,
  });

  const summary = {
    totalProjects: list.length,
    totalTokens: list.reduce((sum, p) => sum + p.tokens, 0),
    totalCost: list.reduce((sum, p) => sum + p.cost, 0),
    totalRequests: list.reduce((sum, p) => sum + p.requests, 0),
    totalSessions: list.reduce((sum, p) => sum + p.sessions, 0),
    totalBusyMs: list.reduce((sum, p) => sum + p.busyMs, 0),
    attributedTotal,
    unknownRequests,
    unknownTokens,
    unknownCost,
    unknownBusyMs,
    unknownSessions,
    rollupTokens,
    rollupRequests,
  };

  return {
    period,
    metric,
    agentFilter,
    agentOptions,
    range: { start: range.start, end: range.end },
    includeCache,
    summary,
    series,
    list: shown,
    count: list.length,
    unknownRequests,
    selected,
    detail: selected
      ? projectDetail(scoped, selected, includeCache, {
        metric,
        period,
        range,
        today,
        weekStartsOn: options.weekStartsOn,
      })
      : null,
  };
}
