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
import { G, R, T, card, cardHeader, metaLabel, mutedText, segmented } from "./ui.js";
import {
  agentIcon,
  breakdownBarCard,
  formatMetricTooltip,
  formatMetricValue,
  formatMetricWithUnit,
  headCell,
  inlineMiniTrend,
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
import { activityMatrixCard } from "./trend-forms.js";
import {
  OTHER_CHART_COLOR,
  agentColor,
  agentColorMap,
  agentDisplayName,
  modelColorMap,
  projectColorMap,
} from "../shared/chart.js";
import { formatTooltipNumber, modelDisplayName, rangeLabel, tr, weeksSpanLabel } from "../shared/i18n.js";

export const PROJECTS_PAGE_SIZE = 6;
const PROJECT_ROW_H = 64;
const PROJECT_ROW_GAP = G.xs;
const BREAKDOWN_PAGE_SIZE = 4;
const BREAKDOWN_ROW_H = 26;
const SESSIONS_PAGE_SIZE = 8;
const SESSION_ROW_H = 30;
const DETAIL_BODY_H = 306;

export function agentName(id, lang = "en") {
  return agentDisplayName(id, lang);
}

function secondaryValue(entry, metric, lang) {
  const s = tr(lang);
  if (metric === "tokens") return entry.cost > 0 ? formatCost(entry.cost) : `${formatCompact(entry.requests, lang)} ${s("unitTurns")}`;
  return `${formatCompact(entry.tokens, lang)} ${s("unitTokens")}`;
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
    .items_stretch().gap(7).pl(5).pr(10).py(6)
    .rounded(R.control).cursor_pointer().border_1()
    .border_color(selected ? c.border : c.card)
    .when(selected, (el) => el.bg(c.selected))
    .when(!selected, (el) => el.hover((st) => st.bg(c.subtle).border_color(c.subtle)))
    .tooltip(pathTip)
    .on_click((_e, cx) => onSelect(project.key, cx))
    .child(div().w(3).my(2).flex_none().rounded_full().when(selected, (el) => el.bg(color)))
    .child(v_flex().flex_1().min_w(0).justify_between()
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
        .child(h_flex().flex_1().min_w(0).items_center().gap(6)
          .child(div().size(7).flex_none().rounded_full().bg(color))
          .child(div().min_w(0).truncate().text_size(12).font_medium().text_color(c.text).child(label)))
        .child(div().flex_none().text_size(12).font_semibold().text_color(c.text)
          .child(formatMetricValue(val, metric, lang))))
      .child(h_flex().w_full().h(3).rounded_full().bg(selected ? c.card : c.muted).overflow_hidden()
        .when(val > 0, (el) => el.child(div().h_full().flex_grow(val).rounded_full().bg(color)))
        .when(rest > 0, (el) => el.child(div().h_full().flex_grow(rest))))
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
        .child(h_flex().flex_1().min_w(0).items_center().gap(5)
          .children(shownAgents.map((id) => agentIcon(id, 11, c)))
          .when(extraAgents > 0, (el) => el.child(div().text_size(9).text_color(c.dim).child(`+${extraAgents}`)))
          .child(div().min_w(0).truncate().text_size(T.label).text_color(selected ? c.mutedForeground : c.dim)
            .child(`${formatInt(project.sessions)} ${s("unitSessions")} · ${since(project.lastMs, lang)}`)))
        .child(div().flex_none().text_size(T.label).text_color(selected ? c.mutedForeground : c.dim)
          .child(`${secondaryValue(project, metric, lang)} · ${sharePct(project.share)}`))));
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
      paged,
      onPage: setProjectsPage,
      c,
      lang,
      note,
      totalLabel: projects.count,
    }));
}

function sessionsContent(detail, ctx) {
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
  const paged = paginate(filtered, sessionsPage, SESSIONS_PAGE_SIZE);
  const listH = SESSIONS_PAGE_SIZE * SESSION_ROW_H;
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
      .items_center().gap(G.sm).border_b(1).border_color(c.border).tooltip(tip)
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

  return v_flex().w_full().flex_1().min_h(DETAIL_BODY_H).justify_between()
    .child(v_flex().w_full().gap(2)
      .child(header)
      .child(v_flex().w_full().h(listH).flex_none()
        .when(!paged.items.length, (el) => el.items_center().justify_center()
          .child(mutedText(s("noUsageData"), c, T.body)))
        .when(paged.items.length > 0, (el) => el.children(paged.items.map(row)))))
    .child(pagerBar({
      id: "ins-proj-sessions-pager",
      paged,
      onPage: setSessionsPage,
      c,
      lang,
      totalLabel: activeAgent === "all" ? detail.sessionCount : filtered.length,
    }));
}

