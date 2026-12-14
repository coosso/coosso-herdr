// The Usage Monitor's Projects section:
// - Project Activity Trend stacked chart + proportional Share Ribbon
// - Height-matched Master–Detail workspace with uniform-height pagination so
//   switching projects, pages, or sub-views never shifts layout height.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  THIS_COMPUTER,
  formatCompact,
  formatCost,
  formatDuration,
  formatHitRate,
  formatInt,
  machineLabel,
} from "./analytics.js";
import { G, R, T, card, cardHeader, metaLabel, mutedText } from "./ui.js";
import {
  agentIcon,
  breakdownBarCard,
  formatMetricTooltip,
  formatMetricValue,
  formatMetricWithUnit,
  headCell,
  inlineTokenComposition,
  kpiBand,
  numCell,
  pagerBar,
  paginate,
  projectDisplayLabel,
  sharePct,
  since,
  smallTag,
  stackedTrendCard,
  stamp,
} from "./viz.js";
import { activityMatrixCard, filterPills } from "./trend-forms.js";
import {
  OTHER_CHART_COLOR,
  agentColor,
  agentColorMap,
  agentDisplayName,
  modelColorMap,
  projectColorMap,
} from "../shared/chart.js";
import { formatTooltipNumber, modelDisplayName, rangeLabel, tr, weeksSpanLabel } from "../shared/i18n.js";
import "./hint.js"; // adds .hint(text) to elements

export const PROJECTS_PAGE_SIZE = 7;
const PROJECT_ROW_H = 66;
const PROJECT_ROW_GAP = G.xs;
const SESSIONS_PAGE_SIZE = 8;
// Sessions under the agents; the agent detail uses the same.
const EMBEDDED_SESSIONS_PAGE_SIZE = 5;
// The detail body takes exactly this height, as in the agent detail, so
// switching projects or pages never moves the page.
const DETAIL_BODY_H = 400;
// Agents per page above the sessions, as the agent detail lists its projects.
const LINKS_PAGE_SIZE = 3;
const SESSION_ROW_H = 30;

export function agentName(id, lang = "en") {
  return agentDisplayName(id, lang);
}

// Right of a row's last line, as on an agent row: cost (or tokens when cost
// is the metric) and cache hit rate.
function secondaryValue(entry, metric, lang) {
  const s = tr(lang);
  const parts = [metric === "cost" ? `${formatCompact(entry.tokens, lang)} ${s("unitTokens")}` : formatCost(entry.cost)];
  const hit = formatHitRate(entry.input, entry.cacheRead);
  if (hit !== "—") parts.push(`${s("hitShort")} ${hit}`);
  return parts.join(" · ");
}

