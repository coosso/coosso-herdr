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
import { OTHER_CHART_COLOR, chartBucketTitle, chartXLabel, modelColorMap } from "../../shared/chart.js";
import { formatTooltipNumber, modelDisplayName, rangeLabel, tr, weeksSpanLabel } from "../../shared/i18n.js";

const CHART_H = 104;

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

// One compact tile: label and value; the breakdown lives in the tooltip so
// four tiles fit on one line.
function kpiTile(label, value, detail, tooltip, t) {
  return v_flex().flex_1().min_w(0).px(8).py(6).gap(2).rounded(6)
    .border_1().border_color(t.border).bg(t.surface ?? t.background)
    .tooltip(tooltip)
    .child(div().text_size(9).font_medium().text_color(t.dim).truncate().child(label.toUpperCase()))
    .child(div().text_size(13).font_semibold().text_color(t.foreground).truncate().child(value));
}

function summaryGrid(totals, lang, s, t) {
  const avgCost = totals.messages > 0 ? totals.cost / totals.messages : 0;
  const hitRate = formatHitRate(totals.input, totals.cacheRead);
  return h_flex().gap(6)
      .child(kpiTile(
        s("totalTokens"),
        formatCompact(totals.total, lang),
        `${s("inShort")} ${formatCompact(totals.input, lang)} · ${s("outShort")} ${formatCompact(totals.output, lang)}`,
        `${formatTooltipNumber(totals.total, lang)} ${s("unitTokens")}\n${s("inShort")} ${formatTooltipNumber(totals.input, lang)} · ${s("outShort")} ${formatTooltipNumber(totals.output, lang)}`,
        t,
      ))
      .child(kpiTile(
        s("requests"),
        formatCompact(totals.messages, lang),
        `${formatCompact(totals.sessions, lang)} ${s("unitSessions")}`,
        `${formatTooltipNumber(totals.messages, lang)} ${s("unitRequests")} · ${formatTooltipNumber(totals.sessions, lang)} ${s("unitSessions")}`,
        t,
      ))
      .child(kpiTile(
        s("totalCost"),
        formatCost(totals.cost),
        null,
        totals.messages > 0 ? `${formatCost(totals.cost)}\n${formatCost(avgCost)} ${s("perReq")}` : formatCost(totals.cost),
        t,
      ))
      .child(kpiTile(
        s("cacheHit"),
        hitRate,
        `${s("writeShort")} ${formatCompact(totals.cacheWrite, lang)} · ${s("hitShort")} ${formatCompact(totals.cacheRead, lang)}`,
        `${hitRate}\n${s("writeShort")} ${formatTooltipNumber(totals.cacheWrite, lang)} · ${s("hitShort")} ${formatTooltipNumber(totals.cacheRead, lang)}`,
        t,
      ));
}

function modelChart(series, range, selectedMetric, onMetricPick, lang, s, t) {
  const metric = series.metric;
  const buckets = series.weeks ?? [];
  const maxTotal = series.maxTotal || 0;
  const colors = modelColorMap(series.models);
  const axisW = metric === "cost" ? 42 : lang === "zh" ? 38 : 28;
  const barGap = 2;

  const formatAxis = (v) => (metric === "cost" ? formatCostCompact(v, lang) : formatCompact(v, lang));
  const formatAmount = (v) => (metric === "cost"
    ? formatCost(v)
    : metric === "requests"
      ? `${formatCompact(v, lang)} ${s("unitRequests")}`
      : `${formatCompact(v, lang)} ${s("unitTokens")}`);

  const scopeValue = formatAmount(series.windowTotal);
  const scopeLabel = series.granularity === "week" ? weeksSpanLabel(buckets.length, lang) : rangeLabel(range.period, lang);

  // Bars are sized in percent of the plot, so the plot can take whatever
  // height the popover has left without leaving a gap below it.
  const bar = (bucket) => v_flex().flex_1().min_w(0).h_full().justify_end()
    .tooltip(`${chartBucketTitle(bucket, series.granularity, lang)} · ${formatAmount(bucket.total)}`)
    .when(bucket.total > 0 && maxTotal > 0, (el) => el.child(
      v_flex().w_full().flex_none()
        .h(`${Math.max(1.5, (bucket.total / maxTotal) * 100)}%`)
        .children(bucket.segments.map((seg) => {
          const amount = seg.value ?? seg.tokens ?? 0;
          return div()
            .w_full()
            .flex_grow(Math.max(0.001, amount))
            .bg(colors.get(seg.name) ?? OTHER_CHART_COLOR)
            .tooltip(`${modelDisplayName(seg.name, lang)} · ${formatAmount(amount)}`);
        })),
    ));

  const axisLabel = (text) => div().text_size(8.5).text_color(t.dim).whitespace_nowrap().child(text);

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
        .child(h_flex().flex_1().min_w(0).h_full().gap(barGap).items_end().children(buckets.map(bar))))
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

  // The chart takes the free height, so the period switch stays right above
  // the footer in both modes with no gap.
  return v_flex().flex_1().min_h(0).gap(8)
    .when(hasMultipleMachines, (el) => el.child(
      segmented("ul-stats-machine", machineItems, activeMachine, act.setStatsMachine, t, { fill: true, compact: true }),
    ))
    .when(!periodData && statsLoading, (el) => el.child(
      div().py(32).flex().justify_center().text_size(11.5).text_color(t.dim).child(s("loadingStats")),
    ))
    .when(!periodData && !statsLoading, (el) => el.child(
      div().py(32).flex().justify_center().text_size(11.5).text_color(t.dim).child(s("noUsageData")),
    ))
    .when(Boolean(periodData && series), (el) => el
      .child(summaryGrid(periodData.totals, lang, s, t))
      .child(modelChart(series, periodData.range, statsMetric, act.setStatsMetric, lang, s, t)))
    .when(!(periodData && series), (el) => el.child(div().flex_1()))
    .child(segmented("ul-stats-period", [
      { key: "day", label: s("periodToday") },
      { key: "week", label: s("periodWeek") },
      { key: "month", label: s("periodMonth") },
      { key: "all", label: s("periodAll") },
    ], statsPeriod, act.setStatsPeriod, t, { fill: true }));
}
