// Shared visualization primitives for Usage Monitor's Overview, Projects,
// and Agents views. Pure GPUI rendering over bounded presenter payloads.
import { div, image, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import {
  clockAt,
  dayKeyAt,
  dayLabel,
  formatCompact,
  formatCost,
  formatCostCompact,
  formatDuration,
  formatHitRate,
  formatInt,
} from "./analytics.js";
import { G, R, T, card, cardHeader, metaLabel, mutedText } from "./ui.js";
import {
  OTHER_CHART_COLOR,
  TOKEN_PART_COLORS,
  agentIconSpec,
  chartBucketTitle,
  chartXLabel,
} from "../shared/chart.js";
import { formatTooltipNumber, tr } from "../shared/i18n.js";
import "./hint.js"; // adds .hint(text) to elements



export function stamp(ms, lang = "en") {
  if (!ms) return "—";
  return `${dayLabel(dayKeyAt(ms), { lang })} ${clockAt(ms)}`;
}

export function since(ms, lang = "en") {
  if (!ms) return "—";
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  const zh = lang === "zh";
  if (minutes < 1) return zh ? "刚刚" : "just now";
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days <= 7) return zh ? `${days} 天前` : `${days}d ago`;
  return dayLabel(dayKeyAt(ms), { lang });
}

