// The Usage Monitor's Agents section:
// - Agent Usage Trend stacked chart + proportional Share Comparison Ribbon
// - Height-matched Master–Detail workspace with uniform-height pagination so
//   switching agents, pages, or sub-views never shifts layout height.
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
import { agentTrendStackCard, filterPills } from "./trend-forms.js";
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

export const AGENTS_PAGE_SIZE = 7;
const AGENT_ROW_H = 66;
const AGENT_ROW_GAP = G.xs;
const SESSIONS_PAGE_SIZE = 5;
const SESSION_ROW_H = 30;
// The detail body takes exactly this height, as in the project detail, so
// switching agents or pages never moves the page.
const DETAIL_BODY_H = 400;
// Projects per page above the sessions; the project detail lists its agents the same way.
const LINKS_PAGE_SIZE = 3;

// A row's last line, as on a project row: its links (projects), sessions and
// last activity on the left; cost (or tokens when cost is the metric) and
// cache hit rate on the right.
function agentLinksLine(agent, lang) {
  const s = tr(lang);
  return [
    agent.projectCount > 0 ? `${formatInt(agent.projectCount)} ${s("unitProjects")}` : null,
    agent.sessions > 0 ? `${formatInt(agent.sessions)} ${s("unitSessions")}` : null,
    agent.lastMs ? since(agent.lastMs, lang) : null,
  ].filter(Boolean).join(" · ") || "—";
}

function agentValueLine(agent, metric, lang) {
  const s = tr(lang);
  const parts = [metric === "cost" ? `${formatCompact(agent.tokens, lang)} ${s("unitTokens")}` : formatCost(agent.cost)];
  const hit = formatHitRate(agent.input, agent.cacheRead);
  if (hit !== "—") parts.push(`${s("hitShort")} ${hit}`);
  return parts.join(" · ");
}

function agentRow(agent, {
  selected,
  color,
  metric,
  maxVal,
  lang,
  c,
  onSelect,
}) {
  const s = tr(lang);
  const name = agentDisplayName(agent.id, lang);
  const val = agent.value ?? 0;
  const rest = Math.max(0, maxVal - val);
  const tip = [
    `${name} (${sharePct(agent.share)})`,
    `${formatTooltipNumber(agent.tokens, lang)} ${s("unitTokens")} · ${formatCost(agent.cost)}`,
    `${formatTooltipNumber(agent.requests, lang)} ${s("unitRequests")} · ${formatInt(agent.sessions)} ${s("unitSessions")} · ${formatInt(agent.projectCount)} ${s("unitProjects")}`,
    agent.busyMs > 0 ? `${s("projColTime")}: ${formatDuration(agent.busyMs, lang)}` : null,
  ].filter(Boolean).join("\n");

  return h_flex().id(`ins-agent-${agent.id}`).w_full().h(AGENT_ROW_H).flex_none()
    .items_stretch().gap(7).pl(5).pr(10).py(7)
    .rounded(R.control).cursor_pointer().border_1()
    .border_color(selected ? c.border : c.card)
    .when(selected, (el) => el.bg(c.selected))
    .when(!selected, (el) => el.hover((st) => st.bg(c.subtle).border_color(c.subtle)))
    .hint(tip)
    .on_click((_e, cx) => onSelect(agent.id, cx))
    .child(div().w(3).my(2).flex_none().rounded_full().when(selected, (el) => el.bg(color)))
    .child(v_flex().flex_1().min_w(0).justify_between()
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
        .child(h_flex().flex_1().min_w(0).items_center().gap(8)
          .child(h_flex().size(22).flex_none().rounded(R.control)
            .bg(selected ? c.card : c.secondary).border_1().border_color(c.border)
            .items_center().justify_center()
            .child(agentIcon(agent.id, 13, c, { tinted: true })))
          .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(c.text).child(name)))
        .child(h_flex().flex_none().items_baseline().gap(5)
          .child(div().text_size(12.5).font_semibold().text_color(c.text).child(formatMetricValue(val, metric, lang)))
          .child(div().text_size(T.label).text_color(selected ? c.mutedForeground : c.dim).child(sharePct(agent.share)))))
      .child(h_flex().w_full().h(4).rounded_full().bg(selected ? c.card : c.muted).overflow_hidden()
        .when(val > 0, (el) => el.child(div().h_full().flex_grow(val).rounded_full().bg(color)))
        .when(rest > 0, (el) => el.child(div().h_full().flex_grow(rest))))
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
        .child(div().flex_1().min_w(0).truncate().text_size(T.label).text_color(selected ? c.mutedForeground : c.dim)
          .child(agentLinksLine(agent, lang)))
        .child(div().flex_none().text_size(T.label).text_color(selected ? c.mutedForeground : c.dim)
          .child(agentValueLine(agent, metric, lang)))));
}

