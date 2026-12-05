import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  OTHER_CHART_COLOR,
  formatCompact,
  formatCost,
  formatCostCompact,
  formatHitRate,
  formatInt,
  modelChartColor,
  parseDay,
} from "../lib/insights-data.js";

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
        .when(!on, (e) => e.text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => onPick(item.key, cx)))
        .child(item.label);
    }));
}

function kpiTile(label, value, detail, tooltip, t) {
  return v_flex().flex_1().min_w(0).px(8).py(6).gap(2).rounded(6)
    .border_1().border_color(t.border).bg(t.surface ?? t.background)
    .tooltip(tooltip)
    .child(div().text_size(9).font_medium().text_color(t.dim).child(label.toUpperCase()))
    .child(div().text_size(13.5).font_semibold().text_color(t.foreground).truncate().child(value))
    .child(div().text_size(9.5).text_color(t.dim).truncate().child(detail));
}

function summaryGrid(totals, t) {
  const avgCost = totals.messages > 0 ? totals.cost / totals.messages : 0;
  const hitRate = formatHitRate(totals.input, totals.cacheRead);
  return v_flex().gap(6)
    .child(h_flex().gap(6)
      .child(kpiTile(
        "Total tokens",
        formatCompact(totals.total),
        `In ${formatCompact(totals.input)} · Out ${formatCompact(totals.output)}`,
        `${formatInt(totals.total)} tokens\nInput ${formatInt(totals.input)} · Output ${formatInt(totals.output)}`,
        t,
      ))
      .child(kpiTile(
        "Requests",
        formatCompact(totals.messages),
        `${formatInt(totals.sessions)} sessions`,
        `${formatInt(totals.messages)} requests across ${formatInt(totals.sessions)} sessions`,
        t,
      )))
    .child(h_flex().gap(6)
      .child(kpiTile(
        "Total cost",
        formatCost(totals.cost),
        totals.messages > 0 ? `${formatCost(avgCost)} / req` : "No requests",
        `${formatCost(totals.cost)} total cost`,
        t,
      ))
      .child(kpiTile(
        "Cache hit",
        hitRate,
        `Write ${formatCompact(totals.cacheWrite)} · Hit ${formatCompact(totals.cacheRead)}`,
        `${hitRate} cache hit rate\nWrite ${formatInt(totals.cacheWrite)} · Read ${formatInt(totals.cacheRead)}`,
        t,
      )));
}

function xLabelAt(buckets, index, granularity) {
  const n = buckets.length;
  const label = buckets[index].label;
  if (granularity === "hour") return index % 4 === 0 ? label : "";
  if (granularity === "day") {
    if (n <= 12) return label;
    return parseDay(buckets[index].key).getUTCDay() === 0 ? label : "";
  }
  const month = buckets[index].key.slice(0, 7);
  if (index === 0) {
    const nextMonth = n > 1 ? buckets[1].key.slice(0, 7) : null;
    return nextMonth && nextMonth !== month ? "" : label;
  }
  return month !== buckets[index - 1].key.slice(0, 7) ? label : "";
}

