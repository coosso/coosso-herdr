// The two trend forms that replace the shared stacked bars where the data
// asks a different question:
// - Agents are few, and the question is how much they ran together and what
//   part each one took: one stacked area chart with an inset legend.
// - Projects are many, and the question is which were active when: a
//   heat matrix, one row per project, one cell per bucket.
import { PathBuilder, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { G, R, T, card } from "./ui.js";
import { formatMetricAxis, formatMetricTooltip, formatMetricValue, formatMetricWithUnit, sharePct } from "./viz.js";
import { OTHER_CHART_COLOR, chartBucketTitle, chartXLabel } from "../shared/chart.js";
import { tr } from "../shared/i18n.js";
import { STEPS, activityLevel, legendOrder } from "./trend-forms-math.js";
import "./hint.js"; // adds .hint(text) to elements

const pct = (v) => `${Math.max(0, Math.min(100, v)).toFixed(3)}%`;

function header(title, subtitle, c) {
  return h_flex().w_full().flex_wrap().items_baseline().justify_between().gap(G.sm)
    .child(div().text_size(T.card).font_semibold().text_color(c.text).child(title))
    .when(Boolean(subtitle), (el) => el.child(div().text_size(T.small).text_color(c.dim).child(subtitle)));
}

function emptyBlock(height, text, c) {
  return v_flex().w_full().h(height).items_center().justify_center()
    .child(div().text_size(T.body).text_color(c.mutedForeground).child(text));
}

// Date labels under a row of equal cells, with fixed gutters either side.
function xAxis(buckets, granularity, lang, c, { left = 0, right = 0, gap = 0 } = {}) {
  return h_flex().w_full()
    .when(left > 0, (el) => el.child(div().w(left).flex_none()))
    .child(h_flex().flex_1().min_w(0).gap(gap).overflow_hidden()
      .children(buckets.map((_b, i) => div().flex_1().min_w(0).text_size(9).text_color(c.dim).whitespace_nowrap()
        .child(chartXLabel(buckets, i, granularity, lang)))))
    .when(right > 0, (el) => el.child(div().w(right).flex_none()));
}

// Smooth horizontal path through points: each span eases out of one point
// and into the next with flat tangents, so a band never overshoots.
function through(builder, points, first) {
  const n = points.length;
  for (let i = 0; i < n; i += 1) {
    const [x, y] = points[i];
    if (i === 0) {
      if (first) builder.move_to(pct(x), pct(y));
      else builder.line_to(pct(x), pct(y));
      continue;
    }
    const [px, py] = points[i - 1];
    if (py === y) {
      // Collapse consecutive flat points into a single straight segment.
      if (i + 1 < n && points[i + 1][1] === y) continue;
      builder.line_to(pct(x), pct(y));
      continue;
    }
    const mx = (px + x) / 2;
    builder.cubic_bezier_to(pct(x), pct(y), pct(mx), pct(py), pct(mx), pct(y));
  }
  return builder;
}

/**
 * A smooth sparkline on its own scale (line over a faint fill, a hairline
 * baseline), with a hover cell per value. `tipFor(i)` gives each cell's tooltip.
 */
export function sparkline({ id, values, color, c, height = 22, tipFor = null }) {
  const n = values.length;
  if (!n) return div().flex_1().min_w(0).h(height);
  const peak = Math.max(...values);
  const xs = values.map((_v, i) => ((i + 0.5) / n) * 100);
  // Zero sits just above the floor so an idle stretch still shows its line;
  // 12% headroom above the peak.
  const pts = values.map((v, i) => [xs[i], 94 - (peak > 0 ? (v / peak) * 82 : 0)]);
  const line = [[0, pts[0][1]], ...pts, [100, pts[pts.length - 1][1]]];
  const area = through(PathBuilder.fill(), line, true).line_to("100%", "100%").line_to("0%", "100%").close().build();
  const stroke = through(PathBuilder.stroke(1.5), line, true).build();
  return div().id(id).flex_1().min_w(0).h(height).relative()
    .child(div().absolute().left(0).bottom(0).w_full().h(1).bg(c.border))
    .child(window.paint_path(area, tint(color, "2e")).absolute().top(0).left(0).size_full())
    .child(window.paint_path(stroke, color).absolute().top(0).left(0).size_full())
    .when(Boolean(tipFor), (el) => el.child(h_flex().absolute().top(0).left(0).size_full()
      .children(values.map((_v, i) => div().flex_1().h_full().hover((st) => st.bg("#ffffff10")).hint(tipFor(i))))));
}

// Agents stacked into one smooth area chart, in the sparkline's style (a
// curve over a translucent fill): each band is one agent's use, the top edge
// is all agents together. A legend in the plot's top-left corner gives each
// agent's colour, total, share and recent change. Hovering a bucket lists its
// total and every agent's part of it.
export function agentTrendStackCard({
  id, title, subtitle = null, series, colorMap, labelFor, metric, lang, c, emptyText = null, height = 168, rankOf = null,
}) {
  const s = tr(lang);
  const buckets = series?.weeks ?? [];
  const items = (series?.items ?? []).filter((item) => item.total > 0);
  // Biggest agent at the bottom, "Other" always on top.
  const bands = [
    ...items.filter((item) => item.key !== "Other").sort((a, b) => b.total - a.total),
    ...items.filter((item) => item.key === "Other"),
  ];
  const n = buckets.length;

  if (!bands.length || !n) {
    return card(c, G.md, G.sm).child(header(title, subtitle, c))
      .child(emptyBlock(120, emptyText ?? s("noModelUsageWindow"), c));
  }

  const total = series.windowTotal || 0;
  const valueOf = buckets.map((b) => new Map(b.segments.map((seg) => [seg.key, seg.value])));
  const valuesFor = (item) => valueOf.map((m) => m.get(item.key) ?? 0);
  const bucketTotals = valueOf.map((m) => bands.reduce((sum, item) => sum + (m.get(item.key) ?? 0), 0));
  const peak = Math.max(0, ...bucketTotals);
  const bucketTitles = buckets.map((b) => chartBucketTitle(b, series.granularity, lang));
  const axisW = metric === "cost" ? 44 : metric === "active" ? 46 : lang === "zh" ? 42 : 32;

  // Stacked edges in percent of the plot: bucket centres, carried flat to the
  // plot's sides like the sparkline; 8% headroom over the tallest bucket.
  const xs = buckets.map((_b, i) => ((i + 0.5) / n) * 100);
  const yOf = (v) => 100 - (peak > 0 ? (v / peak) * 92 : 0);
  const edge = (cum) => {
    const pts = cum.map((v, i) => [xs[i], yOf(v)]);
    return [[0, pts[0][1]], ...pts, [100, pts[pts.length - 1][1]]];
  };
  let below = new Array(n).fill(0);
  const layers = bands.map((item) => {
    const values = valuesFor(item);
    const top = below.map((v, i) => v + values[i]);
    const lower = edge(below);
    const upper = edge(top);
    below = top;
    const color = colorMap.get(item.key) ?? OTHER_CHART_COLOR;
    const area = through(through(PathBuilder.fill(), upper, true), [...lower].reverse(), false).close().build();
    const stroke = through(PathBuilder.stroke(1.5), upper, true).build();
    return { item, color, area, stroke };
  });

  // Each agent's colour, name, amount and share, written straight onto the
  // plot's top-left corner (the stack grows toward recent buckets, so that
  // corner is the emptiest): no box, no bar. Ranked top-down by the agents'
  // last-30-day tokens, whatever the period; "Other" last.
  const legendRows = legendOrder(bands, rankOf).map((item, r) => {
    const color = colorMap.get(item.key) ?? OTHER_CHART_COLOR;
    const label = labelFor(item);
    const share = total > 0 ? item.total / total : 0;
    const num = (w, text, color2, strong = false) => div().w(w).flex_none().text_right().whitespace_nowrap()
      .text_size(T.label).text_color(color2).when(strong, (el) => el.font_medium()).child(text);
    return h_flex().id(`${id}-leg-${r}`).h(17).items_center().gap(6)
      .child(div().size(7).flex_none().rounded_full().bg(color))
      .child(div().w(96).flex_none().truncate().text_size(T.small).text_color(c.text).child(label))
      .child(num(48, formatMetricValue(item.total, metric, lang), c.text, true))
      .child(num(34, sharePct(share), c.mutedForeground));
  });
  const legend = v_flex().id(`${id}-legend`).absolute().top(8).left(8)
    .children(legendRows);

  const plot = div().id(`${id}-plot`).flex_1().min_w(0).h(height).relative()
    .children([0, 50].map((top) => div().absolute().left(0).top(pct(top)).w_full().h(1).bg(c.border).opacity(0.5)))
    .child(div().absolute().left(0).bottom(0).w_full().h(1).bg(c.border))
    .children(layers.map((l) => window.paint_path(l.area, tint(l.color, "4d")).absolute().top(0).left(0).size_full()))
    .children(layers.map((l) => window.paint_path(l.stroke, l.color).absolute().top(0).left(0).size_full()))
    .child(h_flex().absolute().top(0).left(0).size_full()
      .children(buckets.map((_b, i) => {
        const sum = bucketTotals[i];
        const lines = [`${bucketTitles[i]} · ${formatMetricWithUnit(sum, metric, lang)}`];
        for (const item of [...bands].reverse()) {
          const v = valueOf[i].get(item.key) ?? 0;
          if (v > 0) lines.push(`${labelFor(item)} · ${formatMetricWithUnit(v, metric, lang)} (${sharePct(sum > 0 ? v / sum : 0)})`);
        }
        return div().flex_1().h_full().hover((st) => st.bg("#ffffff10")).hint(lines.join("\n"));
      })))
    .child(legend);

  const axisLabel = (text) => div().text_size(9).text_color(c.dim).whitespace_nowrap().child(text);
  return card(c, G.md, G.sm)
    .child(header(title, subtitle, c))
    .child(v_flex().w_full().gap(G.xs)
      .child(h_flex().w_full().gap(G.sm)
        .child(v_flex().w(axisW).flex_none().h(height).justify_between()
          .child(axisLabel(formatMetricAxis(peak / 0.92, metric, lang)))
          .child(axisLabel(formatMetricAxis(peak / 0.92 / 2, metric, lang)))
          .child(axisLabel(metric === "cost" ? "$0" : "0")))
        .child(plot))
      .child(xAxis(buckets, series.granularity, lang, c, { left: axisW + G.sm })));
}

const tint = (hex, alpha) => (/^#[0-9a-f]{6}/i.test(String(hex)) ? `${String(hex).slice(0, 7)}${alpha}` : hex);

/**
 * One row per series item, one cell per bucket in five steps of the item's
 * own color, with its total and share at the end, and the time axis below.
 * Null when nothing in the series has use.
 */
export function activityRows({
  id, series, colorMap, labelFor, metric, lang, c,
  selectedKey = null, onSelect = null, turnsLabel = false,
  labelW = 150, totalW = 84, rowH = 22, cellH = 14, iconFor = null, onClickTip = null,
  maxRows = Infinity, minRows = 0, start = 0,
}) {
  const buckets = series?.weeks ?? [];
  const all = (series?.items ?? []).filter((item) => item.total > 0 && item.key !== "Other");
  // start/maxRows show one page; shades stay relative to every row.
  const rows = all.slice(start, start + maxRows);
  if (!rows.length || !buckets.length) return null;
  const gap = buckets.length > 45 ? 1 : 2;
  const valueOf = buckets.map((b) => new Map(b.segments.map((seg) => [seg.key, seg.value])));
  let max = 0;
  for (const map of valueOf) for (const row of all) max = Math.max(max, map.get(row.key) ?? 0);
  const total = series.windowTotal || 0;

  const bucketTitles = buckets.map((b) => chartBucketTitle(b, series.granularity, lang));
  const rowEl = (item, r) => {
    const color = colorMap.get(item.key) ?? OTHER_CHART_COLOR;
    const label = labelFor(item);
    const active = selectedKey !== null && item.key === selectedKey;
    const share = total > 0 ? item.total / total : 0;
    return h_flex().id(`${id}-row-${start + r}`).w_full().h(rowH).items_center().px(4).rounded(R.control)
      .border_1().border_color(active ? c.border : c.card)
      .when(Boolean(onSelect), (el) => el.cursor_pointer()
        .when(!active, (e) => e.hover((st) => st.border_color(c.border)))
        .when(Boolean(onClickTip), (e) => e.hint(onClickTip))
        .on_click((_e, cx) => onSelect(item.key, cx)))
      .child(h_flex().w(labelW - 4).flex_none().min_w(0).items_center().gap(6).pr(G.sm)
        .child(iconFor ? iconFor(item, color) : div().size(7).flex_none().rounded_full().bg(color))
        .child(div().min_w(0).truncate().text_size(T.small).when(active, (e) => e.font_medium())
          .text_color(active ? c.text : c.mutedForeground).hint(label).child(label)))
      .child(h_flex().flex_1().min_w(0).h(cellH).gap(gap)
        .children(buckets.map((_bucket, i) => {
          const value = valueOf[i].get(item.key) ?? 0;
          const level = activityLevel(value, max);
          return div().flex_1().min_w(0).h_full().rounded(2)
            .bg(level < 0 ? c.muted : tint(color, STEPS[level]))
            .hint(`${label} · ${bucketTitles[i]} · ${formatMetricWithUnit(value, metric, lang, { turnsLabel })}`);
        })))
      .child(h_flex().w(totalW).flex_none().justify_end().items_baseline().gap(5)
        .hint(formatMetricTooltip(item.total, metric, lang, { turnsLabel }))
        .child(div().text_size(T.small).font_medium().text_color(c.text).child(formatMetricValue(item.total, metric, lang)))
        .child(div().w(30).text_size(T.label).text_color(c.dim).child(sharePct(share))));
  };

  // When fewer items than minRows have use, the missing rows' height goes
  // under the axis, so the block keeps its size and the axis its rows.
  const missing = Math.max(0, minRows - rows.length);
  return v_flex().w_full().gap(2)
    .child(v_flex().w_full().gap(2).children(rows.map(rowEl)))
    .child(xAxis(buckets, series.granularity, lang, c, { left: labelW + 4, right: totalW + 4, gap }))
    .when(missing > 0, (el) => el.child(div().w_full().flex_none().h(missing * (rowH + 2))));
}

/** Small filter pills: "All" then one per option. */
export function filterPills({ id, options, active, onPick, c, lang }) {
  const s = tr(lang);
  const pill = (key, label) => {
    const on = active === key;
    return div().id(`${id}-${key}`).px(7).py(2).rounded(R.control).cursor_pointer()
      .text_size(T.label).whitespace_nowrap().border_1()
      .border_color(on ? c.border : c.card)
      .when(on, (el) => el.bg(c.selected).text_color(c.text).font_medium())
      .when(!on, (el) => el.text_color(c.dim).hover((st) => st.bg(c.subtle).text_color(c.text)))
      .on_click((_e, cx) => onPick(key, cx))
      .child(label);
  };
  return h_flex().items_center().gap(3)
    .child(pill("all", s("periodAll")))
    .children(options.map((o) => pill(o.key, o.label)));
}

/** The five-step legend under a heat matrix. */
export function heatScale(lang, c) {
  const s = tr(lang);
  return h_flex().items_center().gap(3)
    .child(div().text_size(T.label).text_color(c.dim).pr(2).child(s("trendLess")))
    .child(div().size(9).rounded(2).bg(c.muted))
    .children(STEPS.map((a) => div().size(9).rounded(2).bg(tint(c.mutedForeground, a))))
    .child(div().text_size(T.label).text_color(c.dim).pl(2).child(s("trendMore")));
}

export function activityMatrixCard({
  id, title, subtitle = null, series, colorMap, labelFor, metric, lang, c,
  selectedKey = null, onSelect = null, turnsLabel = false, emptyText = null,
}) {
  const s = tr(lang);
  const body = activityRows({ id, series, colorMap, labelFor, metric, lang, c, selectedKey, onSelect, turnsLabel });
  if (!body) {
    return card(c, G.md, G.sm).child(header(title, subtitle, c))
      .child(emptyBlock(120, emptyText ?? s("noModelUsageWindow"), c));
  }
  const total = series.windowTotal || 0;
  const other = (series?.items ?? []).find((item) => item.key === "Other" && item.total > 0);
  return card(c, G.md, G.sm)
    .child(header(title, subtitle, c))
    .child(body)
    .child(h_flex().w_full().pt(2).items_center().justify_between().gap(G.md)
      .child(div().text_size(T.label).text_color(c.dim)
        .child(other ? `${s("otherModel")} · ${formatMetricWithUnit(other.total, metric, lang, { turnsLabel })} · ${sharePct(total > 0 ? other.total / total : 0)}` : ""))
      .child(heatScale(lang, c)));
}
