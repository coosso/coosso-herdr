// The two trend forms that replace the shared stacked bars where the data
// asks a different question:
// - Agents are few, and the question is how each one's use runs over time:
//   one row per agent with its own sparkline, total, share and recent change.
// - Projects are many, and the question is which were active when: a
//   heat matrix, one row per project, one cell per bucket.
import { PathBuilder, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { G, R, T, card } from "./ui.js";
import { formatMetricTooltip, formatMetricValue, formatMetricWithUnit, sharePct } from "./viz.js";
import { OTHER_CHART_COLOR, chartBucketTitle, chartXLabel } from "../shared/chart.js";
import { tr } from "../shared/i18n.js";
import { STEPS, activityLevel, recentChange } from "./trend-forms-math.js";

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
  points.forEach(([x, y], i) => {
    if (i === 0) {
      if (first) builder.move_to(pct(x), pct(y));
      else builder.line_to(pct(x), pct(y));
      return;
    }
    const [px, py] = points[i - 1];
    const mx = (px + x) / 2;
    builder.cubic_bezier_to(pct(x), pct(y), pct(mx), pct(py), pct(mx), pct(y));
  });
  return builder;
}

// One agent per row: its own-scale sparkline (line over a faint fill), then
// its total, share of the window and recent change. Rows share the time axis,
// so when each agent ran lines up down the card; each row's height is scaled
// to its own peak, so a small agent's rhythm reads as clearly as a big one's.
export function agentTrendRowsCard({
  id, title, subtitle = null, series, colorMap, labelFor, metric, lang, c, emptyText = null,
}) {
  const s = tr(lang);
  const buckets = series?.weeks ?? [];
  const rows = (series?.items ?? []).filter((item) => item.total > 0 && item.key !== "Other");
  const other = (series?.items ?? []).find((item) => item.key === "Other" && item.total > 0);
  const n = buckets.length;
  const labelW = 150;
  const cols = { total: 64, share: 44, change: 58 };
  const endW = cols.total + cols.share + cols.change;
  const rowH = 30;

  if (!rows.length || !n) {
    return card(c, G.md, G.sm).child(header(title, subtitle, c))
      .child(emptyBlock(120, emptyText ?? s("noModelUsageWindow"), c));
  }

  const total = series.windowTotal || 0;
  const valueOf = buckets.map((b) => new Map(b.segments.map((seg) => [seg.key, seg.value])));
  const xs = buckets.map((_b, i) => ((i + 0.5) / n) * 100);
  const colLabel = (text, w) => div().w(w).flex_none().text_size(T.label).text_color(c.dim).text_right().child(text);

  const spark = (item, color) => {
    const values = valueOf.map((m) => m.get(item.key) ?? 0);
    const peak = Math.max(...values);
    // 12% headroom above the peak, the baseline on the floor.
    const pts = values.map((v, i) => [xs[i], 100 - (peak > 0 ? (v / peak) * 88 : 0)]);
    const line = [[0, pts[0][1]], ...pts, [100, pts[pts.length - 1][1]]];
    const area = through(PathBuilder.fill(), line, true).line_to("100%", "100%").line_to("0%", "100%").close().build();
    const stroke = through(PathBuilder.stroke(1.5), line, true).build();
    return div().flex_1().min_w(0).h(rowH - 8).relative()
      .child(div().absolute().left(0).bottom(0).w_full().h(1).bg(c.border))
      .child(window.paint_path(area, tint(color, "2e")).absolute().top(0).left(0).size_full())
      .child(window.paint_path(stroke, color).absolute().top(0).left(0).size_full())
      .child(h_flex().absolute().top(0).left(0).size_full()
        .children(buckets.map((bucket, i) => div().flex_1().h_full()
          .hover((st) => st.bg("#ffffff10"))
          .tooltip(`${labelFor(item)} · ${chartBucketTitle(bucket, series.granularity, lang)} · ${formatMetricWithUnit(values[i], metric, lang)}`))));
  };

  const rowEl = (item, r) => {
    const color = colorMap.get(item.key) ?? OTHER_CHART_COLOR;
    const label = labelFor(item);
    const delta = recentChange(valueOf.map((m) => m.get(item.key) ?? 0));
    const change = changeLabel(delta, s);
    return h_flex().id(`${id}-row-${r}`).w_full().h(rowH).items_center().px(4)
      .when(r > 0, (el) => el.border_t(1).border_color(c.border))
      .child(h_flex().w(labelW - 4).flex_none().min_w(0).items_center().gap(6).pr(G.sm)
        .child(div().size(7).flex_none().rounded_full().bg(color))
        .child(div().min_w(0).truncate().text_size(T.small).text_color(c.text).tooltip(label).child(label)))
      .child(spark(item, color))
      .child(div().w(cols.total).flex_none().text_right().text_size(T.small).font_medium().text_color(c.text)
        .tooltip(formatMetricTooltip(item.total, metric, lang)).child(formatMetricValue(item.total, metric, lang)))
      .child(div().w(cols.share).flex_none().text_right().text_size(T.label).text_color(c.mutedForeground)
        .child(sharePct(total > 0 ? item.total / total : 0)))
      .child(div().w(cols.change).flex_none().text_right().text_size(T.label).text_color(c.mutedForeground)
        .tooltip(s("trendChangeDesc")).child(change));
  };

  return card(c, G.md, G.sm)
    .child(header(title, subtitle, c))
    .child(h_flex().w_full().px(4)
      .child(div().w(labelW - 4).flex_none())
      .child(div().flex_1().min_w(0).text_size(T.label).text_color(c.dim).child(s("trendOwnScale")))
      .child(colLabel(s("trendTotal"), cols.total))
      .child(colLabel(s("trendShare"), cols.share))
      .child(colLabel(s("trendChange"), cols.change)))
    .child(v_flex().w_full().children(rows.map(rowEl)))
    .child(xAxis(buckets, series.granularity, lang, c, { left: labelW, right: endW + 4 }))
    .when(Boolean(other), (el) => el.child(div().pt(2).text_size(T.label).text_color(c.dim)
      .child(`${s("otherModel")} · ${formatMetricWithUnit(other.total, metric, lang)} · ${sharePct(total > 0 ? other.total / total : 0)}`)));
}