function projectRow(project, {
  selected,
  color,
  metric,
  maxVal,
  lang,
  c,
  onSelect,
}) {
  const s = tr(lang);
  const label = projectDisplayLabel(project, lang);
  const val = project.value ?? 0;
  const rest = Math.max(0, maxVal - val);
  const shownAgents = (project.agents ?? []).slice(0, 4);
  const extraAgents = Math.max(0, (project.agents ?? []).length - shownAgents.length);
  const pathTip = [
    project.paths?.length ? project.paths.join("\n") : null,
    `${formatTooltipNumber(project.tokens, lang)} ${s("unitTokens")} · ${formatCost(project.cost)} · ${formatInt(project.requests)} ${s("unitTurns")} · ${formatInt(project.sessions)} ${s("unitSessions")}`,
  ].filter(Boolean).join("\n");

  return h_flex().id(`ins-project-${project.key}`).w_full().h(PROJECT_ROW_H).flex_none()
    .items_stretch().gap(7).pl(5).pr(10).py(7)
    .rounded(R.control).cursor_pointer().border_1()
    .border_color(selected ? c.border : c.card)
    .when(selected, (el) => el.bg(c.selected))
    .when(!selected, (el) => el.hover((st) => st.bg(c.subtle).border_color(c.subtle)))
    .hint(pathTip)
    .on_click((_e, cx) => onSelect(project.key, cx))
    .child(div().w(3).my(2).flex_none().rounded_full().when(selected, (el) => el.bg(color)))
    .child(v_flex().flex_1().min_w(0).justify_between()
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
        .child(h_flex().flex_1().min_w(0).items_center().gap(6)
          .child(h_flex().size(22).flex_none().rounded(R.control)
            .bg(selected ? c.card : c.secondary).border_1().border_color(c.border)
            .items_center().justify_center()
            .child(div().size(8).rounded_full().bg(color)))
          .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(c.text).child(label)))
        .child(h_flex().flex_none().items_baseline().gap(5)
          .child(div().text_size(12.5).font_semibold().text_color(c.text).child(formatMetricValue(val, metric, lang)))
          .child(div().text_size(T.label).text_color(selected ? c.mutedForeground : c.dim).child(sharePct(project.share)))))
      .child(h_flex().w_full().h(4).rounded_full().bg(selected ? c.card : c.muted).overflow_hidden()
        .when(val > 0, (el) => el.child(div().h_full().flex_grow(val).rounded_full().bg(color)))
        .when(rest > 0, (el) => el.child(div().h_full().flex_grow(rest))))
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
        .child(h_flex().flex_1().min_w(0).items_center().gap(5)
          .children(shownAgents.map((id) => agentIcon(id, 11, c)))
          .when(extraAgents > 0, (el) => el.child(div().text_size(9).text_color(c.dim).child(`+${extraAgents}`)))
          .child(div().min_w(0).truncate().text_size(T.label).text_color(selected ? c.mutedForeground : c.dim)
            .child(`${formatInt(project.sessions)} ${s("unitSessions")} · ${since(project.lastMs, lang)}`)))
        .child(div().flex_none().text_size(T.label).text_color(selected ? c.mutedForeground : c.dim)
          .child(secondaryValue(project, metric, lang)))));
}

function directoryCard(projects, colorMap, ctx) {
  const { c, lang, metric, select, selectedKey, projectsPage, setProjectsPage } = ctx;
  const s = tr(lang);
  const allList = projects.list ?? [];
  const activeKey = selectedKey && allList.some((p) => p.key === selectedKey) ? selectedKey : projects.selected;
  const paged = paginate(allList, projectsPage, PROJECTS_PAGE_SIZE);
  const maxVal = allList[0]?.value ?? 0;
  const summary = projects.summary ?? {};
  const listH = PROJECTS_PAGE_SIZE * PROJECT_ROW_H + (PROJECTS_PAGE_SIZE - 1) * PROJECT_ROW_GAP;
  const note = summary.unknownRequests > 0
    ? s("projUnknown").replace("{n}", formatInt(summary.unknownRequests))
    : null;

  return card(c, G.md, G.xs).flex_1().justify_between()
    .child(v_flex().w_full().gap(G.xs)
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm).px(5).pb(G.xs)
        .child(cardHeader(
          s("projDirectoryTitle"),
          s("projAttributedNote").replace("{n}", formatInt(projects.count)),
          c,
        ))
        .child(mutedText(formatMetricWithUnit(summary.attributedTotal ?? 0, metric, lang, { turnsLabel: true }), c)))
      .child(v_flex().w_full().h(listH).flex_none().gap(PROJECT_ROW_GAP)
        .children(paged.items.map((project) => projectRow(project, {
          selected: project.key === activeKey,
          color: colorMap.get(project.key) ?? c.dim,
          metric,
          maxVal,
          lang,
          c,
          onSelect: select,
        })))))
    .child(pagerBar({
      id: "ins-proj-list-pager",
      divided: false,
      paged,
      onPage: setProjectsPage,
      c,
      lang,
      note,
      totalLabel: projects.count,
    }));
}

