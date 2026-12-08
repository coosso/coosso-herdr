// Spend analysis for the Stats dashboard: where the money goes, how fast it
// goes this month, which sessions and projects cost the most, when it is spent
// and how well each tool uses the prompt cache.
//
// Pure functions over snapshot rows (one row per machine, day, session and
// model). It runs in the Node presentation helper; QuickJS receives only the
// bounded result.
import { addDays, filterRowsByRange, formatCost, formatInt, isDay, parseDay, periodRange, projectName } from "./analytics.js";

export const SPEND_PERIODS = ["day", "week", "month", "all"];
export const COST_PARTS = ["input", "output", "cacheRead", "cacheWrite"];
const SESSION_LIMIT = 10;
const PROJECT_LIMIT = 8;
const MODEL_LIMIT = 6;
// The hours counted as "late night" in the time-of-day summary: 22:00–05:59.
const NIGHT_HOURS = new Set([22, 23, 0, 1, 2, 3, 4, 5]);

const num = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);
const zeroParts = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, other: 0 });

/** Shares of a list-price estimate, scaled so they add up to the recorded cost. */
export function costParts(row, rate) {
  const tokens = row?.tokens ?? {};
  const cost = num(row?.cost);
  const parts = zeroParts();
  if (!rate) {
    parts.other = cost;
    return { parts, saved: 0 };
  }
  const listed = {
    input: (num(tokens.input) * num(rate.input)) / 1e6,
    output: (num(tokens.output) * num(rate.output)) / 1e6,
    cacheRead: (num(tokens.cacheRead) * num(rate.cacheRead)) / 1e6,
    cacheWrite: (num(tokens.cacheWrite) * num(rate.cacheWrite)) / 1e6,
  };
  const estimate = listed.input + listed.output + listed.cacheRead + listed.cacheWrite;
  if (estimate <= 0) {
    parts.other = cost;
    return { parts, saved: 0 };
  }
  // A row without a recorded cost (a subscription source) keeps list prices.
  const scale = cost > 0 ? cost / estimate : 1;
  for (const key of COST_PARTS) parts[key] = listed[key] * scale;
  const discount = Math.max(0, num(rate.input) - num(rate.cacheRead));
  return { parts, saved: ((num(tokens.cacheRead) * discount) / 1e6) * scale };
}

function addParts(into, parts) {
  for (const key of Object.keys(into)) into[key] += parts[key] ?? 0;
}

function partsTotal(parts) {
  return Object.values(parts).reduce((sum, value) => sum + value, 0);
}

function rowCost(row, rate) {
  const cost = num(row?.cost);
  if (cost > 0 || !rate) return cost;
  return partsTotal(costParts(row, rate).parts);
}

function monthStart(day) {
  return `${day.slice(0, 7)}-01`;
}

