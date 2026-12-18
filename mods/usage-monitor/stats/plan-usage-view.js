// Native GPU Vector Visual Analytics Studio for Account Plan Usage Analysis
// (Claude Code, Codex, Antigravity).
//
// 2-Band Cockpit built with GPUI `PathBuilder`, `Background.linear_gradient`, and
// `Background.pattern_slash`:
// - Band 1 (Full Width): Hero Direct-Labeled 7d Cycles Timeline (click any bar to inspect cycle).
// - Band 2 (Full Width): Unified Usage Breakdown Studio:
//     - Left Rail: 3 clickable Stat-Tab Cards (`Current usage` / `Avg usage` / `Peak full`) showing
//       core 7d tokens, effort-segmented bars, and costs at a glance; selecting any week above
//       updates the `Current usage` card and synchronized Sankey to that week.
//     - Right Panel: Synchronized GPU Cubic-Bezier Sankey Flow (`Model ──▶ Thinking Effort`),
//       plus a Historical 7d Cycle Picker.
import { Background, PathBuilder, div } from "gpui-kit";
import { Button, Popover, h_flex, v_flex } from "gpui-base";
import {
  dayKeyAt,
  formatCompact,
  formatCost,
  formatInt,
} from "./analytics.js";
import { G, H, R, T, card, mutedText } from "./ui.js";
import { sharePct } from "./viz.js";
import { effortColor, effortLabel, effortRank } from "../shared/effort.js";
import { agentColor, modelColorMap } from "../shared/chart.js";
import { MIN_7D_ANALYSIS_PCT, resolvePlanViewState } from "./plan-usage.js";
import { baselineRuns, timelineMax } from "./plan-chart-math.js";
import { planLabel } from "../limits/lib/format.js";
import { formatTooltipNumber, modelDisplayName, tr } from "../shared/i18n.js";
import "./hint.js"; // adds .hint(text) to elements

const HERO_CHART_H = 108;
const HERO_TOP_PAD = 28;
const HERO_DRAW_H = HERO_CHART_H - HERO_TOP_PAD;
const UNIFIED_CARD_H = 96;
const CARD_GAP = 6;
const BODY_FIXED_H = UNIFIED_CARD_H * 3 + CARD_GAP * 2; // 300px exact
const MINOR_SHARE_THRESHOLD = 0.005;

const AMBER = "#d99b26";
const EST_COLOR = "#f59e0b";
const EMERALD = "#22c55e";

const pctCoord = (v) => `${Math.max(0, Math.min(100, v)).toFixed(3)}%`;
const tint = (hex, alpha) => `${String(hex || "#888888").slice(0, 7)}${alpha}`;

function trueCacheHitRate(obj) {
  if (!obj) return 0;
  const totalIn = (obj.input ?? 0) + (obj.cacheRead ?? 0) + (obj.cacheWrite ?? 0);
  return totalIn > 0 ? (obj.cacheRead ?? 0) / totalIn : 0;
}

function pickTokens(obj, includeCache) {
  if (!obj) return 0;
  return includeCache ? (obj.tokens ?? 0) : (obj.nonCacheTokens ?? 0);
}

function shortDate(ms) {
  const key = dayKeyAt(ms);
  return key ? `${key.slice(5, 7)}/${key.slice(8, 10)}` : "";
}

function format7dRange(win) {
  if (!win) return "";
  return `${shortDate(win.startMs)}–${shortDate(win.endMs)}`;
}

function formatPctRate(rate) {
  if (!Number.isFinite(Number(rate))) return "0%";
  const p = Number(rate) * 100;
  return p >= 99.5 ? "100%" : (p >= 10 ? `${Math.round(p)}%` : `${p.toFixed(1)}%`);
}

function formatRatio(ratio) {
  if (!Number.isFinite(Number(ratio)) || Number(ratio) <= 0) return "—";
  const r = Number(ratio);
  return r >= 10 ? `${Math.round(r)}×` : `${r.toFixed(2)}×`;
}

function statusText(win, s) {
  if (!win) return s("planNoWindowsYet");
  if (win.manualExhausted) return s("planStatusManualExhausted");
  if (win.status === "exhausted") return win.isCurrent ? s("planStatusExhaustedActive") : s("planStatusExhausted");
  if (win.status === "active") return s("planStatusActive");
  if (win.status === "partial") return s("planStatusPartial");
  return s("planStatusUnmeasured");
}

function statusColor(win, c, accent) {
  if (!win) return c.dim;
  if (win.exhausted) return c.destructive;
  if (win.peakPercent !== null && win.peakPercent >= 80) return AMBER;
  if (win.isCurrent) return accent;
  return c.mutedForeground;
}

function rateTone(ratio, c) {
  if (!Number.isFinite(ratio) || ratio <= 0) return c.dim;
  const diff = Math.log2(ratio);
  if (diff >= 0.03) return EST_COLOR;
  if (diff <= -0.03) return EMERALD;
  return c.mutedForeground;
}

function tintedPill(label, color, { dot = false, truncate = false } = {}) {
  return h_flex().items_center().gap(5).px(7).py(2).rounded_full()
    .when(truncate, (el) => el.min_w(0))
    .bg(tint(color, "1c")).border_1().border_color(tint(color, "50"))
    .when(dot, (el) => el.child(div().size(5).flex_none().rounded_full().bg(color)))
    .child(div().text_size(T.label).font_semibold().text_color(color)
      .when(truncate, (el) => el.min_w(0).truncate())
      .when(!truncate, (el) => el.whitespace_nowrap())
      .child(label));
}

function microTag(label, color) {
  return div().px(4).py(0.5).rounded_full()
    .bg(tint(color, "1e")).border_1().border_color(tint(color, "55"))
    .text_size(8).font_semibold().text_color(color).whitespace_nowrap()
    .child(label);
}

// ---------------------------------------------------------------------------
// GPU Vector Geometry Helpers (PathBuilder + Background)

function buildPctRectPath(x0Pct, y0Pct, x1Pct, y1Pct) {
  if (x1Pct <= x0Pct || y1Pct <= y0Pct) return null;
  return PathBuilder.fill()
    .move_to(pctCoord(x0Pct), pctCoord(y0Pct))
    .line_to(pctCoord(x1Pct), pctCoord(y0Pct))
    .line_to(pctCoord(x1Pct), pctCoord(y1Pct))
    .line_to(pctCoord(x0Pct), pctCoord(y1Pct))
    .close()
    .build();
}

// The torn top of a bar that runs off the scale, drawn left to right.
function tornEdge(path, x0Pct, x1Pct, yPct, { teeth = 7, depth = 4 } = {}) {
  const step = (x1Pct - x0Pct) / (teeth * 2);
  let p = path;
  for (let i = 0; i <= teeth * 2; i += 1) p = p.line_to(pctCoord(x0Pct + step * i), pctCoord(yPct + (i % 2 ? 0 : depth)));
  return p;
}

function buildDashedHLinePath(yPct, x0Pct, x1Pct, dash = [5, 4], strokeWidth = 1.35) {
  return PathBuilder.stroke(strokeWidth)
    .dash_array(dash)
    .move_to(pctCoord(x0Pct), pctCoord(yPct))
    .line_to(pctCoord(x1Pct), pctCoord(yPct))
    .build();
}

function buildSankeyRibbonPath(x0, yL0, yL1, x1, yR0, yR1) {
  const cxA = x0 + (x1 - x0) * 0.45;
  const cxB = x0 + (x1 - x0) * 0.55;
  return PathBuilder.fill()
    .move_to(pctCoord(x0), pctCoord(yL0))
    .cubic_bezier_to(pctCoord(x1), pctCoord(yR0), pctCoord(cxA), pctCoord(yL0), pctCoord(cxB), pctCoord(yR0))
    .line_to(pctCoord(x1), pctCoord(yR1))
    .cubic_bezier_to(pctCoord(x0), pctCoord(yL1), pctCoord(cxB), pctCoord(yR1), pctCoord(cxA), pctCoord(yL1))
    .close()
    .build();
}

// ---------------------------------------------------------------------------
// Band 1 (Full Width): Hero Direct-Labeled 7d Cycles Timeline