function modelChart(series, range, selectedMetric, onMetricPick, t) {
  const metric = series.metric;
  const buckets = series.buckets ?? [];
  const maxTotal = series.maxTotal || 0;
  const colors = new Map((series.models ?? []).map((name, i) => [name, modelChartColor(name, i)]));
  const axisW = metric === "cost" ? 40 : 28;
  const barGap = 2;

  const formatAxis = (v) => (metric === "cost" ? formatCostCompact(v) : formatCompact(v));
  const formatAmount = (v) => (metric === "cost"
    ? formatCost(v)
    : metric === "requests"
      ? `${formatInt(v)} requests`
      : `${formatCompact(v)} tokens`);

  const scopeValue = metric === "cost"
    ? formatCost(series.windowTotal)
    : metric === "requests"
      ? `${formatCompact(series.windowTotal)} requests`
      : `${formatCompact(series.windowTotal)} tokens`;
  const scopeLabel = series.granularity === "week" ? `${buckets.length} weeks` : range.label;

  const bar = (bucket) => v_flex().flex_1().min_w(0).h(CHART_H).justify_end()
    .tooltip(`${bucket.tooltipTitle} · ${formatAmount(bucket.total)}`)
    .when(bucket.total > 0 && maxTotal > 0, (el) => el.child(
      v_flex().w_full().flex_none()
        .h(Math.max(2, Math.round((bucket.total / maxTotal) * CHART_H)))
        .children(bucket.segments.map((seg) => div()
          .w_full()
          .flex_grow(Math.max(0.001, seg.value))
          .bg(colors.get(seg.name) ?? OTHER_CHART_COLOR)
          .tooltip(`${seg.name} · ${formatAmount(seg.value)}`))),
    ));

  const axisLabel = (s) => div().text_size(8.5).text_color(t.dim).whitespace_nowrap().child(s);

  return v_flex().gap(8).p(9).rounded(6).border_1().border_color(t.border).bg(t.surface ?? t.background)
    .child(h_flex().items_center().justify_between().gap(6)
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(11.5).font_semibold().text_color(t.foreground).child("Top models"))
        .child(div().text_size(9.5).text_color(t.dim).truncate().child(`${scopeLabel} · ${scopeValue}`)))
      .child(segmented("ul-ins-metric", [
        { key: "tokens", label: "Tokens" },
        { key: "requests", label: "Requests" },
        { key: "cost", label: "Cost" },
      ], selectedMetric, onMetricPick, t, { compact: true })))
    .when(maxTotal === 0, (el) => el.child(
      div().py(20).flex().justify_center().text_size(11).text_color(t.dim).child("No model usage in this range."),
    ))
    .when(maxTotal > 0, (el) => el.child(v_flex().gap(4)
      .child(h_flex().gap(6).items_end()
        .child(v_flex().w(axisW).flex_none().h(CHART_H).justify_between()
          .child(axisLabel(formatAxis(maxTotal)))
          .child(axisLabel(formatAxis(maxTotal / 2)))
          .child(axisLabel(metric === "cost" ? "$0" : "0")))
        .child(h_flex().flex_1().min_w(0).gap(barGap).items_end().children(buckets.map(bar))))
      .child(h_flex().gap(6)
        .child(div().w(axisW).flex_none())
        .child(h_flex().flex_1().min_w(0).gap(barGap)
          .children(buckets.map((_b, i) => div().flex_1().min_w(0).text_size(8.5).text_color(t.dim).whitespace_nowrap()
            .child(xLabelAt(buckets, i, series.granularity))))))));
}

export function insightsPanelContent(panel) {
  const { t, act, insights, insightsLoading, insightsPeriod, insightsMetric } = panel;
  const periodData = insights?.periods?.[insightsPeriod] ?? null;
  const series = periodData?.series?.[insightsMetric] ?? null;

  return v_flex().gap(8)
    .when(!periodData && insightsLoading, (el) => el.child(
      div().py(32).flex().justify_center().text_size(11.5).text_color(t.dim).child("Loading insights…"),
    ))
    .when(!periodData && !insightsLoading, (el) => el.child(
      div().py(32).flex().justify_center().text_size(11.5).text_color(t.dim).child("No usage data found."),
    ))
    .when(Boolean(periodData && series), (el) => el
      .child(summaryGrid(periodData.totals, t))
      .child(modelChart(series, periodData.range, insightsMetric, act.setInsightsMetric, t)))
    .child(segmented("ul-ins-period", [
      { key: "day", label: "Today" },
      { key: "week", label: "Week" },
      { key: "month", label: "Month" },
      { key: "all", label: "All" },
    ], insightsPeriod, act.setInsightsPeriod, t, { fill: true }));
}
