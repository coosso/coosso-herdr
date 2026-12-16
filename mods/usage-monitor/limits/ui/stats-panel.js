import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  THIS_COMPUTER,
  formatCompact,
  formatCost,
  formatCostCompact,
  formatHitRate,
  machineLabel,
} from "../../stats/analytics.js";
import {
  OTHER_CHART_COLOR,
  capTopModelSeries,
  chartLegendOccluded,
  chartXLabel,
  modelColorMap,
} from "../../shared/chart.js";
import { modelDisplayName, rangeLabel, tr, weeksSpanLabel } from "../../shared/i18n.js";

const CHART_H = 104;
const PANEL_W = 376;
const MAX_TOP_MODELS = 4;
const LEGEND_TOP = 2;
const LEGEND_LEFT = 2;
const LEGEND_ROW_H = 13;
const LEGEND_PAD_X = 3;
const LEGEND_PAD_Y = 2;
const LEGEND_DOT = 6;
const LEGEND_DOT_GAP = 4;
const LEGEND_COL_GAP = 5;

const tint = (hex, alpha) => (/^#[0-9a-f]{6}/i.test(String(hex)) ? `${String(hex).slice(0, 7)}${alpha}` : hex);

function estimateTextPx(text, size = 9) {
  let width = 0;
  for (const ch of String(text ?? "")) {
    if (/[\u3000-\u9fff\uff00-\uffef]/.test(ch)) width += size * 1.02;
    else if (/[A-Z0-9$]/.test(ch)) width += size * 0.64;
    else if (/[\s.,:'\-/()]/.test(ch)) width += size * 0.32;
    else width += size * 0.54;
  }
  return width;
}

function segmented(id, items, selected, onPick, t, { fill = false, compact = false } = {}) {
  const px = compact ? 6 : 8;
  const textSize = compact ? 10 : 10.5;
  return h_flex().id(id).when(fill, (e) => e.w_full()).when(!fill, (e) => e.flex_none())
    .p(2).gap(2).rounded(6).border_1().border_color(t.border).bg(t.background)
    .children(items.map((item) => {
      const on = item.key === selected;
      return div().id(`${id}-${item.key}`).when(fill, (e) => e.flex_1().flex().justify_center())
        .px(px).py(2).rounded(4).text_size(textSize).whitespace_nowrap()
        .when(on, (e) => e.bg(t.raised).text_color(t.foreground).font_medium().border_1().border_color(t.border))
        .when(!on, (e) => e.text_color(t.muted).cursor_pointer().hover((st) => st.text_color(t.foreground))
          .on_click((_e, cx) => onPick(item.key, cx)))
        .child(item.label);
    }));
}

// One compact tile: label and value, so four tiles fit on one line. The
// popover shows no tooltips.
function kpiTile(label, value, t) {
  return v_flex().flex_1().min_w(0).px(8).py(6).gap(2).rounded(6)
    .border_1().border_color(t.border).bg(t.surface ?? t.background)
    .child(div().text_size(9).font_medium().text_color(t.dim).truncate().child(label.toUpperCase()))
    .child(div().text_size(13).font_semibold().text_color(t.foreground).truncate().child(value));
}

function summaryGrid(totals, lang, s, t) {
  return h_flex().gap(6)
    .child(kpiTile(s("totalTokens"), formatCompact(totals.total, lang), t))
    .child(kpiTile(s("requests"), formatCompact(totals.messages, lang), t))
    .child(kpiTile(s("totalCost"), formatCost(totals.cost), t))
    .child(kpiTile(s("cacheHit"), formatHitRate(totals.input, totals.cacheRead), t));
}

function modelChart(series, range, selectedMetric, onMetricPick, lang, s, t, layout = {}) {
  const { series: capped, rows: legendRows } = capTopModelSeries(series, MAX_TOP_MODELS);
  const metric = capped.metric;
  const buckets = capped.weeks ?? [];
  const maxTotal = capped.maxTotal || 0;
  const colors = modelColorMap(capped.models);
  const axisW = metric === "cost" ? 42 : lang === "zh" ? 38 : 28;
  const barGap = 2;

  const formatAxis = (v) => (metric === "cost" ? formatCostCompact(v, lang) : formatCompact(v, lang));
  const formatAmount = (v) => (metric === "cost"
    ? formatCost(v)
    : metric === "requests"
      ? `${formatCompact(v, lang)} ${s("unitRequests")}`
      : `${formatCompact(v, lang)} ${s("unitTokens")}`);
  const formatLegendValue = (value) => (metric === "cost"
    ? formatCost(value)
    : formatCompact(value, lang));

  const scopeValue = formatAmount(capped.windowTotal);
  const scopeLabel = capped.granularity === "week" ? weeksSpanLabel(buckets.length, lang) : rangeLabel(range.period, lang);

  // Bars are sized in percent of the plot, so the plot can take whatever
  // height the popover has left without leaving a gap below it.
  const bar = (bucket) => v_flex().flex_1().min_w(0).h_full().justify_end()
    .when(bucket.total > 0 && maxTotal > 0, (el) => el.child(
      v_flex().w_full().flex_none()
        .h(`${Math.max(1.5, (bucket.total / maxTotal) * 100)}%`)
        .children(bucket.segments.map((seg) => {
          const amount = seg.value ?? seg.tokens ?? 0;
          return div()
            .w_full()
            .flex_grow(Math.max(0.001, amount))
            .bg(colors.get(seg.name) ?? OTHER_CHART_COLOR);
        })),
    ));

  const axisLabel = (text) => div().text_size(8.5).text_color(t.dim).whitespace_nowrap().child(text);

  // Estimate plot dimensions until `on_size_change` reports the exact box.
  const panelW = layout.panelW > 0 ? layout.panelW : PANEL_W;
  const estPlotW = Math.max(160, panelW - 26 - 20 - axisW - 6);
  const panelTotalH = layout.panelH > 0 ? layout.panelH : 380;
  const estPlotH = Math.max(CHART_H - 16, panelTotalH - 231 - (layout.hasMultipleMachines ? 32 : 0));
  const plotW = layout.plotSize?.w > 40 ? layout.plotSize.w : estPlotW;
  const plotH = layout.plotSize?.h > 40 ? layout.plotSize.h : estPlotH;

  // Inset model legend fixed at the plot's top-left corner across all periods
  // and metrics, adding a subtle surface scrim only when tall bars rise behind it.
  const legendItems = legendRows.map((item) => ({
    name: item.name,
    label: modelDisplayName(item.name, lang),
    valueText: formatLegendValue(item.value),
  }));
  let legendOverlay = null;
  if (maxTotal > 0 && legendItems.length > 0) {
    const maxNameW = Math.min(116, Math.max(64, Math.floor(plotW * 0.46)));
    const rawNameW = Math.max(44, ...legendItems.map((it) => Math.ceil(estimateTextPx(it.label, 9)) + 6));
    const nameW = Math.min(maxNameW, rawNameW);
    const valW = Math.max(28, ...legendItems.map((it) => Math.ceil(estimateTextPx(it.valueText, 9)) + 4));
    const legendW = Math.min(
      Math.max(80, Math.floor(plotW - 4)),
      LEGEND_PAD_X * 2 + LEGEND_DOT + LEGEND_DOT_GAP + nameW + LEGEND_COL_GAP + valW,
    );
    const legendH = LEGEND_PAD_Y * 2 + legendItems.length * LEGEND_ROW_H;
    const occluded = chartLegendOccluded({
      buckets,
      maxTotal,
      plotW,
      plotH,
      legendW,
      legendH,
      barGap,
      topPx: LEGEND_TOP,
      leftPx: LEGEND_LEFT,
    });
    const scrimBg = tint(t.surface ?? t.background, "d9");
    legendOverlay = v_flex().id("ul-stats-legend").absolute().top(LEGEND_TOP).left(LEGEND_LEFT)
      .w(legendW).px(LEGEND_PAD_X).py(LEGEND_PAD_Y)
      .when(occluded, (el) => el.rounded(4).bg(scrimBg))
      .children(legendItems.map((item, idx) => h_flex().id(`ul-stats-leg-${idx}`).w_full().h(LEGEND_ROW_H).items_center().gap(LEGEND_COL_GAP)
        .child(h_flex().flex_1().min_w(0).items_center().gap(LEGEND_DOT_GAP)
          .child(div().size(LEGEND_DOT).flex_none().rounded_full().bg(colors.get(item.name) ?? OTHER_CHART_COLOR))
          .child(div().min_w(0).truncate().text_size(9).text_color(t.foreground).child(item.label)))
        .child(div().min_w(valW).flex_none().text_right().whitespace_nowrap()
          .text_size(9).font_medium().text_color(t.foreground).child(item.valueText))));
  }

  const plot = div().id("ul-stats-plot").flex_1().min_w(0).h_full().relative().overflow_hidden()
    .when(Boolean(layout.onPlotSize), (el) => el.on_size_change((size, cx) => layout.onPlotSize(size, cx)))
    .child(h_flex().size_full().gap(barGap).items_end().children(buckets.map(bar)))
    .when(Boolean(legendOverlay), (el) => el.child(legendOverlay));

  return v_flex().flex_1().min_h(0).gap(8).p(9).rounded(6).border_1().border_color(t.border).bg(t.surface ?? t.background)
    .child(h_flex().items_center().justify_between().gap(6)
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(11.5).font_semibold().text_color(t.foreground).child(s("topModels")))
        .child(div().text_size(9.5).text_color(t.dim).truncate().child(`${scopeLabel} · ${scopeValue}`)))
      .child(segmented("ul-stats-metric", [
        { key: "tokens", label: s("metricTokens") },
        { key: "requests", label: s("metricRequests") },
        { key: "cost", label: s("metricCost") },
      ], selectedMetric, onMetricPick, t, { compact: true })))
    .when(maxTotal === 0, (el) => el.child(
      div().py(20).flex().justify_center().text_size(11).text_color(t.dim).child(s("noModelUsageRange")),
    ))
    .when(maxTotal > 0, (el) => el.child(v_flex().flex_1().min_h(CHART_H).gap(4)
      .child(h_flex().flex_1().min_h(0).gap(6).items_end()
        .child(v_flex().w(axisW).flex_none().h_full().justify_between()
          .child(axisLabel(formatAxis(maxTotal)))
          .child(axisLabel(formatAxis(maxTotal / 2)))
          .child(axisLabel(metric === "cost" ? "$0" : "0")))
        .child(plot))
      .child(h_flex().gap(6)
        .child(div().w(axisW).flex_none())
        // Labels start at their bar and run right, so the last few would spill
        // past the chart: leave those out and clip the row.
        .child(h_flex().flex_1().min_w(0).gap(barGap).overflow_hidden()
          .children(buckets.map((_b, i) => div().flex_1().min_w(0).text_size(8.5).text_color(t.dim).whitespace_nowrap()
            .child(i > buckets.length - 4 ? "" : chartXLabel(buckets, i, series.granularity, lang))))))));
}

export function statsPanelContent(panel) {
  const { t, act, prefs, stats, statsLoading, statsPeriod, statsMetric, statsMachine = "all" } = panel;
  const lang = prefs?.language ?? "en";
  const s = tr(lang);
  const machines = Array.isArray(stats?.machines) ? stats.machines : [];
  const hasMultipleMachines = machines.length > 1;
  const activeMachine = hasMultipleMachines && statsMachine !== "all" && stats?.byMachine?.[statsMachine]
    ? statsMachine
    : "all";
  const sourcePeriods = activeMachine === "all"
    ? stats?.periods
    : stats?.byMachine?.[activeMachine];
  const periodData = sourcePeriods?.[statsPeriod] ?? null;
  const series = periodData?.series?.[statsMetric] ?? null;

  const machineItems = hasMultipleMachines
    ? [
      { key: "all", label: s("periodAll") },
      ...machines.map((key) => ({
        key,
        label: key === THIS_COMPUTER ? machineLabel(THIS_COMPUTER, lang) : machineLabel(key, lang),
      })),
    ]
    : [];

  const machineSwitch = hasMultipleMachines
    ? segmented("ul-stats-machine", machineItems, activeMachine, act.setStatsMachine, t, { fill: true, compact: true })
    : null;
  const periodSwitch = segmented("ul-stats-period", [
    { key: "all", label: s("periodAll") },
    { key: "month", label: s("periodMonth") },
    { key: "week", label: s("periodWeek") },
    { key: "day", label: s("periodToday") },
  ], statsPeriod, act.setStatsPeriod, t, { fill: true });
  const ready = Boolean(periodData && series);
  const status = ready
    ? null
    : div().py(32).flex().justify_center().text_size(11.5).text_color(t.dim)
      .child(s(statsLoading ? "loadingStats" : "noUsageData"));
  const kpis = ready ? summaryGrid(periodData.totals, lang, s, t) : null;
  const chartLayout = {
    panelW: panel.standalone && panel.menubar?.baseW > 0 ? panel.menubar.baseW : PANEL_W,
    panelH: panel.standalone ? (panel.menubar?.winH || 380) : (panel.panelH || panel.minH || 380),
    hasMultipleMachines,
    plotSize: panel.statsPlotSize ?? null,
    onPlotSize: panel.onStatsPlotSize ?? null,
  };
  const chart = ready
    ? modelChart(series, periodData.range, statsMetric, act.setStatsMetric, lang, s, t, chartLayout)
    : null;
  const filler = ready ? null : div().flex_1();

  // The chart (or the filler) takes the free height, so the switches stay
  // flush with the panel edges. The bottom-bar popover reads bottom-up from
  // the bar: machine, chart, totals, period. The menu-bar window hangs from
  // the top, so it runs the other way: period, totals, chart, machine.
  const rows = panel.standalone
    ? [periodSwitch, status, kpis, chart, filler, machineSwitch]
    : [machineSwitch, status, chart, kpis, filler, periodSwitch];
  return v_flex().flex_1().min_h(0).gap(8).children(rows.filter(Boolean));
}