function fullWidthCyclesCard(account, pool, windows7d, selectedIdx, defaultCurrentIdx, ctx) {
  const { c, lang, includeCache, width = 960, onSelect7d } = ctx;
  const s = tr(lang);
  const accent = agentColor(account.harness);

  const maxVisible = width >= 1020 ? 12 : (width >= 760 ? 9 : 7);
  const sliceCount = Math.min(windows7d.length, maxVisible);
  const severalPlans = new Set(windows7d.slice(0, sliceCount).map((w) => w.plan)).size > 1;
  const planName = (plan) => (severalPlans ? planLabel(account.harness, plan) : null);
  const bars = [];
  for (let i = sliceCount - 1; i >= 0; i -= 1) {
    const w = windows7d[i];
    const actual = pickTokens(w.actual, includeCache);
    const est = w.estimatedFull ? pickTokens(w.estimatedFull, includeCache) : null;
    // A rough estimate shows two digits: a low percentage carries no more.
    const rough = Boolean(w.estimatedFull?.rough);
    const estText = rough ? `≈${formatCompact(Number(est.toPrecision(2)), lang)}` : null;
    const pct = w.exhausted ? 100 : w.peakPercent;
    const hit = trueCacheHitRate(w.actual);
    const fhCount = w.fiveHourStats?.cycleCount ?? 0;
    const rangeStr = format7dRange(w);
    const reqStr = lang === "zh" ? `${formatInt(w.actual.requests)}次` : `${formatInt(w.actual.requests)} reqs`;
    const subMeta = fhCount > 0
      ? `${fhCount}×5h · ${formatPctRate(hit)}`
      : `${reqStr} · ${formatPctRate(hit)}`;

    bars.push({
      key: `7d-${i}`,
      idx: i,
      selected: selectedIdx !== null && i === selectedIdx,
      plan: w.plan,
      actual,
      est,
      estText,
      baseline: w.planFull ? pickTokens(w.planFull, includeCache) : null,
      exhausted: w.exhausted,
      qualified: Boolean(w.qualified),
      pct,
      current: w.isCurrent,
      rangeStr,
      startShort: shortDate(w.startMs),
      subMeta,
      tip: [
        [`${rangeStr}${w.isCurrent ? ` (${s("planCurrentShort")})` : ""}`, planName(w.plan), pct !== null ? `${Math.round(pct)}%` : s("planNotRecorded")].filter(Boolean).join(" · "),
        `${s("planActualShort")}: ${formatTooltipNumber(actual, lang)} ${s("unitTokens")} (${formatInt(w.actual.requests)} ${s("unitRequests")})`,
        est !== null ? `${s("planEstCurrentMix")}: ${estText ?? formatTooltipNumber(est, lang)} ${s("unitTokens")}${w.exhausted ? ` (${s("planExactEqualShort")})` : ""}` : `${s("planEstShort")}: ${s("planNoEstimate")}`,
        ...(rough ? [s("planEstRough")] : []),
        `${s("cacheHit")} ${formatPctRate(hit)}${fhCount > 0 ? ` · ${s("planCyclesTriggeredShort").replace("{n}", formatInt(fhCount))}` : ""}${w.actual.cost > 0 ? ` · ${formatCost(w.actual.cost)}` : ""}`,
      ].join("\n"),
    });
  }

  const top = timelineMax(bars);
  const maxY = top * 1.06;

  const valToY = (v) => Math.round(HERO_CHART_H - (Math.max(0, Math.min(maxY, v)) / maxY) * HERO_DRAW_H);
  const valToYPct = (v) => (valToY(v) / HERO_CHART_H) * 100;

  const axisW = lang === "zh" ? 72 : 66;
  const n = bars.length;
  // Each plan's baseline crosses its own weeks; its tag on the axis is named once,
  // the newest plan's first where two would overlap.
  const refs = baselineRuns(bars).filter((r) => r.value <= maxY).map((r) => ({
    ...r,
    y: valToY(r.value),
    path: buildDashedHLinePath(valToYPct(r.value), (r.from / n) * 100, (r.to / n) * 100),
  }));
  const refTags = [];
  for (const r of [...refs].reverse()) {
    if (refTags.every((t) => t.plan !== r.plan && Math.abs(t.y - r.y) >= 18)) refTags.push(r);
  }
  const gap = n >= 10 ? 6 : (n >= 6 ? 10 : 14);
  const wideCols = (width - 160) / Math.max(1, n) >= 96;
  const barInsetPct = n >= 9 ? 14 : (n >= 5 ? 18 : 24);

  const yTicks = [
    { y: HERO_TOP_PAD, label: formatCompact(maxY, lang) },
    { y: HERO_TOP_PAD + Math.round(HERO_DRAW_H / 2), label: formatCompact(maxY / 2, lang) },
    { y: HERO_CHART_H, label: "0" },
  ];

  return v_flex().w_full().rounded(R.card).bg(c.card).border_1().border_color(c.border).overflow_hidden()
    .child(div().w_full().h(2).bg(accent))
    .child(v_flex().w_full().px(14).py(10).gap(6)
      // Minimal Graphic Header
      .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.sm)
        .child(h_flex().items_center().gap(8)
          .child(div().text_size(T.card).font_semibold().text_color(c.text).child(s("planColChart7dTitle")))
          .child(h_flex().items_center().gap(4).px(8).py(2).rounded_full()
            .bg(tint(accent, "14")).border_1().border_color(tint(accent, "3d"))
            .child(div().size(4.5).flex_none().rounded_full().bg(accent))
            .child(lang === "zh"
              ? h_flex().items_baseline().gap(2)
                .child(div().text_size(9.5).text_color(c.mutedForeground).child("累计"))
                .child(div().text_size(10).font_semibold().text_color(c.text).child(formatInt(windows7d.length)))
                .child(div().text_size(9.5).text_color(c.mutedForeground).child("个周期"))
              : h_flex().items_baseline().gap(3)
                .child(div().text_size(10).font_semibold().text_color(c.text).child(formatInt(windows7d.length)))
                .child(div().text_size(9.5).text_color(c.mutedForeground).child(s("planCyclesTotalUnit"))))))
        .child(h_flex().flex_wrap().items_center().gap(10)
          .child(h_flex().items_center().gap(4)
            .child(div().size(7).rounded(2).bg(accent))
            .child(mutedText(s("planActualShort"), c, T.label)))
          .child(h_flex().items_center().gap(4)
            .child(div().size(7).rounded(2).bg(tint(EST_COLOR, "30")).border_1().border_color(EST_COLOR))
            .child(mutedText(s("planHeadroomLegend"), c, T.label)))
          .when(refs.length > 0, (el) => el.child(h_flex().items_center().gap(4)
            .child(div().w(10).h(1.5).bg(EST_COLOR))
            .child(mutedText(s("planRefShort"), c, T.label))))
          .child(mutedText(`· ${includeCache ? s("cacheIncluded") : s("cacheExcluded")}`, c, T.label))
          .when(n > 1, (el) => el.child(mutedText(`· ${s("planClickBarHint")}`, c, 9.5)))))
      // Hero Direct-Labeled Plot
      .when(n === 0, (el) => el.child(v_flex().w_full().h(HERO_CHART_H + 28).items_center().justify_center()
        .child(mutedText(s("planNoWindowsYet"), c, T.small))))
      .when(n > 0, (el) => el.child(
        v_flex().w_full().gap(5)
          .child(h_flex().w_full().gap(4).items_stretch()
            // Y-axis with direct inline baseline callout tag
            .child(div().w(axisW).flex_none().h(HERO_CHART_H).relative()
              .children(yTicks
                .filter((tk) => refTags.every((t) => Math.abs(tk.y - t.y) >= 16))
                .map((tk) => div().absolute().top(Math.max(0, Math.min(HERO_CHART_H - 12, tk.y - 6))).right(6)
                  .text_size(9).text_color(c.dim).whitespace_nowrap()
                  .child(tk.label)))
              .children(refTags.map((t) => (
                div().absolute().top(Math.max(0, Math.min(HERO_CHART_H - 18, t.y - 9))).right(4)
                  .px(5).py(1).rounded(4)
                  .bg(tint(EST_COLOR, "24")).border_1().border_color(tint(EST_COLOR, "78"))
                  .text_size(9).font_semibold().text_color(EST_COLOR).whitespace_nowrap()
                  .hint(`${[planName(t.plan), s("planRefBaseline7d")].filter(Boolean).join(" · ")}: ${formatTooltipNumber(t.value, lang)} ${s("unitTokens")}`)
                  .child(`${s("planRefShort")} ${formatCompact(t.value, lang)}`)
              ))))
            // Plot Canvas
            .child(div().flex_1().min_w(0).h(HERO_CHART_H).relative()
              .child(div().absolute().top(HERO_TOP_PAD).left(0).w_full().h(1).bg(c.border).opacity(0.28))
              .child(div().absolute().top(HERO_TOP_PAD + Math.round(HERO_DRAW_H / 2)).left(0).w_full().h(1).bg(c.border).opacity(0.28))
              .child(div().absolute().bottom(0).left(0).w_full().h(1).bg(c.border))
              .children(refs.map((r) => window.paint_path(r.path, EST_COLOR).absolute().top(0).left(0).size_full()))
              .child(h_flex().absolute().top(0).left(0).size_full().gap(gap).px(4)
                .children(bars.map((b) => {
                  const actY = valToY(b.actual);
                  const actH = HERO_CHART_H - actY;
                  const actYPct = (actY / HERO_CHART_H) * 100;
                  const estTarget = b.est !== null ? Math.max(b.actual, b.est) : b.actual;
                  const runsOff = estTarget > maxY;
                  const estY = valToY(runsOff ? top : estTarget);
                  const estYPct = (estY / HERO_CHART_H) * 100;
                  const showHatch = !b.exhausted && b.est !== null && (actY - estY) >= 4;
                  const barClr = b.exhausted ? c.destructive : accent;
                  const x0 = barInsetPct;
                  const x1 = 100 - barInsetPct;
                  const actPath = actH >= 1 ? buildPctRectPath(x0, actYPct, x1, 100) : null;
                  const actRim = actH >= 2 ? buildPctRectPath(x0, actYPct, x1, Math.min(100, actYPct + 1.2)) : null;
                  let hatchPath = null;
                  let capLine = null;
                  if (showHatch && runsOff) {
                    hatchPath = tornEdge(PathBuilder.fill().move_to(pctCoord(x0), pctCoord(actYPct)), x0, x1, estYPct)
                      .line_to(pctCoord(x1), pctCoord(actYPct)).close().build();
                    capLine = tornEdge(PathBuilder.stroke(1.35).move_to(pctCoord(x0), pctCoord(estYPct + 4)), x0, x1, estYPct).build();
                  } else if (showHatch) {
                    hatchPath = buildPctRectPath(x0, estYPct, x1, actYPct);
                    capLine = buildPctRectPath(x0, estYPct, x1, Math.min(100, estYPct + 1.4));
                  }

                  const topY = showHatch ? estY : actY;
                  const hasPct = b.pct !== null;
                  const actualPillH = 15;
                  const actualInside = actH >= 22;
                  const actualTop = actualInside
                    ? actY + Math.min(6, Math.max(3, Math.floor((actH - actualPillH) / 3)))
                    : Math.max(0, Math.min(HERO_CHART_H - actualPillH - 2, actY - actualPillH - 3));

                  const showEstCrown = showHatch;
                  const crownLines = (hasPct ? 1 : 0) + (showEstCrown ? 1 : 0);
                  const crownH = crownLines === 2 ? 29 : (crownLines === 1 ? 15 : 0);
                  const crownAnchorY = !actualInside ? Math.min(topY, actualTop) : topY;
                  const crownTop = Math.max(0, crownAnchorY - crownH - 3);
                  const pctColor = b.exhausted ? c.destructive : (b.selected ? c.text : c.mutedForeground);

                  return div().id(`ins-plan-col-${account.id}-${b.key}`).flex_grow(1.0).flex_basis(0).min_w(0).h_full().relative().rounded_t(6)
                    .cursor_pointer()
                    .hover((st) => st.bg(tint(accent, "10")))
                    .on_click((_ev, clickCx) => onSelect7d?.(b.selected && b.idx !== defaultCurrentIdx ? null : b.idx, clickCx))
                    .hint(b.tip)
                    .when(b.selected, (x) => x.child(
                      div().absolute().top(0).left(0).size_full().rounded_t(6)
                        .bg(tint(accent, "12")).border_1().border_color(tint(accent, "36")),
                    ))
                    .when(Boolean(hatchPath), (x) => x.child(
                      window.paint_path(hatchPath, Background.pattern_slash(EST_COLOR, 1.5, 5)).absolute().top(0).left(0).size_full(),
                    ))
                    .when(Boolean(capLine), (x) => x.child(
                      window.paint_path(capLine, EST_COLOR).absolute().top(0).left(0).size_full(),
                    ))
                    .when(Boolean(actPath), (x) => x.child(
                      window.paint_path(
                        actPath,
                        Background.linear_gradient(180, barClr, tint(barClr, b.selected ? "99" : "58")),
                      ).absolute().top(0).left(0).size_full(),
                    ))
                    .when(Boolean(actRim), (x) => x.child(
                      window.paint_path(actRim, barClr).absolute().top(0).left(0).size_full(),
                    ))
                    .when(crownLines > 0, (x) => x.child(
                      v_flex().absolute().top(crownTop).left(0).w_full().items_center().gap(1)
                        .when(hasPct, (col) => col.child(
                          h_flex().items_center().gap(3).px(4).rounded(3).bg(c.card)
                            .when(b.exhausted, (d) => d.child(div().size(4.5).rounded_full().bg(c.destructive)))
                            .child(div().text_size(9.5).font_semibold().text_color(pctColor).whitespace_nowrap()
                              .child(`${Math.round(b.pct)}%`)),
                        ))
                        .when(showEstCrown, (col) => col.child(
                          div().max_w_full().px(4).rounded(3).bg(c.card)
                            .text_center().truncate().text_size(9).font_medium().text_color(EST_COLOR)
                            .child(b.estText ?? formatCompact(b.est, lang)),
                        )),
                    ))
                    .child(
                      div().absolute().top(actualTop).left(0).w_full()
                        .flex().justify_center()
                        .child(div().px(5).py(1).rounded(3)
                          .bg("#0b0f17b8")
                          .when(!actualInside, (p) => p.border_1().border_color(tint(barClr, "66")))
                          .text_size(8.5).font_semibold().text_color("#f8fafc").whitespace_nowrap()
                          .child(formatCompact(b.actual, lang))),
                    )
                    .when(b.selected, (x) => x.child(
                      div().absolute().bottom(0).left(pctCoord(x0)).w(pctCoord(x1 - x0)).h(2.5).rounded_full().bg(accent),
                    ));
                })))))
          // Bottom X-Axis
          .child(h_flex().w_full().gap(4)
            .child(div().w(axisW).flex_none())
            .child(h_flex().flex_1().min_w(0).gap(gap).px(4).overflow_hidden()
              .children(bars.map((b) => {
                const dateText = b.current
                  ? (wideCols ? `${s("planCurrentShort")} · ${b.rangeStr}` : s("planCurrentShort"))
                  : (wideCols ? b.rangeStr : b.startShort);
                return v_flex().flex_grow(1.0).flex_basis(0).min_w(0).items_center().gap(1)
                  .cursor_pointer()
                  .on_click((_ev, clickCx) => onSelect7d?.(b.selected && b.idx !== defaultCurrentIdx ? null : b.idx, clickCx))
                  .child(div().w_full().text_center().truncate().text_size(9.5)
                    .text_color(b.selected ? c.text : (b.current ? accent : c.mutedForeground))
                    .when(b.selected || b.current, (x) => x.font_semibold())
                    .child(dateText))
                  .child(div().w_full().text_center().truncate().text_size(8.5).text_color(c.dim)
                    .child(b.subMeta));
              })))))));
}