function agentDirectoryCard(agents, colorMap, ctx) {
  const { c, lang, metric, select, selectedId, agentsPage, setAgentsPage } = ctx;
  const s = tr(lang);
  const list = agents.list ?? [];
  const activeId = selectedId && list.some((a) => a.id === selectedId) ? selectedId : agents.selected;
  const paged = paginate(list, agentsPage, AGENTS_PAGE_SIZE);
  const maxVal = list[0]?.value ?? 0;
  const summary = agents.summary ?? {};
  const listH = AGENTS_PAGE_SIZE * AGENT_ROW_H + (AGENTS_PAGE_SIZE - 1) * AGENT_ROW_GAP;
  const rollupNote = summary.rollupTokens > 0
    ? s("rollupBadge").replace("{tokens}", formatCompact(summary.rollupTokens, lang))
    : null;

  return card(c, G.md, G.xs).flex_1().justify_between()
    .child(v_flex().w_full().gap(G.xs)
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm).px(5).pb(G.xs)
        .child(cardHeader(
          s("agentDirectoryTitle"),
          s("agentCountSummary").replace("{n}", formatInt(list.length)),
          c,
        ))
        .child(mutedText(formatMetricWithUnit(summary.totalValue ?? 0, metric, lang), c)))
      .child(v_flex().w_full().h(listH).flex_none().gap(AGENT_ROW_GAP)
        .children(paged.items.map((agent) => agentRow(agent, {
          selected: agent.id === activeId,
          color: colorMap.get(agent.id) ?? agentColor(agent.id),
          metric,
          maxVal,
          lang,
          c,
          onSelect: select,
        })))))
    .child(pagerBar({
      id: "ins-agent-list-pager",
      divided: false,
      paged,
      onPage: setAgentsPage,
      c,
      lang,
      note: rollupNote,
    }));
}