function sessionsContent(detail, ctx, pageSize = SESSIONS_PAGE_SIZE) {
  const {
    c,
    lang,
    logo,
    sessionAgentFilter,
    sessionsPage,
    setSessionsPage,
    openAgent,
  } = ctx;
  const s = tr(lang);
  const allSessions = detail.sessionList ?? [];
  const agents = [...new Set(allSessions.map((session) => session.agent).filter(Boolean))];
  const activeAgent = sessionAgentFilter && agents.includes(sessionAgentFilter) ? sessionAgentFilter : "all";
  const filtered = activeAgent === "all"
    ? allSessions
    : allSessions.filter((session) => session.agent === activeAgent);
  const paged = paginate(filtered, sessionsPage, pageSize);
  const listH = pageSize * SESSION_ROW_H;
  const hasMultipleMachines = new Set(allSessions.map((session) => session.machine ?? null)).size > 1;

  const header = h_flex().w_full().h(20).flex_none().items_center().gap(G.sm).border_b(1).border_color(c.border)
    .child(div().w(92).flex_none().child(metaLabel(s("projColAgent"), c)))
    .child(div().flex_1().min_w(0).child(metaLabel(s("projColModel"), c)))
    .child(headCell(46, s("projColTurns"), c, s("projTurnsTip")))
    .child(headCell(58, s("projColTokens"), c))
    .child(headCell(54, s("projColCost"), c))
    .child(headCell(54, s("projColTime"), c, s("projTimeTip")))
    .child(headCell(66, s("projColLast"), c));

  const row = (session, idx) => {
    const model = modelDisplayName(session.model, lang);
    const file = logo(session.model);
    const machineTag = hasMultipleMachines && session.machine ? session.machine : null;
    const tip = [
      `${agentDisplayName(session.agent, lang)} · ${model}`,
      session.subpath ? `/${session.subpath}` : null,
      session.machine ? `${s("filterMachine")}: ${session.machine}` : null,
      `${s("projColStarted")}: ${stamp(session.firstMs, lang)}`,
      `${s("projColLast")}: ${stamp(session.lastMs, lang)}`,
      session.id,
    ].filter(Boolean).join("\n");

    return h_flex().id(`ins-proj-session-${paged.start + idx}`).w_full().h(SESSION_ROW_H).flex_none()
      .items_center().gap(G.sm).hint(tip)
      // Lines between rows only: the last one never doubles the pager.
      .when(idx > 0, (el) => el.border_t(1).border_color(c.border))
      .child(h_flex().w(92).flex_none().min_w(0).items_center().gap(5)
        .when(Boolean(openAgent), (el) => el.cursor_pointer().hover((st) => st.opacity(0.8))
          .on_click((_e, cx) => openAgent(session.agent, cx)))
        .child(agentIcon(session.agent, 12, c))
        .child(div().min_w(0).truncate().text_size(T.body).text_color(c.text).child(agentDisplayName(session.agent, lang))))
      .child(h_flex().flex_1().min_w(0).items_center().gap(5)
        .when(Boolean(file), (el) => el.child(file))
        .child(div().min_w(0).truncate().text_size(T.body).text_color(c.mutedForeground).child(model))
        .when(session.otherModels > 0, (el) => el.child(smallTag(`+${session.otherModels}`, c)))
        .when(Boolean(machineTag), (el) => el.child(smallTag(machineTag, c))))
      .child(numCell(46, formatInt(session.requests), c, { strong: true }))
      .child(numCell(58, formatCompact(session.tokens, lang), c, { tooltip: formatTooltipNumber(session.tokens, lang) }))
      .child(numCell(54, formatCost(session.cost), c))
      .child(numCell(54, formatDuration(session.busyMs, lang), c))
      .child(numCell(66, since(session.lastMs, lang), c, { tooltip: stamp(session.lastMs, lang) }));
  };

  return v_flex().w_full().gap(G.xs)
    .child(v_flex().w_full().gap(2)
      .child(header)
      .child(v_flex().w_full().h(listH).flex_none()
        .when(!paged.items.length, (el) => el.items_center().justify_center()
          .child(mutedText(s("noUsageData"), c, T.body)))
        .when(paged.items.length > 0, (el) => el.children(paged.items.map(row)))))
    .child(pagerBar({
      id: "ins-proj-sessions-pager",
      divided: false,
      paged,
      onPage: setSessionsPage,
      c,
      lang,
      totalLabel: activeAgent === "all" ? detail.sessionCount : filtered.length,
    }));
}