// ---------------------------------------------------------------------------
// Band 2 (Full Width): Unified Model → Thinking Effort Studio
// Combines the 3 equal-level modes (Current usage / Avg usage / Peak full) + Historical 7d Cycle
// selector, effort-segmented quota bars, and full-width GPU Cubic-Bezier Sankey flow.

function effortSegmentedBar(efforts, fillPct, includeCache, { show30Tick = false, height = 7, c, tooltip = null }) {
  const safeFill = Math.max(0, Math.min(100, Number(fillPct) || 0));
  const items = (efforts ?? [])
    .map((e) => ({ effort: e.effort, val: pickTokens(e, includeCache) }))
    .filter((e) => e.val > 0)
    .sort((a, b) => effortRank(a.effort) - effortRank(b.effort));
  const total = items.reduce((sum, e) => sum + e.val, 0);

  const segments = [];
  if (safeFill > 0.4 && total > 0) {
    let cursor = 0;
    const gap = items.length > 1 ? 0.6 : 0;
    const avail = Math.max(0.5, safeFill - gap * (items.length - 1));
    for (let i = 0; i < items.length; i += 1) {
      const span = (items[i].val / total) * avail;
      if (span >= 0.35) {
        const path = buildPctRectPath(cursor, 0, Math.min(100, cursor + span), 100);
        if (path) segments.push({ path, color: effortColor(items[i].effort) });
      }
      cursor += span + gap;
    }
  }

  return div().w_full().h(height).rounded_full().bg(c.muted).relative().overflow_hidden()
    .when(Boolean(tooltip), (el) => el.hint(tooltip))
    .children(segments.map((seg) => window.paint_path(
      seg.path,
      Background.linear_gradient(90, tint(seg.color, "cc"), seg.color),
    ).absolute().top(0).left(0).size_full()))
    .when(show30Tick, (el) => el.child(
      div().absolute().top(0).left(`${MIN_7D_ANALYSIS_PCT}%`).w(1).h_full().bg(c.text).opacity(0.45),
    ));
}