export function sharePct(share) {
  const n = Number(share);
  if (!Number.isFinite(n) || n <= 0) return "0%";
  const pct = n * 100;
  if (pct < 0.1) return "<0.1%";
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

export function projectDisplayLabel(project, lang = "en") {
  if (!project) return "—";
  const s = tr(lang);
  if (project.kind === "home" || project.key === "~") return s("projHomeLabel");
  if (project.kind === "scratch" || project.key === "codex-chats") return s("projCodexChatsLabel");
  if (project.kind === "temp" || project.key === "temp") return s("projTempLabel");
  return project.name || project.key || s("unknownProject");
}

/** Authentic shipped agent icon (full-color image for multi-color SVGs, tinted svg for monochrome glyphs). */
export function agentIcon(id, size, c, { tinted = false } = {}) {
  const spec = agentIconSpec(id);
  return spec.mono
    ? svg(spec.path).size(size).flex_none().text_color(tinted ? spec.color : c.mutedForeground)
    : image(spec.path).size(size).flex_none();
}

export function formatMetricValue(value, metric, lang = "en") {
  if (metric === "cost") return formatCost(value);
  if (metric === "active") return formatDuration(value, lang);
  if (metric === "requests") return formatCompact(value, lang);
  return formatCompact(value, lang);
}

export function formatMetricAxis(value, metric, lang = "en") {
  if (!value || value <= 0) return metric === "cost" ? "$0" : "0";
  if (metric === "cost") return formatCostCompact(value, lang);
  if (metric === "active") return formatDuration(value, lang);
  return formatCompact(value, lang);
}

export function formatMetricWithUnit(value, metric, lang = "en", { turnsLabel = false } = {}) {
  const s = tr(lang);
  if (metric === "cost") return formatCost(value);
  if (metric === "active") return formatDuration(value, lang);
  if (metric === "requests") {
    return `${formatCompact(value, lang)} ${turnsLabel ? s("unitTurns") : s("unitRequests")}`;
  }
  return `${formatCompact(value, lang)} ${s("unitTokens")}`;
}

export function formatMetricTooltip(value, metric, lang = "en", { turnsLabel = false } = {}) {
  const s = tr(lang);
  if (metric === "cost") return formatCost(value);
  if (metric === "active") return formatDuration(value, lang);
  if (metric === "requests") {
    return `${formatTooltipNumber(value, lang)} ${turnsLabel ? s("unitTurns") : s("unitRequests")}`;
  }
  return `${formatTooltipNumber(value, lang)} ${s("unitTokens")}`;
}

export function smallTag(text, c, { color = null } = {}) {
  return div().flex_none().px(5).py(1).rounded(4).bg(c.secondary).border_1().border_color(c.border)
    .text_size(9.5).text_color(color ?? c.mutedForeground).whitespace_nowrap().child(text);
}

export function numCell(width, text, c, { strong = false, tooltip = null, color = null } = {}) {
  return div().w(width).flex_none().text_right().text_size(T.body).truncate()
    .when(strong, (el) => el.font_medium())
    .text_color(color ?? (strong ? c.text : c.mutedForeground))
    .when(Boolean(tooltip), (el) => el.hint(tooltip))
    .child(text);
}

export function headCell(width, text, c, tooltip = null) {
  return div().w(width).flex_none().text_right()
    .when(Boolean(tooltip), (el) => el.hint(tooltip))
    .child(metaLabel(text, c));
}

/** Slices an array into a bounded page while clamping out-of-range page numbers. */
export function paginate(items, page = 0, pageSize = 8) {
  const list = Array.isArray(items) ? items : [];
  const size = Math.max(1, Math.floor(Number(pageSize) || 1));
  const totalPages = Math.max(1, Math.ceil(list.length / size));
  const safePage = Math.max(0, Math.min(totalPages - 1, Math.floor(Number(page) || 0)));
  const start = safePage * size;
  return {
    items: list.slice(start, start + size),
    page: safePage,
    totalPages,
    totalItems: list.length,
    start,
    end: Math.min(list.length, start + size),
  };
}

/**
 * Uniform-height pagination footer bar (`1–10 / 共 35` + `‹  1 / 4  ›`).
 * Always keeps the same height whether there is 1 page or many so cards never shift.
 */
export function pagerBar({
  id,
  paged,
  onPage,
  c,
  lang = "en",
  compact = false,
  note = null,
  totalLabel = null,
  // false where a divider or row border already sits above the pager.
  divided = true,
}) {
  const s = tr(lang);
  const { page, totalPages, totalItems, start, end } = paged;
  const h = compact ? 24 : 28;
  const btnSize = compact ? 20 : 22;
  const hasPrev = page > 0;
  const hasNext = page < totalPages - 1;
  const rangeText = totalItems > 0
    ? s("pageRange")
      .replace("{from}", formatInt(start + 1))
      .replace("{to}", formatInt(end))
      .replace("{total}", formatInt(totalLabel ?? totalItems))
    : "—";
  const leftText = note ? `${rangeText} · ${note}` : rangeText;

  const navBtn = (suffix, glyph, label, enabled, targetPage) => Button.new(`${id}-${suffix}`)
    .size(btnSize).items_center().justify_center().rounded(R.control)
    .border_1().border_color(enabled ? c.border : c.card)
    .bg(enabled ? c.secondary : c.card)
    .disabled(!enabled)
    .opacity(enabled ? 1 : 0.35)
    .accessibility_label(label)
    .hint(label)
    .when(enabled, (el) => el.cursor_pointer().hover((st) => st.bg(c.subtle))
      .on_click((_e, cx) => onPage(targetPage, cx)))
    .child(div().text_size(11).font_medium().text_color(enabled ? c.text : c.dim).child(glyph));

  return h_flex().id(id).w_full().h(h).flex_none().items_center().justify_between().gap(G.sm)
    .pt(compact ? 2 : 4)
    .when(divided, (el) => el.border_t(1).border_color(c.border))
    .child(div().flex_1().min_w(0).truncate().text_size(T.label).text_color(c.dim)
      .hint(leftText).child(leftText))
    .when(totalPages > 1, (el) => el.child(h_flex().flex_none().items_center().gap(4)
      .child(navBtn("prev", "‹", s("prevPage"), hasPrev, page - 1))
      .child(div().min_w(34).flex().justify_center().text_size(T.label).text_color(c.mutedForeground)
        .child(`${page + 1} / ${totalPages}`))
      .child(navBtn("next", "›", s("nextPage"), hasNext, page + 1))));
}

/** Hairline-divided KPI strip matching the Overview metricStrip grammar. */
export function kpiBand(items, c, { compact = false } = {}) {
  const valueSize = compact ? 15.5 : 17.5;
  const padL = compact ? G.sm : G.md;
  const padR = compact ? G.xs : G.sm;
  return h_flex().w_full().items_start()
    .children(items.map((item, index) => v_flex().flex_1().min_w(0).gap(2)
      .when(index > 0, (el) => el.border_l(1).border_color(c.border).pl(padL))
      .when(index < items.length - 1, (el) => el.pr(padR))
      .child(metaLabel(item.label, c).truncate())
      .child(div().text_size(valueSize).font_semibold().text_color(item.color ?? c.text).truncate()
        .when(Boolean(item.tooltip), (el) => el.hint(item.tooltip))
        .child(item.value))
      .when(Boolean(item.note), (el) => el.child(mutedText(item.note, c).truncate()))));
}

/**
 * Proportional horizontal share ribbon with optional interactive legend pills.
 */
export function shareRibbon({
  id,
  items,
  total,
  colorMap,
  labelFor,
  metric,
  lang,
  c,
  selectedKey = null,
  onSelect = null,
  turnsLabel = false,
}) {
  const nonZero = (items ?? []).filter((item) => item.total > 0);
  if (!nonZero.length || total <= 0) return null;
  const hasSelection = Boolean(onSelect) || selectedKey !== null;

  const ribbon = h_flex().w_full().h(8).gap(2).rounded_full().overflow_hidden().bg(c.muted)
    .children(nonZero.map((item) => {
      const color = colorMap.get(item.key) ?? OTHER_CHART_COLOR;
      const label = labelFor(item);
      const share = total > 0 ? item.total / total : 0;
      const tip = `${label} · ${formatMetricTooltip(item.total, metric, lang, { turnsLabel })} (${sharePct(share)})`;
      const interactive = Boolean(onSelect && item.key !== "Other");
      return div().h_full().flex_grow(Math.max(0.001, item.total)).bg(color).hint(tip)
        .when(interactive, (el) => el.cursor_pointer().hover((st) => st.opacity(0.85))
          .on_click((_e, cx) => onSelect(item.key, cx)));
    }));

  const legend = h_flex().w_full().flex_wrap()
    .gap_x(hasSelection ? G.md : G.lg).gap_y(G.xs).items_center()
    .children(nonZero.map((item, idx) => {
      const color = colorMap.get(item.key) ?? OTHER_CHART_COLOR;
      const label = labelFor(item);
      const share = total > 0 ? item.total / total : 0;
      const active = selectedKey !== null && item.key === selectedKey;
      const interactive = Boolean(onSelect && item.key !== "Other");
      return h_flex().id(`${id}-leg-${idx}`).items_center().gap(5)
        .when(hasSelection, (el) => el.px(6).py(2).rounded(R.control).border_1().border_color(active ? c.border : c.card))
        .when(active, (el) => el.bg(c.selected))
        .when(!active && interactive, (el) => el.cursor_pointer().hover((st) => st.bg(c.subtle)))
        .when(interactive, (el) => el.on_click((_e, cx) => onSelect(item.key, cx)))
        .hint(`${label} · ${formatMetricTooltip(item.total, metric, lang, { turnsLabel })} (${sharePct(share)})`)
        .child(div().size(7).flex_none().rounded_full().bg(color))
        .child(div().max_w(140).truncate().text_size(T.small).when(active, (e) => e.font_medium())
          .text_color(active ? c.text : c.mutedForeground).child(label))
        .child(div().text_size(T.label).text_color(c.dim).child(sharePct(share)));
    }));

  return v_flex().w_full().gap(G.sm).child(ribbon).child(legend);
}

/**
 * Shared stacked vertical bar chart card for Project Trend, Agent Trend,
 * Project Agent-Mix Mini-Trend, and Agent Model-Mix Mini-Trend.
 */
export function stackedTrendCard({
  id,
  title,
  subtitle = null,
  series,
  colorMap,
  labelFor,
  metric,
  lang,
  c,
  height = 148,
  selectedKey = null,
  onSelect = null,
  showShareRibbon = false,
  turnsLabel = false,
  emptyText = null,
}) {
  const s = tr(lang);
  const buckets = series?.weeks ?? [];
  const maxTotal = series?.maxTotal || 0;
  const barGap = buckets.length > 24 ? 2 : 3;
  const axisWidth = metric === "cost" ? 44 : metric === "active" ? 46 : lang === "zh" ? 42 : 32;

  const bar = (bucket) => v_flex().flex_1().min_w(0).h(height).justify_end()
    .hint(`${chartBucketTitle(bucket, series.granularity, lang)} · ${formatMetricWithUnit(bucket.total, metric, lang, { turnsLabel })}`)
    .when(bucket.total > 0 && maxTotal > 0, (el) => el.child(
      v_flex().w_full().flex_none()
        .h(Math.max(2, Math.round((bucket.total / maxTotal) * height)))
        .rounded_t(2).overflow_hidden()
        .children(bucket.segments.map((seg) => {
          const segLabel = labelFor({ key: seg.key, name: seg.name });
          const pct = bucket.total > 0 ? ` (${sharePct(seg.value / bucket.total)})` : "";
          return div().w_full().flex_grow(Math.max(0.001, seg.value))
            .bg(colorMap.get(seg.key) ?? OTHER_CHART_COLOR)
            .hint(`${segLabel} · ${formatMetricWithUnit(seg.value, metric, lang, { turnsLabel })}${pct}`);
        })),
    ));

  const axisLabel = (text) => div().text_size(9).text_color(c.dim).whitespace_nowrap().child(text);

  const ribbonBlock = showShareRibbon && maxTotal > 0
    ? shareRibbon({
      id: `${id}-share`,
      items: series.items,
      total: series.windowTotal,
      colorMap,
      labelFor,
      metric,
      lang,
      c,
      selectedKey,
      onSelect,
      turnsLabel,
    })
    : null;

  const compactLegend = !showShareRibbon && (series?.items?.length ?? 0) > 0
    ? h_flex().w_full().flex_wrap().gap_x(G.md).gap_y(G.xs).items_center()
      .children(series.items.map((item) => {
        const display = labelFor(item);
        return h_flex().items_center().gap(G.xs)
          .child(div().size(7).flex_none().rounded_full().bg(colorMap.get(item.key) ?? OTHER_CHART_COLOR))
          .child(div().max_w(150).truncate().text_size(T.label).text_color(c.mutedForeground).hint(display).child(display));
      }))
    : null;

  return card(c, G.md, G.sm)
    .child(h_flex().w_full().flex_wrap().items_baseline().justify_between().gap(G.sm)
      .child(div().text_size(T.card).font_semibold().text_color(c.text).child(title))
      .when(Boolean(subtitle), (el) => el.child(div().text_size(T.small).text_color(c.dim).child(subtitle))))
    .when(maxTotal === 0, (el) => el.child(v_flex().w_full().h(height + 24).items_center().justify_center()
      .child(div().text_size(T.body).text_color(c.mutedForeground).child(emptyText ?? s("noModelUsageWindow")))))
    .when(maxTotal > 0, (el) => el.child(v_flex().w_full().gap(G.xs)
      .child(h_flex().w_full().gap(G.sm).items_end()
        .child(v_flex().w(axisWidth).flex_none().h(height).justify_between()
          .child(axisLabel(formatMetricAxis(maxTotal, metric, lang)))
          .child(axisLabel(formatMetricAxis(maxTotal / 2, metric, lang)))
          .child(axisLabel(metric === "cost" ? "$0" : "0")))
        .child(h_flex().flex_1().min_w(0).gap(barGap).items_end().children(buckets.map(bar))))
      .child(h_flex().w_full().gap(G.sm)
        .child(div().w(axisWidth).flex_none())
        .child(h_flex().flex_1().min_w(0).gap(barGap).overflow_hidden()
          .children(buckets.map((_b, index) => div()
            .flex_1().min_w(0).text_size(9).text_color(c.dim).whitespace_nowrap()
            .child(chartXLabel(buckets, index, series.granularity, lang))))))
      .when(Boolean(ribbonBlock), (inner) => inner
        .child(div().w_full().h(1).bg(c.border).my(4))
        .child(ribbonBlock))
      .when(Boolean(compactLegend), (inner) => inner.child(div().pt(2).child(compactLegend)))));
}

/** 4-segment visual bar of Input / Output / Cache Write / Cache Read tokens. */
export function tokenCompositionCard(comp, c, lang = "en") {
  const s = tr(lang);
  if (!comp || comp.total <= 0) return null;
  const parts = [
    { key: "input", label: s("input"), value: comp.input, color: TOKEN_PART_COLORS.input },
    { key: "output", label: s("output"), value: comp.output, color: TOKEN_PART_COLORS.output },
    { key: "cacheWrite", label: s("cacheWriteLabel"), value: comp.cacheWrite, color: TOKEN_PART_COLORS.cacheWrite },
    { key: "cacheRead", label: s("cacheReadLabel"), value: comp.cacheRead, color: TOKEN_PART_COLORS.cacheRead },
  ];
  const activeParts = parts.filter((part) => part.value > 0);
  const hitRate = formatHitRate(comp.input, comp.cacheRead);

  return card(c, G.md, G.sm)
    .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
      .child(div().text_size(T.card).font_semibold().text_color(c.text).child(s("agentTokenCompTitle")))
      .child(h_flex().items_center().gap(G.xs)
        .when(comp.reasoning > 0, (el) => el.child(smallTag(
          `${lang === "zh" ? "推理" : "Reasoning"} ${formatCompact(comp.reasoning, lang)}`,
          c,
        )))
        .child(smallTag(`${s("cacheHit")} ${hitRate}`, c, { color: c.text }))))
    .child(h_flex().w_full().h(9).gap(2).rounded_full().overflow_hidden().bg(c.muted)
      .children(activeParts.map((part) => div().h_full().flex_grow(Math.max(0.001, part.value)).bg(part.color)
        .hint(`${part.label} · ${formatTooltipNumber(part.value, lang)} (${sharePct(part.value / comp.total)})`))))
    .child(h_flex().w_full().flex_wrap().gap_x(G.lg).gap_y(G.xs).items_center()
      .children(parts.map((part) => {
        const share = comp.total > 0 ? part.value / comp.total : 0;
        return h_flex().items_center().gap(5)
          .hint(`${part.label}: ${formatTooltipNumber(part.value, lang)} ${s("unitTokens")} (${sharePct(share)})`)
          .child(div().size(7).flex_none().rounded_full().bg(part.color))
          .child(div().text_size(T.small).text_color(c.mutedForeground).child(part.label))
          .child(div().text_size(T.small).font_medium().text_color(c.text).child(formatCompact(part.value, lang)))
          .child(div().text_size(T.label).text_color(c.dim).child(sharePct(share)));
      })));
}