function detailPane(project, detail, ctx, projectColor = null) {
  const {
    c,
    lang,
    metric,
    logo,
    openAgent,
    width,
    agentsPage,
    setAgentsPage,
    modelsPage,
    setModelsPage,
    sessionAgentFilter,
    setSessionAgentFilter,
  } = ctx;
  const s = tr(lang);
  const title = projectDisplayLabel(project ?? { key: detail.key, name: detail.key }, lang);
  const hitRate = formatHitRate(detail.input, detail.cacheRead);
  const avgCost = detail.requests > 0 ? detail.cost / detail.requests : 0;
  const compactKpi = width < 1040;
  const machineTags = (detail.machines ?? []).length > 1
    ? detail.machines.map((m) => (m === null ? machineLabel(THIS_COMPUTER, lang) : m))
    : [];

  const pathSubtitle = [
    detail.paths.length > 1 ? `${detail.paths[0]} (+${detail.paths.length - 1})` : detail.paths[0] ?? null,
    detail.agentCount > 0 ? `${formatInt(detail.agentCount)} ${s("unitAgents")}` : null,
    detail.modelCount > 0 ? `${formatInt(detail.modelCount)} ${s("unitModels")}` : null,
    detail.lastMs ? `${s("projColLast")} ${since(detail.lastMs, lang)}` : null,
  ].filter(Boolean).join(" · ") || "—";
  const subpathTooltip = (detail.subpaths?.length ?? 0) > 1
    ? [
      s("projSubpathsTitle"),
      ...detail.subpaths.map((sp) => `${sp.name === "__root__" ? s("projRootPath") : sp.name} · ${formatMetricTooltip(sp.value, metric, lang, { turnsLabel: true })} (${sharePct(sp.share)})`),
      "",
      ...detail.paths,
    ].join("\n")
    : detail.paths.join("\n");

  const kpis = [
    {
      label: s("projColTokens"),
      value: formatCompact(detail.tokens, lang),
      note: `${formatCompact(detail.input, lang)} / ${formatCompact(detail.output, lang)}`,
      tooltip: `${formatTooltipNumber(detail.tokens, lang)} ${s("unitTokens")}\n${s("inShort")} ${formatTooltipNumber(detail.input, lang)} · ${s("outShort")} ${formatTooltipNumber(detail.output, lang)} · ${s("cacheReadLabel")} ${formatTooltipNumber(detail.cacheRead, lang)}`,
    },
    {
      label: s("projColCost"),
      value: formatCost(detail.cost),
      note: detail.requests > 0 ? `${formatCost(avgCost)} ${s("perReq")}` : "—",
      tooltip: `${formatCost(detail.cost)} (${formatCost(avgCost)} ${s("perReq")})`,
    },
    {
      label: s("projColTurns"),
      value: formatCompact(detail.requests, lang),
      note: `${formatInt(detail.sessions)} ${s("unitSessions")}`,
      tooltip: `${formatTooltipNumber(detail.requests, lang)} ${s("unitTurns")} · ${formatInt(detail.sessions)} ${s("unitSessions")}\n${s("projTurnsTip")}`,
    },
    {
      label: s("projColTime"),
      value: formatDuration(detail.busyMs, lang),
      note: detail.firstMs ? `${s("projFirst")} ${since(detail.firstMs, lang)}` : "—",
      tooltip: `${s("projTimeTip")}\n${s("projFirst")}: ${stamp(detail.firstMs, lang)}\n${s("projColLast")}: ${stamp(detail.lastMs, lang)}`,
    },
    {
      label: s("cacheHit"),
      value: hitRate,
      note: detail.avgTokensPerReq > 0 ? `${s("agentAvgTokensTurn")} ${formatCompact(detail.avgTokensPerReq, lang)}` : "—",
      tooltip: `${formatTooltipNumber(detail.cacheRead, lang)} / ${formatTooltipNumber(detail.input + detail.cacheRead, lang)}`,
    },
  ];


  const sessionAgents = [...new Set((detail.sessionList ?? []).map((session) => session.agent).filter(Boolean))];
  const activeSesAgent = sessionAgentFilter && sessionAgents.includes(sessionAgentFilter) ? sessionAgentFilter : "all";
  // One view, as the agent detail: the agents that worked here (3/page,
  // with what the trend card above doesn't carry: sessions, cost, last
  // active), then the sessions, filterable by agent.
  // Fills the card (at least DETAIL_BODY_H), so its pager sits at the card's foot,
  // level with the ranking's pager beside it.
  const body = v_flex().w_full().min_h(DETAIL_BODY_H).flex_1().justify_between()
    // A row, so the list's flex basis sets its width, not its height.
    .child(h_flex().w_full().flex_none().child(breakdownBarCard({
      idPrefix: "ins-proj-agent",
      title: s("projAgents"),
      entries: detail.agents,
      metric,
      colorFor: (entry) => agentColor(entry.name),
      iconFor: (entry) => agentIcon(entry.name, 13, c),
      labelFor: (entry) => agentDisplayName(entry.name, lang),
      tooltipFor: (entry) => `${agentDisplayName(entry.name, lang)} · ${formatMetricTooltip(entry.value, metric, lang, { turnsLabel: true })} (${sharePct(entry.share)})\n${formatInt(entry.sessions)} ${s("unitSessions")} · ${formatCost(entry.cost)} · ${formatDuration(entry.busyMs, lang)}`,
      lang,
      c,
      turnsLabel: true,
      onClickEntry: openAgent ? (entry, cx) => openAgent(entry.name, cx) : null,
      clickTip: s("projClickAgentTip"),
      emptyText: s("projNone"),
      page: agentsPage,
      pageSize: LINKS_PAGE_SIZE,
      rowHeight: 28,
      onPage: setAgentsPage,
      bare: true,
      labelW: 150,
      extraCols: distributionCols(metric, lang, s),
    })))
    .child(div().w_full().h(1).flex_none().bg(c.border))
    .child(v_flex().w_full().flex_none().gap(G.xs)
      .child(h_flex().w_full().h(20).items_center().justify_between().gap(G.sm)
        .child(metaLabel(s("recentSessions"), c))
        .when(sessionAgents.length > 1, (el) => el.child(filterPills({
          id: "ins-proj-ses",
          options: sessionAgents.map((id) => ({ key: id, label: agentDisplayName(id, lang) })),
          active: activeSesAgent,
          onPick: (key, cx) => setSessionAgentFilter(key, cx),
          c,
          lang,
        }))))
      .child(sessionsContent(detail, ctx, EMBEDDED_SESSIONS_PAGE_SIZE)));

  return v_flex().w_full().flex_1().gap(G.md)
    .child(card(c, G.md, G.md)
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
        .child(h_flex().flex_1().min_w(0).items_center().gap(10)
          .child(h_flex().size(30).flex_none().rounded(R.control).bg(c.secondary).border_1().border_color(c.border)
            .items_center().justify_center()
            .child(div().size(11).rounded_full().bg(projectColor ?? c.accent)))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().text_size(15).font_semibold().text_color(c.text).truncate().child(title))
            .child(div().text_size(T.small).text_color(c.dim).truncate()
              .hint(subpathTooltip).child(pathSubtitle))))
        .child(h_flex().flex_none().items_center().gap(4)
          .when((detail.subpaths?.length ?? 0) > 1, (el) => el.child(
            smallTag(s("subpathsBadge").replace("{n}", formatInt(detail.paths.length)), c).hint(subpathTooltip),
          ))
          .children(machineTags.map((tag) => smallTag(tag, c)))))
      .child(kpiBand(kpis, c, { compact: compactKpi })))
    .child(card(c, G.md, G.sm).flex_1().child(body));
}