function shortComboParts(pb, lang) {
  if (!pb) return null;
  const model = modelDisplayName(pb.model, lang).replace(/^Claude\s+/i, "");
  const effort = effortLabel(pb.effort);
  return {
    model,
    effort,
    text: `${model} ${effort}`,
    effortColor: effortColor(pb.effort),
  };
}

function tokenComboRow({
  prefix = "",
  valueText,
  valueColor,
  valueSize = 15,
  combo,
  shareText = null,
  shareColor = null,
  rowH = 21,
  lang,
  c,
}) {
  const isHero = valueSize >= 14;
  const dotSize = isHero ? 4.5 : 4;
  return h_flex().w_full().h(rowH).flex_none().items_center().justify_between().gap(3)
    .child(h_flex().items_center().gap(isHero ? 4 : 3.5).min_w(0)
      .child(h_flex().flex_none().items_center().gap(1)
        .when(Boolean(prefix), (el) => el.child(
          div().flex_none().text_size(Math.max(8.5, valueSize - 5)).text_color(c.mutedForeground).child(prefix),
        ))
        .child(div().flex_none().text_size(valueSize).font_semibold().text_color(valueColor).whitespace_nowrap()
          .child(valueText)))
      .when(Boolean(combo), (el) => el.child(
        h_flex().items_center().gap(2.5).min_w(0)
          .child(div().size(dotSize).flex_none().rounded_full().bg(combo.effortColor))
          .child(div().truncate().text_size(8.5).font_medium().text_color(c.mutedForeground)
            .child(combo.model))
          .child(div().flex_none().text_size(8.5).font_semibold().text_color(combo.effortColor).whitespace_nowrap()
            .child(combo.effort)),
      )))
    .when(Boolean(shareText), (el) => el.child(
      h_flex().flex_none().items_center().gap(1.5)
        .child(div().text_size(7.5).text_color(c.dim).whitespace_nowrap()
          .child(lang === "zh" ? "使用占比" : "Share"))
        .child(div().text_size(8.5).font_semibold().text_color(shareColor || c.mutedForeground).whitespace_nowrap()
          .child(shareText)),
    ));
}

function buildCycleSelectMenu(account, windows7d, currentIdx, defaultCurrentIdx, ctx) {
  const { c, lang, includeCache, cycleMenuOpen, onToggleCycleMenu, onSelect7d } = ctx;
  const s = tr(lang);
  const accent = agentColor(account.harness);
  const selectedWin = currentIdx !== null ? windows7d[currentIdx] ?? null : null;
  const isCustomCycle = currentIdx !== null && currentIdx !== defaultCurrentIdx;

  const triggerLabel = selectedWin
    ? `${selectedWin.isCurrent ? `${s("planCurrentShort")} · ` : ""}${format7dRange(selectedWin)}`
    : s("planCycleSelectPlaceholder");
  const triggerPct = selectedWin
    ? (selectedWin.exhausted ? "100%" : (selectedWin.peakPercent !== null ? `${Math.round(selectedWin.peakPercent)}%` : null))
    : null;

  const menuTotalW = 186;
  const triggerW = isCustomCycle ? menuTotalW - 30 : menuTotalW;
  const trigger = Button.new(`ins-plan-cycle-trigger-${account.id}`)
    .w(triggerW).h(26).px(9).gap(6).items_center().justify_between().rounded(R.control)
    .bg(selectedWin ? tint(accent, "1a") : c.secondary)
    .border_1().border_color(selectedWin ? tint(accent, "68") : c.border)
    .cursor_pointer().hover((st) => st.bg(c.subtle))
    .child(h_flex().items_center().gap(5.5).min_w(0)
      .when(Boolean(selectedWin), (el) => el.child(
        div().size(5.5).flex_none().rounded_full().bg(selectedWin.exhausted ? c.destructive : accent),
      ))
      .child(div().truncate().text_size(T.label).font_medium()
        .text_color(selectedWin ? c.text : c.mutedForeground)
        .child(triggerLabel)))
    .child(h_flex().flex_none().items_center().gap(4)
      .when(Boolean(triggerPct), (el) => el.child(
        div().text_size(9).font_semibold()
          .text_color(selectedWin.exhausted ? c.destructive : accent).whitespace_nowrap()
          .child(triggerPct),
      ))
      .child(div().text_size(9).text_color(c.dim).child("▾")));

  const menu = Popover.new(`ins-plan-cycle-select-${account.id}`)
    .trigger(trigger)
    .open(Boolean(cycleMenuOpen))
    .on_open_change((open, changeCx) => onToggleCycleMenu?.(open, changeCx));

  if (cycleMenuOpen) {
    menu.content(
      v_flex().w(276).max_h(320).overflow_y_scrollbar().p(4).gap(2).rounded(R.card)
        .bg(c.popover).border_1().border_color(c.border)
        .children(windows7d.map((w, idx) => {
          const isSel = currentIdx === idx;
          const tok = pickTokens(w.actual, includeCache);
          const pctStr = w.exhausted
            ? "100%"
            : (w.peakPercent !== null ? `${Math.round(w.peakPercent)}%` : "—");
          const dotClr = w.exhausted ? c.destructive : (w.isCurrent ? accent : c.dim);
          return Button.new(`ins-plan-cycle-opt-${account.id}-${idx}`)
            .w_full().h(30).px(8).gap(6).items_center().justify_between().rounded(R.control)
            .cursor_pointer()
            .when(isSel, (el) => el.bg(c.selected))
            .hover((st) => st.bg(c.subtle))
            .on_click((_ev, clickCx) => {
              onSelect7d?.(idx, clickCx);
              onToggleCycleMenu?.(false, clickCx);
            })
            .child(h_flex().items_center().gap(6).min_w(0)
              .child(div().size(5.5).flex_none().rounded_full().bg(dotClr))
              .child(div().truncate().text_size(T.label)
                .font_medium().text_color(isSel ? c.text : c.mutedForeground)
                .child(format7dRange(w)))
              .when(w.isCurrent, (el) => el.child(microTag(s("planCurrentShort"), accent)))
              .when(w.exhausted, (el) => el.child(microTag(s("planPeakFullBadgeShort"), c.destructive))))
            .child(h_flex().flex_none().items_baseline().gap(6)
              .child(div().text_size(T.label).font_semibold().text_color(c.text).whitespace_nowrap()
                .child(formatCompact(tok, lang)))
              .child(div().w(30).text_right().text_size(9).font_medium()
                .text_color(w.exhausted ? c.destructive : c.mutedForeground).whitespace_nowrap()
                .child(pctStr)));
        })),
    );
  }

  return h_flex().w(menuTotalW).flex_none().items_center().gap(4)
    .child(menu)
    .when(isCustomCycle, (el) => el.child(
      Button.new(`ins-plan-cycle-clear-${account.id}`)
        .size(26).flex_none().items_center().justify_center().rounded(R.control)
        .bg(c.secondary).border_1().border_color(c.border)
        .cursor_pointer().hover((st) => st.bg(c.subtle))
        .hint(s("planCycleClearTip"))
        .on_click((_ev, clickCx) => {
          onSelect7d?.(null, clickCx);
          onToggleCycleMenu?.(false, clickCx);
        })
        .child(div().text_size(11).font_medium().text_color(c.mutedForeground).child("×")),
    ));
}