/** Compact borderless token composition block for embedding inside a Detail card. */
export function inlineTokenComposition(comp, c, lang = "en") {
  const s = tr(lang);
  if (!comp || comp.total <= 0) {
    return v_flex().w_full().h(64).flex_none().items_center().justify_center()
      .child(mutedText(s("noUsageData"), c, T.small));
  }
  const parts = [
    { key: "input", label: s("input"), value: comp.input, color: TOKEN_PART_COLORS.input },
    { key: "output", label: s("output"), value: comp.output, color: TOKEN_PART_COLORS.output },
    { key: "cacheWrite", label: s("cacheWriteLabel"), value: comp.cacheWrite, color: TOKEN_PART_COLORS.cacheWrite },
    { key: "cacheRead", label: s("cacheReadLabel"), value: comp.cacheRead, color: TOKEN_PART_COLORS.cacheRead },
  ];
  const activeParts = parts.filter((part) => part.value > 0);
  const hitRate = formatHitRate(comp.input, comp.cacheRead);

  return v_flex().w_full().gap(6)
    .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
      .child(metaLabel(s("agentTokenCompTitle"), c))
      .child(h_flex().items_center().gap(G.xs)
        .when(comp.reasoning > 0, (el) => el.child(smallTag(
          `${lang === "zh" ? "推理" : "Reasoning"} ${formatCompact(comp.reasoning, lang)}`,
          c,
        )))
        .child(smallTag(`${s("cacheHit")} ${hitRate}`, c, { color: c.text }))))
    .child(h_flex().w_full().h(8).gap(2).rounded_full().overflow_hidden().bg(c.muted)
      .children(activeParts.map((part) => div().h_full().flex_grow(Math.max(0.001, part.value)).bg(part.color)
        .hint(`${part.label} · ${formatTooltipNumber(part.value, lang)} (${sharePct(part.value / comp.total)})`))))
    .child(h_flex().w_full().flex_wrap().gap_x(G.md).gap_y(2).items_center()
      .children(parts.map((part) => {
        const share = comp.total > 0 ? part.value / comp.total : 0;
        return h_flex().items_center().gap(4)
          .hint(`${part.label}: ${formatTooltipNumber(part.value, lang)} ${s("unitTokens")} (${sharePct(share)})`)
          .child(div().size(6).flex_none().rounded_full().bg(part.color))
          .child(div().text_size(T.label).text_color(c.mutedForeground).child(part.label))
          .child(div().text_size(T.label).font_medium().text_color(c.text).child(formatCompact(part.value, lang)))
          .child(div().text_size(T.label).text_color(c.dim).child(sharePct(share)));
      })));
}