// "3 小时前" for the last day, then whole days ("12 天前"), so the column
// never falls back to a long date.
function lastActive(ms, lang) {
  if (!ms) return "—";
  const days = Math.floor((Date.now() - ms) / 864e5);
  if (days < 1) return since(ms, lang);
  return lang === "zh" ? `${days} 天前` : `${days}d ago`;
}

// Columns the trend card above doesn't carry: sessions, cost (tokens when
// cost is the metric) and last activity.
function distributionCols(metric, lang, s) {
  return [
    { w: 44, head: s("colSessions"), text: (e) => formatInt(e.sessions ?? 0) },
    metric === "cost"
      ? { w: 58, head: s("projColTokens"), text: (e) => formatCompact(e.tokens ?? 0, lang) }
      : { w: 58, head: s("projColCost"), text: (e) => formatCost(e.cost ?? 0) },
    { w: 64, head: s("projColLast"), text: (e) => lastActive(e.lastMs, lang), tip: (e) => (e.lastMs ? stamp(e.lastMs, lang) : null) },
  ];
}

/** Full Projects section body (below its toolbar). */
export function projectsBody(projects, ctx) {
  const { c, lang, width = 960 } = ctx;
  const s = tr(lang);
  const metric = projects?.metric ?? "tokens";
  const fullCtx = { ...ctx, metric };

  if (!projects?.list?.length) {
    return card(c).child(mutedText(s("projNone"), c, T.body));
  }

  const seriesKeys = projects.series?.keys ?? projects.list.slice(0, 6).map((p) => p.key);
  const colorMap = projectColorMap(seriesKeys);
  const byKey = new Map(projects.list.map((p) => [p.key, p]));

  const scopeLabel = projects.period !== "all"
    ? rangeLabel(projects.period, lang)
    : projects.series?.granularity === "week"
      ? weeksSpanLabel(projects.series.weeks.length, lang)
      : (lang === "zh" ? `近 ${projects.series?.weeks?.length ?? 0} 天` : `${projects.series?.weeks?.length ?? 0} days`);
  const trendSubtitle = [
    scopeLabel,
    formatMetricWithUnit(projects.series?.windowTotal ?? 0, metric, lang, { turnsLabel: true }),
    metric === "tokens" ? (projects.includeCache ? s("cacheIncluded") : s("cacheExcluded")) : null,
  ].filter(Boolean).join(" · ");

  const activeKey = ctx.selectedKey && byKey.has(ctx.selectedKey) ? ctx.selectedKey : projects.selected;
  const trend = activityMatrixCard({
    id: "ins-projects-trend",
    title: s("projTrendTitle"),
    subtitle: trendSubtitle,
    series: projects.series,
    colorMap,
    labelFor: (item) => (item.key === "Other"
      ? s("otherModel")
      : projectDisplayLabel(byKey.get(item.key) ?? { key: item.key, name: item.name }, lang)),
    metric,
    lang,
    c,
    selectedKey: activeKey,
    onSelect: ctx.select,
    turnsLabel: true,
    emptyText: s("projNone"),
  });

  const project = byKey.get(projects.selected);
  const wide = width >= 860;
  const masterWidth = width >= 1060 ? 364 : 324;
  const master = directoryCard(projects, colorMap, fullCtx);
  const detail = projects.detail ? detailPane(project, projects.detail, fullCtx, colorMap.get(projects.selected)) : null;

  const workspace = wide
    ? h_flex().w_full().items_stretch().gap(G.md)
      .child(v_flex().w(masterWidth).flex_none().child(master))
      .when(Boolean(detail), (el) => el.child(v_flex().flex_1().min_w(0).child(detail)))
    : v_flex().w_full().gap(G.md)
      .child(master)
      .when(Boolean(detail), (el) => el.child(detail));

  return v_flex().w_full().gap(G.md)
    .child(trend)
    .child(workspace);
}