function detailPane(project, detail, ctx) {
  const {
    c,
    lang,
    metric,
    logo,
    openAgent,
    width,
    detailView,
    setDetailView,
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

  const pathSubtitle = detail.paths.length > 1
    ? `${detail.paths[0]}  (+${detail.paths.length - 1})`
    : detail.paths[0] ?? "—";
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
      note: since(detail.lastMs, lang),
      tooltip: `${s("projTimeTip")}\n${s("projFirst")}: ${stamp(detail.firstMs, lang)}\n${s("projColLast")}: ${stamp(detail.lastMs, lang)}`,
    },
    {
      label: s("cacheHit"),
      value: hitRate,
      note: detail.cacheRead > 0 ? `${s("hitShort")} ${formatCompact(detail.cacheRead, lang)}` : "—",
      tooltip: `${formatTooltipNumber(detail.cacheRead, lang)} / ${formatTooltipNumber(detail.input + detail.cacheRead, lang)}`,
    },
  ];

  const agentColors = agentColorMap(detail.trend?.keys ?? detail.agents.map((a) => a.name));
  const modelColors = modelColorMap(detail.models.map((m) => m.name));
  const mode = detailView === "sessions" ? "sessions" : "overview";

  const sessionAgents = [...new Set((detail.sessionList ?? []).map((session) => session.agent).filter(Boolean))];
  const activeSesAgent = sessionAgentFilter && sessionAgents.includes(sessionAgentFilter) ? sessionAgentFilter : "all";
  const pill = (id, label, active, onClick) => div().id(id).px(7).py(2).rounded(R.control).cursor_pointer()
    .text_size(T.label).whitespace_nowrap().border_1()
    .border_color(active ? c.border : c.card)
    .when(active, (el) => el.bg(c.selected).text_color(c.text).font_medium())
    .when(!active, (el) => el.text_color(c.dim).hover((st) => st.bg(c.subtle).text_color(c.text)))
    .on_click((_e, cx) => onClick(cx))
    .child(label);

  const overviewBody = v_flex().w_full().flex_1().min_h(DETAIL_BODY_H).gap(G.sm).justify_between()
    .child(inlineMiniTrend({
      title: s("projActivityByAgent"),
      subtitle: formatMetricWithUnit(detail.trend?.windowTotal ?? 0, metric, lang, { turnsLabel: true }),
      series: detail.trend,
      colorMap: agentColors,
      labelFor: (item) => agentDisplayName(item.key, lang),
      metric,
      lang,
      c,
      height: 68,
      turnsLabel: true,
      emptyText: s("projNone"),
    }))
    .child(h_flex().w_full().flex_wrap().items_stretch().gap(G.sm)
      .child(breakdownBarCard({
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
        page: agentsPage,
        pageSize: BREAKDOWN_PAGE_SIZE,
        rowHeight: BREAKDOWN_ROW_H,
        onPage: setAgentsPage,
      }))
      .child(breakdownBarCard({
        idPrefix: "ins-proj-model",
        title: s("projModels"),
        entries: detail.models,
        metric,
        colorFor: (entry) => modelColors.get(entry.name) ?? OTHER_CHART_COLOR,
        iconFor: (entry) => logo(entry.name),
        labelFor: (entry) => modelDisplayName(entry.name, lang),
        tooltipFor: (entry) => `${modelDisplayName(entry.name, lang)} · ${formatMetricTooltip(entry.value, metric, lang, { turnsLabel: true })} (${sharePct(entry.share)})\n${formatInt(entry.sessions)} ${s("unitSessions")} · ${formatCost(entry.cost)} · ${formatDuration(entry.busyMs, lang)}`,
        lang,
        c,
        turnsLabel: true,
        page: modelsPage,
        pageSize: BREAKDOWN_PAGE_SIZE,
        rowHeight: BREAKDOWN_ROW_H,
        onPage: setModelsPage,
      })));

  return v_flex().w_full().flex_1().gap(G.md)
    .child(card(c, G.md, G.md)
      .child(h_flex().w_full().items_start().justify_between().gap(G.sm)
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(15).font_semibold().text_color(c.text).truncate().child(title))
          .child(div().text_size(T.small).text_color(c.dim).truncate()
            .tooltip(subpathTooltip).child(pathSubtitle)))
        .child(h_flex().flex_none().items_center().gap(4)
          .when((detail.subpaths?.length ?? 0) > 1, (el) => el.child(
            smallTag(s("subpathsBadge").replace("{n}", formatInt(detail.paths.length)), c).tooltip(subpathTooltip),
          ))
          .children(machineTags.map((tag) => smallTag(tag, c)))))
      .child(kpiBand(kpis, c, { compact: compactKpi })))
    .child(card(c, G.md, G.sm).flex_1()
      .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.sm)
        .child(segmented("ins-proj-detail-view", [
          { key: "overview", label: s("projSubOverview") },
          { key: "sessions", label: `${s("projSubSessions")} (${formatInt(detail.sessionCount)})` },
        ], mode, setDetailView, c))
        .when(mode === "sessions" && sessionAgents.length > 1, (el) => el.child(
          h_flex().flex_wrap().items_center().gap(3)
            .child(pill("ins-proj-ses-all", s("periodAll"), activeSesAgent === "all", (cx) => setSessionAgentFilter("all", cx)))
            .children(sessionAgents.map((id) => pill(
              `ins-proj-ses-${id}`,
              agentDisplayName(id, lang),
              activeSesAgent === id,
              (cx) => setSessionAgentFilter(id, cx),
            ))),
        )))
      .child(mode === "sessions" ? sessionsContent(detail, ctx) : overviewBody));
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
  const masterWidth = width >= 1060 ? 372 : 332;
  const master = directoryCard(projects, colorMap, fullCtx);
  const detail = projects.detail ? detailPane(project, projects.detail, fullCtx) : null;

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