/** Compact borderless stacked mini-trend block for embedding inside a Detail card. */
export function inlineMiniTrend({
  title,
  subtitle = null,
  series,
  colorMap,
  labelFor,
  metric,
  lang,
  c,
  height = 68,
  turnsLabel = false,
  emptyText = null,
}) {
  const s = tr(lang);
  const buckets = series?.weeks ?? [];
  const maxTotal = series?.maxTotal || 0;
  const barGap = buckets.length > 24 ? 2 : 3;
  const axisWidth = metric === "cost" ? 42 : metric === "active" ? 44 : lang === "zh" ? 38 : 30;
  const axisLabel = (text) => div().text_size(8.5).text_color(c.dim).whitespace_nowrap().child(text);

  const bar = (bucket) => v_flex().flex_1().min_w(0).h(height).justify_end()
    .hint(`${chartBucketTitle(bucket, series.granularity, lang)} · ${formatMetricWithUnit(bucket.total, metric, lang, { turnsLabel })}`)
    .when(bucket.total > 0 && maxTotal > 0, (el) => el.child(
      v_flex().w_full().flex_none()
        .h(Math.max(2, Math.round((bucket.total / maxTotal) * height)))
        .rounded_t(2).overflow_hidden()
        .children(bucket.segments.map((seg) => {
          const segLabel = labelFor({ key: seg.key, name: seg.name });
          const pct = bucket.total > 0 ? ` (${sharePct(seg.value / bucket.total)})` : "";
          return div().w_full().flex_grow(Math.max(0.001, seg.value))
            .bg(colorMap.get(seg.key) ?? OTHER_CHART_COLOR)
            .hint(`${segLabel} · ${formatMetricWithUnit(seg.value, metric, lang, { turnsLabel })}${pct}`);
        })),
    ));

  return v_flex().w_full().gap(4)
    .child(h_flex().w_full().items_baseline().justify_between().gap(G.sm)
      .child(metaLabel(title, c))
      .when(Boolean(subtitle), (el) => el.child(div().text_size(T.label).text_color(c.dim).child(subtitle))))
    .when(maxTotal === 0, (el) => el.child(v_flex().w_full().h(height + 16).items_center().justify_center()
      .child(mutedText(emptyText ?? s("noModelUsageWindow"), c, T.small))))
    .when(maxTotal > 0, (el) => el.child(v_flex().w_full().gap(2)
      .child(h_flex().w_full().gap(G.sm).items_end()
        .child(v_flex().w(axisWidth).flex_none().h(height).justify_between()
          .child(axisLabel(formatMetricAxis(maxTotal, metric, lang)))
          .child(axisLabel(metric === "cost" ? "$0" : "0")))
        .child(h_flex().flex_1().min_w(0).gap(barGap).items_end().children(buckets.map(bar))))
      .child(h_flex().w_full().gap(G.sm)
        .child(div().w(axisWidth).flex_none())
        .child(h_flex().flex_1().min_w(0).gap(barGap).overflow_hidden()
          .children(buckets.map((_b, index) => div()
            .flex_1().min_w(0).text_size(8.5).text_color(c.dim).whitespace_nowrap()
            .child(chartXLabel(buckets, index, series.granularity, lang))))))));
}