function prepareFlowData(viewObj, includeCache) {
  const totalTok = pickTokens(viewObj.actual, includeCache);
  const rawModels = new Map();
  const minorItems = [];
  let minorTokens = 0;

  for (const row of viewObj.models ?? []) {
    const tok = pickTokens(row, includeCache);
    if (tok <= 0) continue;
    let entry = rawModels.get(row.model);
    if (!entry) {
      entry = { model: row.model, tokens: 0, requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0, rows: [] };
      rawModels.set(row.model, entry);
    }
    entry.tokens += tok;
    entry.requests += row.requests ?? 0;
    entry.input += row.input ?? 0;
    entry.output += row.output ?? 0;
    entry.cacheRead += row.cacheRead ?? 0;
    entry.cacheWrite += row.cacheWrite ?? 0;
    entry.reasoning += row.reasoning ?? 0;
    entry.cost += row.cost ?? 0;
    entry.rows.push({ ...row, displayTokens: tok });
  }

  const sortedModels = [...rawModels.values()].sort((a, b) => b.tokens - a.tokens || b.requests - a.requests);
  const keptModels = [];
  const effortTotals = new Map();
  const links = [];
  let keptTotal = 0;

  for (let i = 0; i < sortedModels.length; i += 1) {
    const m = sortedModels[i];
    const mShare = totalTok > 0 ? m.tokens / totalTok : 0;
    if (i > 0 && mShare < MINOR_SHARE_THRESHOLD) {
      minorTokens += m.tokens;
      minorItems.push({ model: m.model, effort: null, tokens: m.tokens, share: mShare });
      continue;
    }

    const keptRows = [];
    for (const r of [...m.rows].sort((a, b) => effortRank(a.effort) - effortRank(b.effort))) {
      const of7d = totalTok > 0 ? r.displayTokens / totalTok : 0;
      const withinM = m.tokens > 0 ? r.displayTokens / m.tokens : 0;
      if (m.rows.length > 1 && of7d < MINOR_SHARE_THRESHOLD && (r.effort === "unspecified" || withinM < 0.01)) {
        minorTokens += r.displayTokens;
        minorItems.push({ model: m.model, effort: r.effort, tokens: r.displayTokens, share: of7d });
        continue;
      }
      keptRows.push(r);
    }
    if (keptRows.length === 0 && m.rows.length > 0) keptRows.push(m.rows[0]);

    let mKeptTok = 0;
    for (const r of keptRows) {
      mKeptTok += r.displayTokens;
      keptTotal += r.displayTokens;
      let et = effortTotals.get(r.effort);
      if (!et) {
        et = { effort: r.effort, tokens: 0, requests: 0, output: 0, reasoning: 0, input: 0, cacheRead: 0, cacheWrite: 0 };
        effortTotals.set(r.effort, et);
      }
      et.tokens += r.displayTokens;
      et.requests += r.requests ?? 0;
      et.output += r.output ?? 0;
      et.reasoning += r.reasoning ?? 0;
      et.input += r.input ?? 0;
      et.cacheRead += r.cacheRead ?? 0;
      et.cacheWrite += r.cacheWrite ?? 0;
      links.push({ model: m.model, effort: r.effort, tokens: r.displayTokens, row: r });
    }
    keptModels.push({ ...m, keptTokens: mKeptTok, share: totalTok > 0 ? mKeptTok / totalTok : 0 });
  }

  const effortNodes = [...effortTotals.values()]
    .map((e) => ({ ...e, share: totalTok > 0 ? e.tokens / totalTok : 0 }))
    .sort((a, b) => effortRank(a.effort) - effortRank(b.effort));

  return { keptModels, effortNodes, links, keptTotal, totalTok, minorItems, minorTokens };
}

function layoutVerticalNodes(nodes, totalVal, gapPct = 4) {
  const n = nodes.length;
  if (n === 0 || totalVal <= 0) return [];
  const totalGap = gapPct * Math.max(0, n - 1);
  const avail = Math.max(20, 100 - totalGap);
  const minH = Math.min(8, avail / Math.max(1, n * 2));

  const rawHeights = nodes.map((nd) => Math.max(minH, (nd.val / totalVal) * avail));
  const rawSum = rawHeights.reduce((s, h) => s + h, 0);
  const scale = rawSum > 0 ? avail / rawSum : 1;

  const out = [];
  let y = 0;
  for (let i = 0; i < n; i += 1) {
    const h = rawHeights[i] * scale;
    out.push({ ...nodes[i], y0: y, y1: y + h, h, cursor: y });
    y += h + gapPct;
  }
  return out;
}

function solveLabelPositions(nodes, totalH, labelH = 34, minGap = 4) {
  if (!nodes.length) return [];
  const step = labelH + minGap;
  const effH = nodes.length * step - minGap > totalH
    ? Math.max(15, Math.floor((totalH - minGap * (nodes.length - 1)) / nodes.length))
    : labelH;
  const effStep = effH + minGap;
  const tops = nodes.map((nd) => {
    const midPx = ((nd.y0 + nd.y1) / 200) * totalH;
    return Math.max(0, Math.min(totalH - effH, midPx - effH / 2));
  });
  for (let i = 1; i < tops.length; i += 1) {
    if (tops[i] < tops[i - 1] + effStep) tops[i] = tops[i - 1] + effStep;
  }
  const last = tops.length - 1;
  if (tops[last] > totalH - effH) {
    tops[last] = Math.max(0, totalH - effH);
    for (let i = last - 1; i >= 0; i -= 1) {
      if (tops[i] > tops[i + 1] - effStep) tops[i] = Math.max(0, tops[i + 1] - effStep);
    }
  }
  return tops.map((y) => Math.round(y));
}

function comboShareRate(pb, actual, includeCache) {
  if (!pb) return null;
  if (includeCache) {
    return Number.isFinite(pb.tokenShare) && pb.tokenShare > 0 ? Math.min(1, pb.tokenShare) : null;
  }
  const totNC = actual?.nonCacheTokens ?? 0;
  if (totNC > 0 && pb.nonCacheTokens > 0) return Math.min(1, pb.nonCacheTokens / totNC);
  return Number.isFinite(pb.tokenShare) && pb.tokenShare > 0 ? Math.min(1, pb.tokenShare) : null;
}