// "↑ 12%", "↓ 40%", and past doubling a multiple ("↑ 3.2×", "↑ 22×").
function changeLabel(delta, s) {
  if (delta === null) return "—";
  if (delta === Infinity) return s("trendNew");
  if (delta >= 1) {
    const times = delta + 1;
    return `↑ ${times >= 10 ? Math.round(times) : times.toFixed(1)}×`;
  }
  return `${delta >= 0 ? "↑" : "↓"} ${sharePct(Math.abs(delta))}`;
}

const tint = (hex, alpha) => `${String(hex).slice(0, 7)}${alpha}`;

export function activityMatrixCard({
  id, title, subtitle = null, series, colorMap, labelFor, metric, lang, c,
  selectedKey = null, onSelect = null, turnsLabel = false, emptyText = null,
}) {
  const s = tr(lang);
  const buckets = series?.weeks ?? [];
  const rows = (series?.items ?? []).filter((item) => item.total > 0 && item.key !== "Other");
  const other = (series?.items ?? []).find((item) => item.key === "Other" && item.total > 0);
  const labelW = 150;
  const totalW = 84;
  const gap = buckets.length > 45 ? 1 : 2;

  if (!rows.length || !buckets.length) {
    return card(c, G.md, G.sm).child(header(title, subtitle, c))
      .child(emptyBlock(120, emptyText ?? s("noModelUsageWindow"), c));
  }

  const valueOf = buckets.map((b) => new Map(b.segments.map((seg) => [seg.key, seg.value])));
  let max = 0;
  for (const map of valueOf) for (const row of rows) max = Math.max(max, map.get(row.key) ?? 0);
  const total = series.windowTotal || 0;

  const rowEl = (item, r) => {
    const color = colorMap.get(item.key) ?? OTHER_CHART_COLOR;
    const label = labelFor(item);
    const active = selectedKey !== null && item.key === selectedKey;
    const share = total > 0 ? item.total / total : 0;
    return h_flex().id(`${id}-row-${r}`).w_full().h(22).items_center().px(4).rounded(R.control)
      .border_1().border_color(active ? c.border : c.card)
      .when(Boolean(onSelect), (el) => el.cursor_pointer()
        .when(!active, (e) => e.hover((st) => st.border_color(c.border)))
        .on_click((_e, cx) => onSelect(item.key, cx)))
      .child(h_flex().w(labelW - 4).flex_none().min_w(0).items_center().gap(6).pr(G.sm)
        .child(div().size(7).flex_none().rounded_full().bg(color))
        .child(div().min_w(0).truncate().text_size(T.small).when(active, (e) => e.font_medium())
          .text_color(active ? c.text : c.mutedForeground).tooltip(label).child(label)))
      .child(h_flex().flex_1().min_w(0).h(14).gap(gap)
        .children(buckets.map((bucket, i) => {
          const value = valueOf[i].get(item.key) ?? 0;
          const level = activityLevel(value, max);
          return div().flex_1().min_w(0).h_full().rounded(2)
            .bg(level < 0 ? c.muted : tint(color, STEPS[level]))
            .tooltip(`${label} · ${chartBucketTitle(bucket, series.granularity, lang)} · ${formatMetricWithUnit(value, metric, lang, { turnsLabel })}`);
        })))
      .child(h_flex().w(totalW).flex_none().justify_end().items_baseline().gap(5)
        .tooltip(formatMetricTooltip(item.total, metric, lang, { turnsLabel }))
        .child(div().text_size(T.small).font_medium().text_color(c.text).child(formatMetricValue(item.total, metric, lang)))
        .child(div().w(30).text_size(T.label).text_color(c.dim).child(sharePct(share))));
  };

  const scale = h_flex().items_center().gap(3)
    .child(div().text_size(T.label).text_color(c.dim).pr(2).child(s("trendLess")))
    .child(div().size(9).rounded(2).bg(c.muted))
    .children(STEPS.map((a) => div().size(9).rounded(2).bg(tint(c.mutedForeground, a))))
    .child(div().text_size(T.label).text_color(c.dim).pl(2).child(s("trendMore")));

  return card(c, G.md, G.sm)
    .child(header(title, subtitle, c))
    .child(v_flex().w_full().gap(2).children(rows.map(rowEl)))
    .child(xAxis(buckets, series.granularity, lang, c, { left: labelW + 4, right: totalW + 4, gap }))
    .child(h_flex().w_full().pt(2).items_center().justify_between().gap(G.md)
      .child(div().text_size(T.label).text_color(c.dim)
        .child(other ? `${s("otherModel")} · ${formatMetricWithUnit(other.total, metric, lang, { turnsLabel })} · ${sharePct(total > 0 ? other.total / total : 0)}` : ""))
      .child(scale));
}