/**
 * Reusable proportional horizontal breakdown card with fixed uniform height
 * and built-in pagination (for Agents, Models, or Projects inside a Detail pane).
 */
export function breakdownBarCard({
  idPrefix,
  title,
  subtitle = null,
  entries,
  metric,
  colorFor,
  iconFor = null,
  labelFor,
  tooltipFor = null,
  lang,
  c,
  turnsLabel = false,
  onClickEntry = null,
  clickTip = null,
  emptyText = null,
  page = 0,
  pageSize = 5,
  rowHeight: optionsRowH = 28,
  onPage = null,
  bare = false,
  // Columns after the share: [{ w, head, text(entry), tip?(entry) }].
  extraCols = [],
  labelW = 108,
  // One page only: rows grow (up to 40px) to fill the list's height.
  fill = false,
}) {
  const s = tr(lang);
  const maxVal = entries?.[0]?.value ?? 0;
  const paged = paginate(entries ?? [], page, pageSize);
  const baseRowH = Number(optionsRowH) || 28;
  const rowGap = 2;
  const listH = pageSize * baseRowH + Math.max(0, pageSize - 1) * rowGap;
  const count = (entries ?? []).length;
  const rowH = fill && count > 0 && count <= pageSize
    ? Math.max(baseRowH, Math.min(40, Math.floor((listH + rowGap) / count) - rowGap))
    : baseRowH;

  const row = (entry, idx) => {
    const name = labelFor(entry);
    const icon = iconFor ? iconFor(entry) : null;
    const barColor = colorFor ? colorFor(entry) : c.accent;
    const val = entry.value ?? 0;
    const rest = Math.max(0, maxVal - val);
    const tipParts = [
      tooltipFor ? tooltipFor(entry) : `${name} · ${formatMetricTooltip(val, metric, lang, { turnsLabel })} (${sharePct(entry.share)})`,
      onClickEntry && clickTip ? clickTip : null,
    ].filter(Boolean);
    const clickable = Boolean(onClickEntry);

    return h_flex().id(`${idPrefix}-${paged.start + idx}`).w_full().h(rowH).flex_none()
      .items_center().gap(6).px(4).rounded(R.control)
      .hint(tipParts.join("\n"))
      .when(clickable, (el) => el.cursor_pointer().hover((st) => st.bg(c.subtle))
        .on_click((_e, cx) => onClickEntry(entry, cx)))
      .child(h_flex().w(labelW).flex_none().min_w(0).items_center().gap(5)
        .when(Boolean(icon), (el) => el.child(icon))
        .child(div().min_w(0).truncate().text_size(T.body).text_color(c.text).child(name)))
      .child(h_flex().flex_1().min_w(20).h(rowH >= 36 ? 8 : 6).rounded_full().bg(c.muted).overflow_hidden()
        .when(val > 0, (el) => el.child(div().h_full().flex_grow(val).rounded_full().bg(barColor)))
        .when(rest > 0, (el) => el.child(div().h_full().flex_grow(rest))))
      .child(numCell(52, formatMetricValue(val, metric, lang), c, { strong: true }))
      .child(numCell(32, sharePct(entry.share), c, { color: c.dim }))
      .children(extraCols.map((col) => numCell(col.w, col.text(entry), c, { color: c.mutedForeground, tooltip: col.tip ? col.tip(entry) : null })))
      .when(clickable, (el) => el.child(div().w(8).flex_none().text_size(11).text_color(c.dim).child("›")));
  };

  // bare: no card of its own, for a list that already sits inside one.
  const shell = bare ? v_flex().min_w(0).gap(G.xs) : card(c, 10, G.xs);
  return shell.flex_basis(240).flex_grow(1).justify_between()
    .child(v_flex().w_full().gap(G.xs)
      .child(h_flex().w_full().items_center().justify_between().gap(6).px(4).pb(2)
        .child(cardHeader(title, subtitle, c))
        .child(h_flex().items_center().gap(6)
          .child(headCell(52, metric === "cost" ? s("metricCost") : metric === "active" ? s("projColTime") : metric === "requests" ? (turnsLabel ? s("projColTurns") : s("metricRequests")) : s("metricTokens"), c))
          .child(headCell(32, s("shareLabel"), c))
          .children(extraCols.map((col) => headCell(col.w, col.head, c)))
          .when(Boolean(onClickEntry), (el) => el.child(div().w(8).flex_none()))))
      .child(v_flex().w_full().h(listH).flex_none().gap(rowGap)
        .when(!paged.items.length, (el) => el.items_center().justify_center()
          .child(mutedText(emptyText ?? s("noUsageData"), c, T.body)))
        .when(paged.items.length > 0, (el) => el.children(paged.items.map(row)))))
    .child(pagerBar({
      id: `${idPrefix}-pager`,
      paged,
      onPage: onPage ?? (() => {}),
      c,
      lang,
      compact: true,
      divided: !bare,
    }));
}