// The sessions under the projects: filter by project (its top three), 5/page.
function agentSessionsBlock(detail, ctx) {
  const { c, lang, metric, logo, openProject, sessionsPage, setSessionsPage, sessionProjectFilter, setSessionProjectFilter } = ctx;
  const s = tr(lang);
  const allSessions = detail.sessionList ?? [];
  // Filter by project, as a project's sessions filter by agent: its top three.
  const sessionProjects = (detail.projects ?? [])
    .filter((p) => allSessions.some((session) => session.projectKey === p.key)).slice(0, 3);
  const activeProject = sessionProjectFilter && sessionProjects.some((p) => p.key === sessionProjectFilter) ? sessionProjectFilter : "all";
  const shown = activeProject === "all" ? allSessions : allSessions.filter((session) => session.projectKey === activeProject);
  const paged = paginate(shown, sessionsPage, SESSIONS_PAGE_SIZE);
  const listH = SESSIONS_PAGE_SIZE * SESSION_ROW_H;
  const hasMultipleMachines = new Set(allSessions.map((session) => session.machine ?? null)).size > 1;

  const header = h_flex().w_full().h(20).flex_none().items_center().gap(G.sm).border_b(1).border_color(c.border)
    .child(div().w(124).flex_none().child(metaLabel(s("projColProject"), c)))
    .child(div().flex_1().min_w(0).child(metaLabel(s("projColModel"), c)))
    .child(headCell(46, s("projColTurns"), c, s("projTurnsTip")))
    .child(headCell(58, s("projColTokens"), c))
    .child(headCell(54, s("projColCost"), c))
    .child(headCell(54, s("projColTime"), c, s("projTimeTip")))
    .child(headCell(66, s("projColLast"), c));

  const row = (session, idx) => {
    const projLabel = session.projectKey
      ? projectDisplayLabel({ key: session.projectKey, name: session.projectName }, lang)
      : s("unknownProject");
    const canJump = Boolean(openProject && session.projectKey);
    const model = modelDisplayName(session.model, lang);
    const file = logo(session.model);
    const machineTag = hasMultipleMachines && session.machine ? session.machine : null;
    const tip = [
      `${projLabel} · ${model}`,
      session.machine ? `${s("filterMachine")}: ${session.machine}` : null,
      `${s("projColStarted")}: ${stamp(session.firstMs, lang)}`,
      `${s("projColLast")}: ${stamp(session.lastMs, lang)}`,
      session.id,
    ].filter(Boolean).join("\n");

    return h_flex().id(`ins-agent-session-${paged.start + idx}`).w_full().h(SESSION_ROW_H).flex_none()
      .items_center().gap(G.sm).hint(tip)
      // Lines between rows only: the last one never doubles the pager.
      .when(idx > 0, (el) => el.border_t(1).border_color(c.border))
      .child(div().w(124).flex_none().min_w(0).truncate().text_size(T.body)
        .text_color(session.projectKey ? c.text : c.dim)
        .when(canJump, (el) => el.cursor_pointer().hover((st) => st.text_color(c.accent))
          .hint(s("projClickProjectTip"))
          .on_click((_e, cx) => openProject(session.projectKey, cx)))
        .child(projLabel))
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

  return v_flex().w_full().flex_none()
    .child(v_flex().w_full().gap(G.xs)
      .child(h_flex().w_full().h(20).items_center().justify_between().gap(G.sm)
        .child(metaLabel(s("recentSessions"), c))
        .when(sessionProjects.length > 1, (el) => el.child(filterPills({
          id: "ins-agent-ses",
          options: sessionProjects.map((p) => ({ key: p.key, label: projectDisplayLabel(p, lang) })),
          active: activeProject,
          onPick: (key, cx) => setSessionProjectFilter(key, cx),
          c,
          lang,
        }))))
      .child(header)
      .child(v_flex().w_full().h(listH).flex_none()
        .when(!paged.items.length, (el) => el.items_center().justify_center()
          .child(mutedText(s("agentNoProjectSessions"), c, T.body)))
        .when(paged.items.length > 0, (el) => el.children(paged.items.map(row))))
      .child(pagerBar({
        id: "ins-agent-sessions-pager",
      divided: false,
        paged,
        onPage: setSessionsPage,
        c,
        lang,
        totalLabel: activeProject === "all" ? detail.sessionCount : shown.length,
      })));
}

function agentDetailPane(detail, ctx) {
  const {
    c,
    lang,
    metric,
    logo,
    openProject,
    width,
    projectsPage,
    setProjectsPage,
    modelsPage,
    setModelsPage,
  } = ctx;
  const s = tr(lang);
  const name = agentDisplayName(detail.id, lang);
  const hitRate = formatHitRate(detail.input, detail.cacheRead);
  const compactKpi = width < 1040;
  const machineTags = (detail.machines ?? []).length > 1
    ? detail.machines.map((m) => (m === null ? machineLabel(THIS_COMPUTER, lang) : m))
    : [];

  const subtitleParts = [
    detail.projectCount > 0 ? `${formatInt(detail.projectCount)} ${s("unitProjects")}` : null,
    detail.modelCount > 0 ? `${formatInt(detail.modelCount)} ${s("unitModels")}` : null,
    detail.lastMs ? `${s("projColLast")} ${since(detail.lastMs, lang)}` : null,
  ].filter(Boolean).join(" · ") || "—";

  const rollupTip = detail.rollupTokens > 0
    ? s("agentRollupNote")
      .replace("{tokens}", `${formatCompact(detail.rollupTokens, lang)} ${s("unitTokens")}`)
      .replace("{reqs}", formatCompact(detail.rollupRequests, lang))
    : null;

  const kpis = [
    {
      label: s("projColTokens"),
      value: formatCompact(detail.tokens, lang),
      note: `${formatCompact(detail.input, lang)} / ${formatCompact(detail.output, lang)}`,
      tooltip: `${formatTooltipNumber(detail.tokens, lang)} ${s("unitTokens")}\n${s("inShort")} ${formatTooltipNumber(detail.input, lang)} · ${s("outShort")} ${formatTooltipNumber(detail.output, lang)}`,
    },
    {
      label: s("projColCost"),
      value: formatCost(detail.cost),
      note: detail.requests > 0 ? `${formatCost(detail.avgCostPerReq)} ${s("perReq")}` : "—",
      tooltip: `${formatCost(detail.cost)} (${formatCost(detail.avgCostPerReq)} ${s("perReq")})`,
    },
    {
      label: s("requests"),
      value: formatCompact(detail.requests, lang),
      note: detail.sessions > 0 ? `${formatInt(detail.sessions)} ${s("unitSessions")}` : "—",
      tooltip: `${formatTooltipNumber(detail.requests, lang)} ${s("unitRequests")} · ${formatInt(detail.sessions)} ${s("unitSessions")}`,
    },
    {
      label: s("projColTime"),
      value: formatDuration(detail.busyMs, lang),
      note: detail.firstMs ? `${s("projFirst")} ${since(detail.firstMs, lang)}` : "—",
      tooltip: `${s("projTimeTip")}${detail.firstMs ? `\n${s("projFirst")}: ${stamp(detail.firstMs, lang)}` : ""}${detail.lastMs ? `\n${s("projColLast")}: ${stamp(detail.lastMs, lang)}` : ""}`,
    },
    // The same five as the project detail, in the same order.
    {
      label: s("cacheHit"),
      value: hitRate,
      note: detail.avgTokensPerReq > 0 ? `${s("agentAvgTokensTurn")} ${formatCompact(detail.avgTokensPerReq, lang)}` : "—",
      tooltip: `${formatTooltipNumber(detail.cacheRead, lang)} / ${formatTooltipNumber(detail.input + detail.cacheRead, lang)}`,
    },
  ];

  const projColors = projectColorMap(detail.projects.map((p) => p.key));

  // One view, as the project detail: the projects this agent worked in
  // (3/page, with what the trend card above doesn't carry: sessions, cost,
  // last active), then its sessions.
  // Fills the card (at least DETAIL_BODY_H), so its pager sits at the card's foot,
  // level with the ranking's pager beside it.
  const body = v_flex().w_full().min_h(DETAIL_BODY_H).flex_1().justify_between()
    // A row, so the list's flex basis sets its width, not its height.
    .child(h_flex().w_full().flex_none().child(breakdownBarCard({
      idPrefix: "ins-agent-proj",
      title: s("agentProjectsTitle"),
      entries: detail.projects,
      metric,
      colorFor: (entry) => projColors.get(entry.key) ?? c.accent,
      iconFor: (entry) => div().size(7).flex_none().rounded_full().bg(projColors.get(entry.key) ?? c.accent),
      labelFor: (entry) => projectDisplayLabel(entry, lang),
      tooltipFor: (entry) => `${projectDisplayLabel(entry, lang)} · ${formatMetricTooltip(entry.value, metric, lang)} (${sharePct(entry.share)})\n${formatInt(entry.sessions)} ${s("unitSessions")} · ${formatCost(entry.cost)} · ${formatDuration(entry.busyMs, lang)}`,
      lang,
      c,
      onClickEntry: openProject ? (entry, cx) => openProject(entry.key, cx) : null,
      clickTip: s("projClickProjectTip"),
      emptyText: s("agentNoProjectSessions"),
      page: projectsPage,
      pageSize: LINKS_PAGE_SIZE,
      rowHeight: 28,
      onPage: setProjectsPage,
      bare: true,
      labelW: 150,
      extraCols: distributionCols(metric, lang, s),
    })))
    .child(div().w_full().h(1).flex_none().bg(c.border))
    .child(agentSessionsBlock(detail, ctx));

  return v_flex().w_full().flex_1().gap(G.md)
    .child(card(c, G.md, G.md)
      .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
        .child(h_flex().flex_1().min_w(0).items_center().gap(10)
          .child(h_flex().size(30).flex_none().rounded(R.control).bg(c.secondary).border_1().border_color(c.border)
            .items_center().justify_center()
            .child(agentIcon(detail.id, 17, c, { tinted: true })))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().text_size(15).font_semibold().text_color(c.text).truncate().child(name))
            .child(div().text_size(T.small).text_color(c.dim).truncate().child(subtitleParts))))
        .child(h_flex().flex_none().items_center().gap(4)
          .when(Boolean(rollupTip), (el) => el.child(
            smallTag(s("rollupBadge").replace("{tokens}", formatCompact(detail.rollupTokens, lang)), c).hint(rollupTip),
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

/** Full Agents section body (below its toolbar). */
export function agentsBody(agents, ctx) {
  const { c, lang, width = 960 } = ctx;
  const s = tr(lang);
  const metric = agents?.metric ?? "tokens";
  const fullCtx = { ...ctx, metric };

  if (!agents?.list?.length) {
    return card(c).child(mutedText(s("agentNone"), c, T.body));
  }

  const allKeys = [...new Set([...(agents.series?.keys ?? []), ...agents.list.map((a) => a.id)])];
  const colorMap = agentColorMap(allKeys);

  const scopeLabel = agents.period !== "all"
    ? rangeLabel(agents.period, lang)
    : agents.series?.granularity === "week"
      ? weeksSpanLabel(agents.series.weeks.length, lang)
      : (lang === "zh" ? `近 ${agents.series?.weeks?.length ?? 0} 天` : `${agents.series?.weeks?.length ?? 0} days`);
  const trendSubtitle = [
    scopeLabel,
    formatMetricWithUnit(agents.series?.windowTotal ?? 0, metric, lang),
    metric === "tokens" ? (agents.includeCache ? s("cacheIncluded") : s("cacheExcluded")) : null,
  ].filter(Boolean).join(" · ");

  const trend = agentTrendStackCard({
    id: "ins-agents-trend",
    title: s("agentTrendTitle"),
    subtitle: trendSubtitle,
    series: agents.series,
    colorMap,
    labelFor: (item) => (item.key === "Other" ? s("otherModel") : agentDisplayName(item.key, lang)),
    metric,
    lang,
    c,
    emptyText: s("agentNone"),
    rankOf: (item) => agents.monthTokens?.[item.key],
  });

  const wide = width >= 860;
  const masterWidth = width >= 1060 ? 364 : 324;
  const master = agentDirectoryCard(agents, colorMap, fullCtx);
  const detail = agents.detail ? agentDetailPane(agents.detail, fullCtx) : null;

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