function summaryTabCard(account, tabId, view, { active, wide = true, includeCache, lang, c, s, onClick }) {
  const accent = agentColor(account.harness);
  const tok = view ? pickTokens(view.actual, includeCache) : 0;
  const estTok = view?.estimatedFull ? pickTokens(view.estimatedFull, includeCache) : null;
  const pctNum = view?.exhausted
    ? 100
    : (view?.peakPercent !== null && Number.isFinite(view?.peakPercent) ? view.peakPercent : null);
  const fillPct = pctNum !== null
    ? Math.max(0, Math.min(100, pctNum))
    : (estTok && estTok > 0 ? Math.max(0, Math.min(100, (tok / estTok) * 100)) : 100);

  const hitText = formatPctRate(trueCacheHitRate(view?.actual));
  const costVal = view?.actual?.cost ?? 0;
  const pb = view?.primaryBenchmark ?? null;
  const combo = shortComboParts(pb, lang);
  const pbShare = comboShareRate(pb, view?.actual, includeCache);

  let title = s("planTabCurrent");
  let badgeText = null;
  let badgeColor = accent;
  let subLeft = "";
  if (tabId === "current") {
    title = s("planTabCurrent");
    badgeText = view?.exhausted
      ? s("planPeakFullBadge")
      : (pctNum !== null ? `${Math.round(pctNum)}%` : s("planStatusUnmeasured"));
    badgeColor = statusColor(view, c, accent);
    subLeft = `${format7dRange(view)} · ${s("hitShort")} ${hitText}`;
  } else if (tabId === "peak_full") {
    title = view?.sourceKind === "exhausted" || view?.sourceKind === "near_full"
      ? s("planTabPeakFull")
      : s("planPeakObservedTitle");
    badgeText = view?.exhausted
      ? s("planPeakFullBadge")
      : (pctNum !== null ? `${Math.round(pctNum)}%` : s("planStatusUnmeasured"));
    badgeColor = view?.exhausted ? c.destructive : (pctNum !== null && pctNum >= 80 ? AMBER : accent);
    subLeft = `${format7dRange(view)} · ${s("hitShort")} ${hitText}`;
  } else {
    title = s("planTabAvgActual");
    badgeText = pctNum !== null
      ? s("planOfFullPct").replace("{pct}", `${Math.round(pctNum)}%`)
      : s("planSampleCyclesBadge").replace("{n}", formatInt(view?.sampleCount ?? 0));
    badgeColor = accent;
    subLeft = `${s("planAvgActualSub").replace("{n}", formatInt(view?.sampleCount ?? 0))} · ${hitText}`;
  }

  const tip = [
    `${title} · ${formatTooltipNumber(tok, lang)} ${s("unitTokens")}`,
    combo ? `${combo.text}${pbShare !== null ? ` (${s("planUsageShareTag").replace("{pct}", formatPctRate(pbShare))})` : ""}` : null,
    ...(view?.efforts ?? [])
      .filter((e) => pickTokens(e, includeCache) > 0)
      .sort((a, b) => effortRank(a.effort) - effortRank(b.effort))
      .map((e) => `${effortLabel(e.effort)}: ${formatCompact(pickTokens(e, includeCache), lang)} (${sharePct(e.tokenShare)})`),
  ].filter(Boolean).join("\n");

  return v_flex().id(`ins-plan-tab-card-${account.id}-${tabId}`)
    .h(UNIFIED_CARD_H).min_w(0).overflow_hidden().px(10.5).py(7).justify_between()
    .when(wide, (el) => el.w_full().flex_none())
    .when(!wide, (el) => el.flex_grow(1.0).flex_basis(0))
    .rounded(R.control).cursor_pointer().hint(tip)
    .bg(active ? tint(accent, "16") : c.canvas)
    .border_1().border_color(active ? tint(accent, "88") : c.border)
    .hover((st) => st.bg(active ? tint(accent, "1e") : c.subtle))
    .on_click((_ev, clickCx) => onClick?.(tabId, clickCx))
    // Row 1: Title + Status/Sample Pill (aligned with Right Cards Row 1)
    .child(h_flex().w_full().h(14).items_center().justify_between().gap(4)
      .child(h_flex().items_center().gap(4.5).min_w(0)
        .child(div().size(5).flex_none().rounded_full().bg(active ? accent : badgeColor))
        .child(div().truncate().text_size(9.5).font_semibold()
          .text_color(active ? c.text : c.mutedForeground).child(title)))
      .when(Boolean(badgeText), (el) => el.child(microTag(badgeText, badgeColor))))
    // Row 2: Unified `Token · Model Effort   Usage Share %` (no 5h on right)
    .child(tokenComboRow({
      valueText: formatCompact(tok, lang),
      valueColor: c.text,
      valueSize: 15,
      combo,
      shareText: pbShare !== null ? formatPctRate(pbShare) : null,
      shareColor: combo?.effortColor || c.mutedForeground,
      rowH: 22,
      lang,
      c,
    }))
    // Row 3: Effort-segmented horizontal visual bar
    .child(effortSegmentedBar(view?.efforts ?? [], fillPct, includeCache, { height: 4.5, c }))
    // Row 4: Sub-metadata + Cost
    .child(h_flex().w_full().h(13).items_center().justify_between().gap(4)
      .child(div().truncate().text_size(8.5).text_color(c.dim).child(subLeft))
      .when(costVal > 0, (el) => el.child(
        div().flex_none().text_size(8.5).font_semibold().text_color(c.mutedForeground).whitespace_nowrap()
          .child(formatCost(costVal)),
      )));
}