function daysInMonthOf(day) {
  const date = parseDay(day);
  return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

function previousMonthStart(day) {
  const date = parseDay(monthStart(day));
  date.setMonth(date.getMonth() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-01`;
}

/** This calendar month day by day, last month to the same day, and a month-end forecast. */
export function monthPace(rows, rates, today) {
  const start = monthStart(today);
  const length = daysInMonthOf(today);
  const todayIndex = Number(today.slice(8, 10));
  const lastStart = previousMonthStart(today);
  const lastLength = daysInMonthOf(lastStart);
  const lastSameDay = `${lastStart.slice(0, 8)}${String(Math.min(todayIndex, lastLength)).padStart(2, "0")}`;
  const lastEnd = `${lastStart.slice(0, 8)}${String(lastLength).padStart(2, "0")}`;
  const weekStart = addDays(today, -7);
  const weekEnd = addDays(today, -1);

  const daily = new Map();
  let lastToDate = 0;
  let lastTotal = 0;
  let lastWeek = 0;
  let firstDay = null;
  for (const row of rows ?? []) {
    const day = row?.day;
    if (!isDay(day)) continue;
    if (!firstDay || day < firstDay) firstDay = day;
    const cost = rowCost(row, rates?.[row.model]);
    if (cost <= 0) continue;
    if (day >= start && day <= today) daily.set(day, (daily.get(day) ?? 0) + cost);
    if (day >= lastStart && day <= lastEnd) {
      lastTotal += cost;
      if (day <= lastSameDay) lastToDate += cost;
    }
    if (day >= weekStart && day <= weekEnd) lastWeek += cost;
  }

  const days = [];
  let toDate = 0;
  for (let index = 1; index <= length; index += 1) {
    const day = `${start.slice(0, 8)}${String(index).padStart(2, "0")}`;
    const cost = daily.get(day) ?? 0;
    if (index <= todayIndex) toDate += cost;
    days.push({ day, cost, today: index === todayIndex, future: index > todayIndex });
  }
  // The pace comes from the seven full days before today; a ledger younger than
  // that averages over the days it has.
  const knownDays = firstDay ? Math.min(7, Math.max(0, Math.round((parseDay(today) - parseDay(firstDay)) / 86_400_000))) : 0;
  const dailyAverage = knownDays > 0 ? lastWeek / knownDays : 0;
  const remaining = length - todayIndex;
  return {
    month: today.slice(0, 7),
    lastMonth: lastStart.slice(0, 7),
    days,
    toDate,
    lastToDate,
    lastTotal,
    hasLastMonth: Boolean(firstDay && firstDay <= lastSameDay),
    dailyAverage,
    averageDays: knownDays,
    forecast: toDate + dailyAverage * remaining,
    remainingDays: remaining,
  };
}

/** Cost split into input, output, cache reads and writes, overall and per model. */
export function costComposition(rows, rates) {
  const total = zeroParts();
  let saved = 0;
  const models = new Map();
  for (const row of rows ?? []) {
    const rate = rates?.[row.model];
    const split = costParts(row, rate);
    addParts(total, split.parts);
    saved += split.saved;
    const name = row.model || "unknown";
    let model = models.get(name);
    if (!model) {
      model = { name, provider: row.provider ?? "", parts: zeroParts(), cost: 0, priced: Boolean(rate) };
      models.set(name, model);
    }
    addParts(model.parts, split.parts);
  }
  const ranked = [...models.values()]
    .map((model) => ({ ...model, cost: partsTotal(model.parts) }))
    .filter((model) => model.cost > 0)
    .sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name));
  return {
    parts: total,
    cost: partsTotal(total),
    saved,
    models: ranked.slice(0, MODEL_LIMIT),
    totalModels: ranked.length,
  };
}

/** Cache hit rate per tool: the share of prompt tokens (fresh, cached, written) read from cache. */
export function cacheByTool(rows, rates) {
  const tools = new Map();
  for (const row of rows ?? []) {
    const name = row.harness || "unknown";
    let tool = tools.get(name);
    if (!tool) {
      tool = { name, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, saved: 0 };
      tools.set(name, tool);
    }
    const tokens = row.tokens ?? {};
    tool.input += num(tokens.input);
    tool.cacheRead += num(tokens.cacheRead);
    tool.cacheWrite += num(tokens.cacheWrite);
    tool.output += num(tokens.output);
    const split = costParts(row, rates?.[row.model]);
    tool.cost += partsTotal(split.parts);
    tool.saved += split.saved;
  }
  return [...tools.values()]
    .map((tool) => {
      const prompt = tool.input + tool.cacheRead + tool.cacheWrite;
      return { ...tool, hitRate: prompt > 0 ? tool.cacheRead / prompt : null };
    })
    .filter((tool) => tool.input + tool.cacheRead + tool.output > 0)
    .sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name));
}

const isRollup = (session) => /(^|[:/])rollup-/.test(String(session ?? ""));

/** The sessions that cost the most, with their project, models and span. */
export function topSessions(rows, rates) {
  const sessions = new Map();
  let total = 0;
  for (const row of rows ?? []) {
    const cost = rowCost(row, rates?.[row.model]);
    total += cost;
    const key = row.session;
    if (!key || isRollup(key)) continue;
    let session = sessions.get(key);
    if (!session) {
      session = {
        id: key,
        harness: row.harness ?? "",
        machine: row.machine ?? null,
        project: "unknown",
        cost: 0,
        requests: 0,
        input: 0,
        cacheRead: 0,
        cacheWrite: 0,
        tokens: 0,
        firstMs: 0,
        lastMs: 0,
        firstDay: row.day,
        models: new Map(),
      };
      sessions.set(key, session);
    }
    if (session.project === "unknown" && row.project && row.project !== "unknown") session.project = row.project;
    session.cost += cost;
    session.requests += num(row.messages);
    session.input += num(row.tokens?.input);
    session.cacheRead += num(row.tokens?.cacheRead);
    session.cacheWrite += num(row.tokens?.cacheWrite);
    session.tokens += num(row.tokens?.total);
    if (row.day < session.firstDay) session.firstDay = row.day;
    const first = num(row.firstMs);
    const last = num(row.lastMs);
    if (first && (!session.firstMs || first < session.firstMs)) session.firstMs = first;
    if (last > session.lastMs) session.lastMs = last;
    const model = row.model || "unknown";
    session.models.set(model, (session.models.get(model) ?? 0) + cost);
  }
  const ranked = [...sessions.values()].filter((session) => session.cost > 0)
    .sort((a, b) => b.cost - a.cost || a.id.localeCompare(b.id));
  const top = ranked.slice(0, SESSION_LIMIT).map((session) => {
    const models = [...session.models.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
    const prompt = session.input + session.cacheRead + session.cacheWrite;
    return {
      id: session.id,
      harness: session.harness,
      machine: session.machine,
      project: session.project,
      projectName: session.project === "unknown" ? null : projectName(session.project),
      model: models[0] ?? "unknown",
      otherModels: models.length - 1,
      cost: session.cost,
      share: total > 0 ? session.cost / total : 0,
      requests: session.requests,
      tokens: session.tokens,
      hitRate: prompt > 0 ? session.cacheRead / prompt : null,
      firstMs: session.firstMs || null,
      durationMs: session.firstMs && session.lastMs > session.firstMs ? session.lastMs - session.firstMs : 0,
      firstDay: session.firstDay,
    };
  });
  const topCost = top.reduce((sum, session) => sum + session.cost, 0);
  return {
    entries: top,
    count: ranked.length,
    total,
    topShare: total > 0 ? topCost / total : 0,
    median: ranked.length ? ranked[Math.floor(ranked.length / 2)].cost : 0,
  };
}

/**
 * Projects by cost. A checkout is named by its folder, so the same repository
 * on two machines (or two operating systems) counts once.
 */
export function topProjects(rows, rates) {
  const projects = new Map();
  let total = 0;
  let unknown = 0;
  for (const row of rows ?? []) {
    const cost = rowCost(row, rates?.[row.model]);
    total += cost;
    if (!row.project || row.project === "unknown") {
      unknown += cost;
      continue;
    }
    const name = projectName(row.project);
    const key = name.toLowerCase();
    let project = projects.get(key);
    if (!project) {
      project = { name, cost: 0, tokens: 0, requests: 0, sessions: new Set(), paths: new Map(), days: new Set() };
      projects.set(key, project);
    }
    project.cost += cost;
    project.tokens += num(row.tokens?.total);
    project.requests += num(row.messages);
    if (row.session) project.sessions.add(row.session);
    if (isDay(row.day)) project.days.add(row.day);
    project.paths.set(row.project, (project.paths.get(row.project) ?? 0) + cost);
  }
  const ranked = [...projects.values()].filter((project) => project.cost > 0)
    .sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name));
  return {
    entries: ranked.slice(0, PROJECT_LIMIT).map((project) => ({
      name: project.name,
      cost: project.cost,
      share: total > 0 ? project.cost / total : 0,
      tokens: project.tokens,
      requests: project.requests,
      sessions: project.sessions.size,
      days: project.days.size,
      paths: [...project.paths.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([value]) => value),
    })),
    count: ranked.length,
    total,
    unknown,
  };
}

/** Cost by weekday and hour, rows ordered from the configured first weekday. */
export function hourGrid(rows, rates, weekStartsOn = 0) {
  const cells = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const hours = new Array(24).fill(0);
  let total = 0;
  let covered = 0;
  for (const row of rows ?? []) {
    const date = parseDay(row?.day);
    if (!date) continue;
    const rate = rates?.[row.model];
    const cost = rowCost(row, rate);
    total += cost;
    const hourly = row.hourly && typeof row.hourly === "object" ? row.hourly : null;
    if (!hourly) continue;
    const weekday = (date.getDay() - weekStartsOn + 7) % 7;
    // An hour slot carries its own recorded cost; spread a row's priced cost
    // over its hours by token share when the slots have none.
    const slots = Object.entries(hourly);
    const slotCost = slots.reduce((sum, [, slot]) => sum + num(slot?.cost), 0);
    const slotTokens = slots.reduce((sum, [, slot]) => sum + num(slot?.tokens?.total), 0);
    for (const [key, slot] of slots) {
      const hour = Number(key);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
      const value = slotCost > 0
        ? num(slot?.cost) * (cost / slotCost)
        : slotTokens > 0 ? cost * (num(slot?.tokens?.total) / slotTokens) : 0;
      cells[weekday][hour] += value;
      hours[hour] += value;
      covered += value;
    }
  }
  let max = 0;
  let peak = null;
  cells.forEach((row, weekday) => row.forEach((value, hour) => {
    if (value > max) {
      max = value;
      peak = { weekday, hour, cost: value };
    }
  }));
  const night = hours.reduce((sum, value, hour) => sum + (NIGHT_HOURS.has(hour) ? value : 0), 0);
  let peakHour = null;
  hours.forEach((value, hour) => {
    if (value > 0 && (peakHour === null || value > hours[peakHour])) peakHour = hour;
  });
  return {
    weekStartsOn,
    cells,
    hours,
    max,
    peak,
    peakHour,
    nightShare: covered > 0 ? night / covered : 0,
    coverage: total > 0 ? covered / total : 0,
  };
}

/** The whole spend section, for the chosen period and machine scope. */
export function deriveSpend(rows, options = {}) {
  const today = isDay(options.today) ? options.today : null;
  if (!today) return null;
  const period = SPEND_PERIODS.includes(options.period) ? options.period : "month";
  const weekStartsOn = options.weekStartsOn === 1 ? 1 : 0;
  const rates = options.rates && typeof options.rates === "object" ? options.rates : {};
  const range = periodRange(period, { today, weekStartsOn });
  const scoped = filterRowsByRange(rows, range);
  // Rows rolled up per day (imported history) carry no session, project or
  // hour; the views built on those say how far back they reach.
  const detailed = scoped.filter((row) => !isRollup(row.session));
  const detailStart = detailed.reduce((min, row) => (!min || row.day < min ? row.day : min), null);
  return {
    period,
    range: { start: range.start, end: range.end, label: range.label },
    pace: monthPace(rows, rates, today),
    composition: costComposition(scoped, rates),
    tools: cacheByTool(scoped, rates),
    sessions: topSessions(scoped, rates),
    projects: topProjects(detailed, rates),
    hours: hourGrid(detailed, rates, weekStartsOn),
    detailStart,
    hasRollups: detailed.length < scoped.length,
  };
}

const cell = (value) => String(value ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const share = (ratio) => `${Math.round((Number(ratio) || 0) * 100)}%`;
const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The Spend section of the Markdown export. */
export function spendMarkdown(spend) {
  if (!spend) return "";
  const lines = [];
  const pace = spend.pace;
  lines.push(`## Spend — ${spend.range?.label ?? "Selected period"}`, "");
  lines.push("| This month | Value |", "| --- | ---: |");
  lines.push(`| Month to date (${pace.month}) | ${formatCost(pace.toDate)} |`);
  if (pace.hasLastMonth) {
    lines.push(`| Last month, same days | ${formatCost(pace.lastToDate)} |`);
    lines.push(`| Last month, whole | ${formatCost(pace.lastTotal)} |`);
  }
  if (pace.averageDays > 0) {
    lines.push(`| Daily average (last ${pace.averageDays} days) | ${formatCost(pace.dailyAverage)} |`);
    lines.push(`| Month-end forecast | ${formatCost(pace.forecast)} |`);
  }
  lines.push("");

  const comp = spend.composition;
  if (comp.cost > 0) {
    lines.push("| Cost by token type | Cost | Share |", "| --- | ---: | ---: |");
    for (const [key, label] of [["output", "Output"], ["cacheRead", "Cache reads"], ["cacheWrite", "Cache writes"], ["input", "Input"], ["other", "Unpriced"]]) {
      if (comp.parts[key] > 0) lines.push(`| ${label} | ${formatCost(comp.parts[key])} | ${share(comp.parts[key] / comp.cost)} |`);
    }
    lines.push("", `Cache reads saved about ${formatCost(comp.saved)} at list prices.`, "");
  }

  if (spend.tools.length) {
    lines.push("| Tool | Cache hit rate | Cost |", "| --- | ---: | ---: |");
    for (const tool of spend.tools) {
      lines.push(`| ${cell(tool.name)} | ${tool.hitRate === null ? "—" : share(tool.hitRate)} | ${formatCost(tool.cost)} |`);
    }
    lines.push("");
  }

  const sessions = spend.sessions;
  if (sessions.entries.length) {
    lines.push(`Sessions: ${formatInt(sessions.count)} · top ${sessions.entries.length} are ${share(sessions.topShare)} of spend · median ${formatCost(sessions.median)}`, "");
    lines.push("| # | Project | Tool | Model | Started | Requests | Cost | Share |", "| ---: | --- | --- | --- | --- | ---: | ---: | ---: |");
    sessions.entries.forEach((entry, index) => {
      lines.push(`| ${index + 1} | ${cell(entry.projectName ?? "unknown")} | ${cell(entry.harness)} | ${cell(entry.model)} | ${entry.firstDay} | ${formatInt(entry.requests)} | ${formatCost(entry.cost)} | ${share(entry.share)} |`);
    });
    lines.push("");
  }

  if (spend.projects.entries.length) {
    lines.push("| Project | Sessions | Days | Cost | Share |", "| --- | ---: | ---: | ---: | ---: |");
    for (const project of spend.projects.entries) {
      lines.push(`| ${cell(project.name)} | ${formatInt(project.sessions)} | ${formatInt(project.days)} | ${formatCost(project.cost)} | ${share(project.share)} |`);
    }
    lines.push("");
  }

  const hours = spend.hours;
  if (hours.peak) {
    const day = WEEKDAY_NAMES[(hours.peak.weekday + hours.weekStartsOn) % 7];
    lines.push(`Busiest hour: ${day} ${String(hours.peak.hour).padStart(2, "0")}:00 · ${share(hours.nightShare)} of spend between 22:00 and 06:00.`, "");
  }
  return `${lines.join("\n")}\n`;
}