function unifiedModelFlowCard(account, pool, windows7d, planState, ctx) {
  const {
    c, lang, includeCache, width = 960, logo,
    cycleMenuOpen = false,
    onSelectSummaryTab,
    onSelect7d,
    onToggleCycleMenu,
    onToggleManualExhausted,
    manualBusy = false,
  } = ctx;
  const s = tr(lang);
  const accent = agentColor(account.harness);
  const cal5h = pool.calibration?.["5h"] ?? {};

  const { effectiveTab, defaultCurrentIdx, currentIdx, views, activeView } = planState;
  const isCurrentMode = effectiveTab === "current";

  if (!activeView) {
    return card(c, G.lg, G.sm).child(mutedText(s("planNoWindowsYet"), c));
  }

  const mode = activeView.mode ?? "current";
  const actTok = pickTokens(activeView.actual, includeCache);
  const bl = activeView.baseline ?? pool.baseline ?? null;
  const baselineName = bl ? `${modelDisplayName(bl.model, lang)} · ${effortLabel(bl.effort)}` : null;
  const baselineShort = bl
    ? `${modelDisplayName(bl.model, lang).replace(/^Claude\s+/i, "")} · ${effortLabel(bl.effort)}`
    : null;

  // Left Header Active Scope Pill
  let activeChipText = "";
  let activeChipColor = accent;
  if (mode === "peak_full") {
    activeChipText = `${s("planTabPeakFull")} · ${format7dRange(activeView)}`;
    activeChipColor = activeView.exhausted ? c.destructive : accent;
  } else if (mode === "avg_actual") {
    activeChipText = `${s("planTabAvgActual")} · ${s("planSampleCyclesBadge").replace("{n}", formatInt(activeView.sampleCount))}`;
    activeChipColor = accent;
  } else {
    activeChipText = `${activeView.isCurrent ? s("planCurrentShort") : s("planTabCurrent")} · ${format7dRange(activeView)}`;
    activeChipColor = statusColor(activeView, c, accent);
  }

  const showManualToggle = isCurrentMode
    && Boolean(onToggleManualExhausted)
    && (activeView.manualExhausted || (activeView.telemetry !== "measured" && !activeView.exhausted));

  // Constant Sankey height across all modes (summary tabs and historical 7d cycles) — zero jump!
  const sankeyH = BODY_FIXED_H;

  // Synchronized GPU Cubic-Bezier Sankey Data
  const { keptModels, effortNodes, links, keptTotal } = prepareFlowData(activeView, includeCache);
  const leftNodes = layoutVerticalNodes(
    keptModels.map((m) => ({ key: m.model, val: m.keptTokens, data: m })),
    keptTotal,
    keptModels.length > 3 ? 3 : 5,
  );
  const rightNodes = layoutVerticalNodes(
    effortNodes.map((e) => ({ key: e.effort, val: e.tokens, data: e })),
    keptTotal,
    effortNodes.length > 4 ? 3 : 5,
  );
  const compactLeft = leftNodes.length >= 6;
  const compactRight = rightNodes.length >= 6;
  const leftLabelTops = solveLabelPositions(leftNodes, sankeyH, compactLeft ? 20 : 34, compactLeft ? 1 : 4);
  const rightLabelTops = solveLabelPositions(rightNodes, sankeyH, compactRight ? 20 : 34, compactRight ? 1 : 4);

  const leftByKey = new Map(leftNodes.map((n) => [n.key, n]));
  const rightByKey = new Map(rightNodes.map((n) => [n.key, n]));
  const leftOrder = new Map(leftNodes.map((n, i) => [n.key, i]));
  const rightOrder = new Map(rightNodes.map((n, i) => [n.key, i]));
  const orderedLinks = [...links].sort(
    (a, b) => (leftOrder.get(a.model) - leftOrder.get(b.model)) || (rightOrder.get(a.effort) - rightOrder.get(b.effort)),
  );

  const modelColors = modelColorMap(leftNodes.map((ln) => ln.key));

  const ribbonPaths = [];
  for (const lk of orderedLinks) {
    const ln = leftByKey.get(lk.model);
    const rn = rightByKey.get(lk.effort);
    if (!ln || !rn || ln.val <= 0 || rn.val <= 0) continue;
    const hL = (lk.tokens / ln.val) * ln.h;
    const hR = (lk.tokens / rn.val) * rn.h;
    const yL0 = ln.cursor;
    const yL1 = yL0 + hL;
    ln.cursor = yL1;
    const yR0 = rn.cursor;
    const yR1 = yR0 + hR;
    rn.cursor = yR1;
    ribbonPaths.push({
      path: buildSankeyRibbonPath(2.6, yL0, yL1, 97.4, yR0, yR1),
      leftColor: modelColors.get(lk.model) ?? accent,
      rightColor: effortColor(lk.effort),
    });
  }

  const leftNodeRects = leftNodes.map((ln) => ({
    path: buildPctRectPath(0, ln.y0, 2.6, ln.y1),
    color: modelColors.get(ln.key) ?? accent,
  }));
  const rightNodeRects = rightNodes.map((rn) => ({
    path: buildPctRectPath(97.4, rn.y0, 100, rn.y1),
    color: effortColor(rn.key),
  }));

  const wide = width >= 880;
  const leftColW = wide ? 186 : 134;
  const rightColW = wide ? 174 : 126;

  // Left Integrated 3-Card Tab Stack (Current usage / Avg usage / Peak full)
  const leftTabCards = [
    summaryTabCard(account, "current", views.current, {
      active: effectiveTab === "current",
      wide, cal5h, includeCache, lang, c, s,
      onClick: onSelectSummaryTab,
    }),
    summaryTabCard(account, "avg_actual", views.avg_actual, {
      active: effectiveTab === "avg_actual",
      wide, cal5h, includeCache, lang, c, s,
      onClick: onSelectSummaryTab,
    }),
    summaryTabCard(account, "peak_full", views.peak_full, {
      active: effectiveTab === "peak_full",
      wide, cal5h, includeCache, lang, c, s,
      onClick: onSelectSummaryTab,
    }),
  ];

  const rightPanel = v_flex().flex_1().min_w(0).h(BODY_FIXED_H).justify_between().overflow_hidden()
    // Synchronized GPU Cubic-Bezier Sankey Flow (`Model ──▶ Thinking Effort`), spanning the full left-rail height
    .child(v_flex().w_full().h(sankeyH).flex_none().overflow_hidden()
      .when(leftNodes.length === 0, (el) => el.child(v_flex().w_full().h(sankeyH).items_center().justify_center()
        .child(mutedText(s("noModelUsageWindow"), c, T.small))))
      .when(leftNodes.length > 0, (el) => el.child(
        h_flex().w_full().h(sankeyH).gap(8).items_stretch()
          .child(div().w(leftColW).flex_none().h_full().relative()
            .children(leftNodes.map((ln, idx) => {
              const m = ln.data;
              const mClr = modelColors.get(m.model) ?? accent;
              const icon = logo?.(m.model, mClr);
              const tip = [
                `${modelDisplayName(m.model, lang)} · ${sharePct(m.share)}`,
                `${formatTooltipNumber(m.keptTokens, lang)} ${s("unitTokens")} (${formatInt(m.requests)} ${s("unitRequests")})`,
                `${s("cacheHit")} ${formatPctRate(trueCacheHitRate(m))}`,
              ].join("\n");
              if (compactLeft) {
                return h_flex().absolute().top(leftLabelTops[idx]).left(0).w_full().h(19)
                  .items_center().justify_between().gap(5).px(4).rounded(R.control)
                  .hover((st) => st.bg(c.subtle)).hint(tip)
                  .child(h_flex().items_center().gap(4).min_w(0)
                    .when(Boolean(icon), (x) => x.child(icon))
                    .child(div().min_w(0).truncate().text_size(9.5).font_semibold().text_color(c.text)
                      .child(modelDisplayName(m.model, lang))))
                  .child(h_flex().flex_none().items_baseline().gap(5)
                    .child(div().text_size(9).font_semibold().text_color(c.text).whitespace_nowrap()
                      .child(formatCompact(m.keptTokens, lang)))
                    .child(div().w(26).text_right().text_size(8.5).font_semibold().text_color(mClr).whitespace_nowrap()
                      .child(sharePct(m.share))));
              }
              return v_flex().absolute().top(leftLabelTops[idx]).left(0).w_full()
                .gap(1.5).px(5).py(2).rounded(R.control)
                .hover((st) => st.bg(c.subtle)).hint(tip)
                .child(h_flex().w_full().items_center().justify_between().gap(5)
                  .child(h_flex().items_center().gap(5).min_w(0)
                    .when(Boolean(icon), (x) => x.child(icon))
                    .child(div().min_w(0).truncate().text_size(T.label).font_semibold().text_color(c.text)
                      .child(modelDisplayName(m.model, lang))))
                  .child(div().flex_none().text_size(9.5).font_semibold().text_color(mClr).whitespace_nowrap()
                    .child(sharePct(m.share))))
                .child(h_flex().w_full().items_baseline().justify_between().gap(5)
                  .child(div().text_size(10).font_semibold().text_color(c.text).child(formatCompact(m.keptTokens, lang)))
                  .child(mutedText(`${formatInt(m.requests)} ${s("unitRequests")}`, c, 8.5)));
            })))
          .child(div().flex_1().min_w(72).h_full().relative()
            .children(ribbonPaths.map((rb) => window.paint_path(
              rb.path,
              Background.linear_gradient(90, tint(rb.leftColor, "3c"), tint(rb.rightColor, "82")),
            ).absolute().top(0).left(0).size_full()))
            .children(leftNodeRects.filter((r) => r.path).map((r) => window.paint_path(
              r.path,
              r.color,
            ).absolute().top(0).left(0).size_full()))
            .children(rightNodeRects.filter((r) => r.path).map((r) => window.paint_path(
              r.path,
              r.color,
            ).absolute().top(0).left(0).size_full())))
          .child(div().w(rightColW).flex_none().h_full().relative()
            .children(rightNodes.map((rn, idx) => {
              const e = rn.data;
              const effClr = effortColor(e.effort);
              const rsnPct = e.output > 0 ? Math.round((e.reasoning / e.output) * 100) : 0;
              const hitStr = formatPctRate(trueCacheHitRate(e));
              const tip = [
                `${effortLabel(e.effort)} · ${sharePct(e.share)}`,
                `${formatTooltipNumber(e.tokens, lang)} ${s("unitTokens")} (${formatInt(e.requests)} ${s("unitRequests")})`,
                `${s("cacheHit")} ${hitStr}${e.reasoning > 0 ? ` · ${s("planReasoningShare")} ${rsnPct}%` : ""}`,
              ].join("\n");
              if (compactRight) {
                return h_flex().absolute().top(rightLabelTops[idx]).left(0).w_full().h(19)
                  .items_center().justify_between().gap(5).px(4).rounded(R.control)
                  .hover((st) => st.bg(c.subtle)).hint(tip)
                  .child(h_flex().items_center().gap(4.5).flex_none()
                    .child(div().size(5.5).flex_none().rounded_full().bg(effClr))
                    .child(div().text_size(9.5).font_semibold().text_color(c.text).whitespace_nowrap()
                      .child(effortLabel(e.effort))))
                  .child(h_flex().flex_none().items_baseline().gap(5)
                    .child(div().text_size(9).font_semibold().text_color(c.text).whitespace_nowrap()
                      .child(formatCompact(e.tokens, lang)))
                    .child(div().w(28).text_right().text_size(8.5).font_semibold().text_color(effClr).whitespace_nowrap()
                      .child(sharePct(e.share))));
              }
              return v_flex().absolute().top(rightLabelTops[idx]).left(0).w_full()
                .gap(1.5).px(5).py(2).rounded(R.control).hover((st) => st.bg(c.subtle)).hint(tip)
                .child(h_flex().w_full().items_center().justify_between().gap(5)
                  .child(h_flex().items_center().gap(5)
                    .child(div().size(6).flex_none().rounded_full().bg(effClr))
                    .child(div().text_size(T.label).font_semibold().text_color(c.text).whitespace_nowrap()
                      .child(effortLabel(e.effort))))
                  .child(div().flex_none().text_size(9.5).font_semibold().text_color(effClr).whitespace_nowrap()
                    .child(sharePct(e.share))))
                .child(h_flex().w_full().items_baseline().justify_between().gap(5)
                  .child(div().text_size(10).font_semibold().text_color(c.text).child(formatCompact(e.tokens, lang)))
                  .child(mutedText(
                    e.reasoning > 0 && rsnPct >= 5
                      ? `${s("planReasoningShort")} ${rsnPct}%`
                      : `${s("hitShort")} ${hitStr}`,
                    c,
                    8.5,
                  )));
            }))),
      )));

  // Right Header Left Group: Historical 7d Cycle Picker aligned flush to the Right Panel's top-left + optional Manual Exhausted action
  const cycleControls = h_flex().flex_none().h(26).items_center().gap(6)
    .child(buildCycleSelectMenu(account, windows7d, currentIdx, defaultCurrentIdx, {
      c, lang, includeCache, cycleMenuOpen, onToggleCycleMenu, onSelect7d,
    }))
    .when(showManualToggle, (el) => el.child(
      Button.new(`ins-plan-manual-exh-${account.id}-${activeView.endMs}`)
        .h(26).px(8).items_center().justify_center().rounded(R.control)
        .bg(activeView.manualExhausted ? tint(c.destructive, "1c") : c.secondary)
        .border_1().border_color(activeView.manualExhausted ? tint(c.destructive, "55") : c.border)
        .cursor_pointer().hover((st) => st.bg(c.subtle))
        .hint(activeView.manualExhausted ? s("planUnmarkExhaustedTip") : s("planMarkExhaustedTip"))
        .on_click((_ev, clickCx) => {
          if (manualBusy) return;
          onToggleManualExhausted({
            accountId: account.id,
            harness: account.harness,
            poolId: pool.poolId,
            windowKind: "7d",
            resetsAtMs: activeView.endMs,
            exhausted: !activeView.manualExhausted,
          }, clickCx);
        })
        .child(div().text_size(9.5).font_medium()
          .text_color(activeView.manualExhausted ? c.destructive : c.text)
          .child(activeView.manualExhausted ? s("planUnmarkExhausted") : s("planMarkExhausted"))),
    ));

  // Right Header Far-Right Telemetry: Daily pace + 1× Baseline reference + Mix-Rate pill
  const dailyTok = Math.round(actTok / 7);
  const farRightMeta = h_flex().min_w(0).h(26).items_center().justify_end().gap(8)
    .when(dailyTok > 0, (el) => el.child(
      div().flex_none().text_size(9.5).font_medium().text_color(c.mutedForeground).whitespace_nowrap()
        .child(s("planDailyAvgShort").replace("{val}", formatCompact(dailyTok, lang))),
    ))
    .when(Boolean(baselineShort), (el) => el.child(
      div().truncate().text_size(9.5).text_color(c.dim)
        .hint(s("planBaselineTip").replace("{baseline}", baselineName))
        .child(s("planBaselineLine").replace("{baseline}", baselineShort)),
    ))
    .when(Number.isFinite(activeView.mixRate) && Boolean(baselineName), (el) => el.child(
      div().h(22).flex_none().flex().items_center().px(7).rounded_full().bg(c.secondary).border_1().border_color(c.border)
        .hint(s("planBaselineTip").replace("{baseline}", baselineName))
        .text_size(9.5).font_semibold().text_color(rateTone(activeView.mixRate, c)).whitespace_nowrap()
        .child((isCurrentMode ? s("planMixRate") : s("planViewMixRate")).replace("{rate}", formatRatio(activeView.mixRate))),
    ));

  return card(c, 12, 9).w_full()
    // Fixed-height 2-Column Aligned Studio Header Row (28px exact, zero jump):
    // Left (w(234)): Studio Title + Active Scope Pill (aligned above Left 3 Stat-Tab Cards)
    // Right (flex_1): Cycle Select flush at Right Panel top-left | Essential Telemetry anchored far right
    .child(wide
      ? h_flex().w_full().h(28).flex_none().gap(10).items_center().overflow_hidden()
        .child(h_flex().w(234).flex_none().items_center().justify_between().gap(6)
          .child(div().flex_none().text_size(T.card).font_semibold().text_color(c.text).whitespace_nowrap()
            .child(s("planStudioTitle")))
          .child(tintedPill(activeChipText, activeChipColor, { dot: true, truncate: true })))
        .child(div().w(1).flex_none())
        .child(h_flex().flex_1().min_w(0).items_center().justify_between().gap(8)
          .child(cycleControls)
          .child(farRightMeta))
      : v_flex().w_full().gap(6)
        .child(h_flex().w_full().h(26).items_center().justify_between().gap(8)
          .child(h_flex().items_center().gap(8).min_w(0)
            .child(div().flex_none().text_size(T.card).font_semibold().text_color(c.text).whitespace_nowrap()
              .child(s("planStudioTitle")))
            .child(tintedPill(activeChipText, activeChipColor, { dot: true, truncate: true })))
          .child(farRightMeta))
        .child(cycleControls))
    // Split Body: Left 3 Unified-Height Cards | Hairline | Right Full-Height Sankey Flow
    .child(wide
      ? h_flex().w_full().h(BODY_FIXED_H).flex_none().gap(10).items_stretch()
        .child(v_flex().w(234).h(BODY_FIXED_H).flex_none().gap(CARD_GAP).children(leftTabCards))
        .child(div().w(1).h(BODY_FIXED_H).flex_none().bg(c.border).opacity(0.6))
        .child(rightPanel)
      : v_flex().w_full().gap(8)
        .child(h_flex().w_full().h(UNIFIED_CARD_H).flex_none().gap(6).items_stretch().children(leftTabCards))
        .child(div().w_full().h(1).bg(c.border).opacity(0.6))
        .child(rightPanel));
}

export function planUsageBody(planUsage, ctx) {
  const {
    c, lang, width = 960,
    selectedAccount,
    summaryTab = "current",
    selected7dIndex = null,
    cycleMenuOpen = false,
    includeCache,
    logo,
    onSelectSummaryTab,
    onSelect7d,
    onToggleCycleMenu,
    onToggleManualExhausted,
    manualBusy = false,
  } = ctx;
  const s = tr(lang);
  const accounts = planUsage?.accounts ?? [];
  const account = accounts.find((a) => a.id === selectedAccount) ?? accounts[0] ?? null;
  if (!account) {
    return card(c, G.lg, G.sm).child(mutedText(s("planNoAccountsData"), c));
  }

  const pool = account.pools?.[account.defaultPool] ?? null;
  if (!pool) {
    return card(c, G.lg, G.sm).child(mutedText(s("planNoAccountsData"), c));
  }

  const windows7d = pool.windows7d ?? [];
  if (windows7d.length === 0) {
    return card(c, G.lg, G.sm).child(mutedText(s("planNoWindowsYet"), c));
  }

  const planState = resolvePlanViewState(pool, { summaryTab, selected7dIndex });

  return v_flex().w_full().gap(10)
    // Band 1 (Full Width): Hero Direct-Labeled 7d Cycles Timeline
    .child(fullWidthCyclesCard(account, pool, windows7d, planState.highlightedBarIdx, planState.defaultCurrentIdx, {
      c, lang, includeCache, width, onSelect7d,
    }))
    // Band 2 (Full Width): Unified Usage Breakdown Studio (Left 3 Stat-Tab Cards + Right Sankey)
    .child(unifiedModelFlowCard(account, pool, windows7d, planState, {
      c,
      lang,
      includeCache,
      width,
      logo,
      cycleMenuOpen,
      onSelectSummaryTab,
      onSelect7d,
      onToggleCycleMenu,
      onToggleManualExhausted,
      manualBusy,
    }));
}
