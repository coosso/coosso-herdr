// Native GPU Vector Visual Analytics Studio for Account Plan Usage Analysis
// (Claude Code, Codex, Antigravity).
//
// 2×2 Cockpit built with GPUI `PathBuilder`, `Background.linear_gradient`, and
// `Background.pattern_slash`:
// - Top-Left:  Concentric Effort-Segmented Ring Gauge (with 80% notch & inner cache-hit ring)
//              paired with a Shared-Axis 3-Bar Bullet Comparison (Actual vs Current Mix vs Primary Benchmark).
// - Top-Right: Adaptive Gradient + Pattern-Slash Column Chart (`7d ≥80% Cycles` ⇄ `5h Windows inside 7d`)
//              with dashed capacity baseline & click-to-select cycle switching.
// - Bot-Left:  GPU Cubic-Bezier Sankey / Alluvial Flow Diagram (`Model ──▶ Thinking Effort`).
// - Bot-Right: Synchronized Single-Use Capacity + Diverging Value-Efficiency (`1.0×` centerline) Chart.
import { Background, PathBuilder, div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import {
  clockAt,
  dayKeyAt,
  dayLabel,
  formatCompact,
  formatCost,
  formatInt,
} from "./analytics.js";
import { G, H, R, T, card, mutedText } from "./ui.js";
import { sharePct } from "./viz.js";
import { effortColor, effortLabel, effortRank } from "../shared/effort.js";
import { agentColor } from "../shared/chart.js";
import { formatTooltipNumber, modelDisplayName, tr } from "../shared/i18n.js";

const RING_SIZE = 146;
const RING_CX = RING_SIZE / 2;
const RING_CY = RING_SIZE / 2;
const OUTER_R = 58;
const OUTER_W = 11;
const INNER_R = 44;
const INNER_W = 3;

const COL_CHART_H = 148;
const SANKEY_H = 176;
const MINOR_SHARE_THRESHOLD = 0.005;

const AMBER = "#d99b26";
const EST_COLOR = "#f59e0b";
const BENCH_COLOR = "#14b8a6";
const EMERALD = "#22c55e";
const CYAN = "#06b6d4";

function trueCacheHitRate(obj) {
  if (!obj) return 0;
  const totalIn = (obj.input ?? 0) + (obj.cacheRead ?? 0) + (obj.cacheWrite ?? 0);
  return totalIn > 0 ? (obj.cacheRead ?? 0) / totalIn : 0;
}

const pctCoord = (v) => `${Math.max(0, Math.min(100, v)).toFixed(3)}%`;
const tint = (hex, alpha) => `${String(hex || "#888888").slice(0, 7)}${alpha}`;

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

function tintedPill(label, color, { dot = false } = {}) {
  return h_flex().items_center().gap(5).px(7).py(2).rounded_full()
    .bg(tint(color, "1c")).border_1().border_color(tint(color, "50"))
    .when(dot, (el) => el.child(div().size(5).rounded_full().bg(color)))
    .child(div().text_size(T.label).font_semibold().text_color(color).whitespace_nowrap().child(label));
}

// ---------------------------------------------------------------------------
// GPU Vector Geometry Helpers (PathBuilder + Background)

function buildArcStrokePath(cx, cy, r, startDeg, endDeg, strokeWidth) {
  const span = endDeg - startDeg;
  if (span <= 0.3) return null;
  const steps = Math.max(3, Math.ceil(span / 4));
  const pb = PathBuilder.stroke(strokeWidth);
  for (let i = 0; i <= steps; i += 1) {
    const deg = startDeg + (span * i) / steps;
    const rad = (deg * Math.PI) / 180;
    const x = cx + r * Math.cos(rad);
    const y = cy + r * Math.sin(rad);
    if (i === 0) pb.move_to(x, y);
    else pb.line_to(x, y);
  }
  return pb.build();
}

function buildRadialTickPath(cx, cy, rInner, rOuter, deg, strokeWidth) {
  const rad = (deg * Math.PI) / 180;
  return PathBuilder.stroke(strokeWidth)
    .move_to(cx + rInner * Math.cos(rad), cy + rInner * Math.sin(rad))
    .line_to(cx + rOuter * Math.cos(rad), cy + rOuter * Math.sin(rad))
    .build();
}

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

function buildDashedHLinePath(yPct, dash = [4, 4], strokeWidth = 1.25) {
  return PathBuilder.stroke(strokeWidth)
    .dash_array(dash)
    .move_to("0%", pctCoord(yPct))
    .line_to("100%", pctCoord(yPct))
    .build();
}

function buildDashedVLinePath(xPct, dash = [3, 3], strokeWidth = 1.1) {
  return PathBuilder.stroke(strokeWidth)
    .dash_array(dash)
    .move_to(pctCoord(xPct), "0%")
    .line_to(pctCoord(xPct), "100%")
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
// Chart 1 (Top-Left): Concentric Effort-Segmented Ring Gauge + Shared-Axis Bullet Scale

function concentricRingGauge(account, win7d, ctx) {
  const { c, lang, includeCache } = ctx;
  const s = tr(lang);
  const accent = agentColor(account.harness);
  const actTok = pickTokens(win7d.actual, includeCache);
  const pctNum = win7d.exhausted
    ? 100
    : (win7d.peakPercent !== null ? win7d.peakPercent : null);
  const totalSweep = pctNum !== null ? Math.max(8, (Math.min(100, pctNum) / 100) * 360) : 360;

  const effList = (win7d.efforts ?? [])
    .map((e) => ({
      effort: e.effort,
      tok: pickTokens(e, includeCache),
      share: actTok > 0 ? pickTokens(e, includeCache) / actTok : 0,
    }))
    .filter((e) => e.tok > 0)
    .sort((a, b) => effortRank(a.effort) - effortRank(b.effort));

  const outerTrack = buildArcStrokePath(RING_CX, RING_CY, OUTER_R, -90, 270, OUTER_W);
  const innerTrack = buildArcStrokePath(RING_CX, RING_CY, INNER_R, -90, 270, INNER_W);

  // Effort-colored segments along the swept quota arc
  const gapDeg = effList.length > 1 ? 2.2 : 0;
  const usableSweep = Math.max(4, totalSweep - gapDeg * effList.length);
  const effortArcs = [];
  let cursor = -90;
  for (const e of effList) {
    const span = e.share * usableSweep;
    if (span >= 0.8) {
      const path = buildArcStrokePath(RING_CX, RING_CY, OUTER_R, cursor, cursor + span, OUTER_W);
      if (path) {
        effortArcs.push({ path, color: effortColor(e.effort), alpha: pctNum !== null ? "ff" : "bb" });
      }
    }
    cursor += span + gapDeg;
  }

  // 80% qualification threshold notch at -90 + 288 = 198 deg
  const notchBg = buildRadialTickPath(RING_CX, RING_CY, OUTER_R - 7, OUTER_R + 7, 198, 3);
  const notchFg = buildRadialTickPath(RING_CX, RING_CY, OUTER_R - 6, OUTER_R + 6, 198, 1.2);

  // Inner cache-hit telemetry arc
  const totalIn = win7d.actual.input + win7d.actual.cacheRead + win7d.actual.cacheWrite;
  const hitRate = totalIn > 0 ? win7d.actual.cacheRead / totalIn : 0;
  const cacheArc = hitRate > 0.01
    ? buildArcStrokePath(RING_CX, RING_CY, INNER_R, -90, -90 + Math.min(1, hitRate) * 359, INNER_W)
    : null;

  const pctColor = statusColor(win7d, c, accent);
  const pctStr = pctNum !== null ? `${Math.round(pctNum)}%` : s("planStatusUnmeasured");
  const hitText = formatPctRate(hitRate);
  const rsnPct = win7d.actual.output > 0 ? Math.round((win7d.actual.reasoning / win7d.actual.output) * 100) : 0;

  const ringTip = [
    `${dayLabel(dayKeyAt(win7d.startMs), { lang })} ${format7dRange(win7d)} · ${statusText(win7d, s)}`,
    `${s("planActualUsed")}: ${formatTooltipNumber(actTok, lang)} ${s("unitTokens")} (${formatInt(win7d.actual.requests)} ${s("unitRequests")})`,
    `${s("planNonCache")}: ${formatTooltipNumber(win7d.actual.nonCacheTokens, lang)} · ${s("cacheHit")} ${hitText}`,
    win7d.actual.reasoning > 0 ? `${s("planReasoningShare")}: ${rsnPct}%` : null,
    win7d.actual.cost > 0 ? `${s("planApiEquivShort")}: ${formatCost(win7d.actual.cost)}` : null,
    s("planRingLegendTip"),
  ].filter(Boolean).join("\n");

  return div().size(RING_SIZE).flex_none().relative().tooltip(ringTip)
    .when(Boolean(outerTrack), (el) => el.child(window.paint_path(outerTrack, tint(c.mutedForeground, "24")).absolute().top(0).left(0).size_full()))
    .when(Boolean(innerTrack), (el) => el.child(window.paint_path(innerTrack, tint(c.mutedForeground, "14")).absolute().top(0).left(0).size_full()))
    .children(effortArcs.map((arc) => window.paint_path(arc.path, tint(arc.color, arc.alpha)).absolute().top(0).left(0).size_full()))
    .when(Boolean(cacheArc), (el) => el.child(window.paint_path(cacheArc, tint(CYAN, "b8")).absolute().top(0).left(0).size_full()))
    .child(window.paint_path(notchBg, c.card).absolute().top(0).left(0).size_full())
    .child(window.paint_path(notchFg, tint(c.text, "aa")).absolute().top(0).left(0).size_full())
    .child(v_flex().absolute().top(0).left(0).size_full().items_center().justify_center().gap(1)
      .child(div().text_size(19).font_semibold().text_color(c.text).whitespace_nowrap()
        .child(formatCompact(actTok, lang)))
      .child(div().text_size(10.5).font_semibold().text_color(pctColor).whitespace_nowrap()
        .child(pctStr))
      .child(div().text_size(9).text_color(c.dim).whitespace_nowrap()
        .child(`${formatInt(win7d.actual.requests)}r · ${hitText}`)));
}

function bulletRow({ label, value7d, pill5h, deltaBadge = null, barFrac, solidFrac = null, colorFrom, colorTo, hatchColor = null, note, tooltip, c }) {
  const safeBar = Math.max(0, Math.min(1, barFrac ?? 0));
  const safeSolid = solidFrac !== null ? Math.max(0, Math.min(safeBar, solidFrac)) : safeBar;
  const solidPath = safeSolid > 0.005 ? buildPctRectPath(0, 0, safeSolid * 100, 100) : null;
  const hatchPath = (hatchColor && safeBar > safeSolid + 0.01)
    ? buildPctRectPath(safeSolid * 100, 0, safeBar * 100, 100)
    : null;

  return v_flex().w_full().gap(4).tooltip(tooltip)
    .child(h_flex().w_full().items_center().justify_between().gap(G.xs)
      .child(h_flex().items_center().gap(6).min_w(0)
        .child(div().size(6).flex_none().rounded_full().bg(colorTo))
        .child(div().truncate().text_size(T.label).font_medium().text_color(c.mutedForeground).child(label)))
      .child(h_flex().flex_none().items_center().gap(6)
        .child(div().text_size(T.body).font_semibold().text_color(value7d === "—" ? c.dim : c.text).child(value7d))
        .when(Boolean(deltaBadge), (el) => el.child(deltaBadge))
        .when(Boolean(pill5h), (el) => el.child(
          div().px(6).py(1).rounded_full().bg(c.canvas).border_1().border_color(c.border)
            .text_size(9.5).font_medium().text_color(c.mutedForeground).whitespace_nowrap()
            .child(pill5h),
        ))))
    .child(div().w_full().h(8).rounded_full().bg(c.muted).relative().overflow_hidden()
      .when(Boolean(solidPath), (el) => el.child(
        window.paint_path(solidPath, Background.linear_gradient(90, colorFrom, colorTo)).absolute().top(0).left(0).size_full(),
      ))
      .when(Boolean(hatchPath), (el) => el.child(
        window.paint_path(hatchPath, Background.pattern_slash(hatchColor, 1.5, 5)).absolute().top(0).left(0).size_full(),
      )))
    .when(Boolean(note), (el) => el.child(
      div().w_full().truncate().text_size(9.5).text_color(c.dim).child(note),
    ));
}

function capacityGaugeCard(account, pool, win7d, ctx) {
  const { c, lang, includeCache, width = 960, onToggleManualExhausted, manualBusy = false } = ctx;
  const s = tr(lang);
  const accent = agentColor(account.harness);
  const cal7d = pool.calibration?.["7d"] ?? {};
  const cal5h = pool.calibration?.["5h"] ?? {};
  const fh = win7d.fiveHourStats ?? {};
  const pb = win7d.primaryBenchmark ?? null;

  const actTok = pickTokens(win7d.actual, includeCache);
  const estTok = win7d.estimatedFull ? pickTokens(win7d.estimatedFull, includeCache) : null;
  const fallback7d = cal7d.calibrated ? (includeCache ? cal7d.fullTokens : cal7d.fullNonCache) : null;
  const curMix7d = estTok ?? fallback7d;
  const curMix5h = includeCache ? fh.derivedFullTokens : fh.derivedFullNonCache;
  const peak5hTok = includeCache ? (fh.peakTokens ?? 0) : (fh.peakNonCache ?? 0);

  const pb7d = pb ? (includeCache ? pb.est7dTokens : pb.est7dNonCache) : null;
  const pb5h = pb ? (includeCache ? pb.est5hTokens : pb.est5hNonCache) : null;
  const pbModelName = pb ? modelDisplayName(pb.model, lang) : "";
  const pbEffortName = pb ? effortLabel(pb.effort) : "";

  const axisMax = Math.max(1, actTok, curMix7d ?? 0, pb7d ?? 0);
  const actFrac = actTok / axisMax;
  const curMixFrac = curMix7d !== null ? curMix7d / axisMax : 0;
  const pbFrac = pb7d !== null ? pb7d / axisMax : 0;

  let deltaBadge = null;
  if (pb7d !== null && curMix7d !== null && curMix7d > 0) {
    const deltaPct = ((pb7d - curMix7d) / curMix7d) * 100;
    if (Math.abs(deltaPct) >= 0.5) {
      const sign = deltaPct > 0 ? "+" : "";
      const clr = deltaPct > 0 ? c.done : AMBER;
      deltaBadge = div().px(5).py(1).rounded_full()
        .bg(tint(clr, "1c")).border_1().border_color(tint(clr, "48"))
        .text_size(9).font_semibold().text_color(clr)
        .child(`${sign}${deltaPct.toFixed(1)}%`);
    }
  }

  const showManualToggle = Boolean(onToggleManualExhausted) && (win7d.manualExhausted || (win7d.telemetry !== "measured" && !win7d.exhausted));

  const curMix5hPill = curMix5h !== null
    ? `5h ≈ ${formatCompact(curMix5h, lang)}`
    : (cal5h.calibrated ? `5h ≈ ${formatCompact(includeCache ? cal5h.fullTokens : cal5h.fullNonCache, lang)}` : (peak5hTok > 0 ? `${s("planPeak5hShort")} ${formatCompact(peak5hTok, lang)}` : "5h —"));
  const pb5hPill = pb5h !== null ? `5h ≈ ${formatCompact(pb5h, lang)}` : "5h —";

  const curMixTip = [
    s("planEstCurrentMix"),
    s("planEstCurrentMixTip"),
    curMix7d !== null ? `7d: ${formatTooltipNumber(curMix7d, lang)} ${s("unitTokens")}` : s("planNeeds80Note"),
    curMix5h !== null ? `5h: ${formatTooltipNumber(curMix5h, lang)} ${s("unitTokens")}` : null,
  ].filter(Boolean).join("\n");

  const pbTip = pb
    ? [
      `${s("planEstPrimaryPure")} (${pbModelName} · ${pbEffortName})`,
      s("planEstPrimaryPureTip"),
      pb7d !== null ? `7d: ${formatTooltipNumber(pb7d, lang)} ${s("unitTokens")}${pb.est7dRequests ? ` (~${formatInt(pb.est7dRequests)}r)` : ""}` : s("planNeeds80Note"),
      pb5h !== null ? `5h: ${formatTooltipNumber(pb5h, lang)} ${s("unitTokens")}${pb.est5hRequests ? ` (~${formatInt(pb.est5hRequests)}r)` : ""}` : null,
      `${s("inShort")} ${formatCompact(pb.avgInputPerReq, lang)} · ${s("outShort")} ${formatCompact(pb.avgOutputPerReq, lang)} · ${s("cacheHit")} ${formatPctRate(pb.cacheHitRate)}`,
    ].join("\n")
    : s("planNeeds80Note");

  const pbProfileNote = pb
    ? s("planPrimaryShortBasis")
      .replace("{model}", pbModelName)
      .replace("{effort}", pbEffortName)
      .replace("{in}", formatCompact(pb.avgInputPerReq, lang))
      .replace("{out}", formatCompact(pb.avgOutputPerReq, lang))
      .replace("{hit}", formatPctRate(pb.cacheHitRate))
    : s("planNeeds80Short");

  const narrowCard = width < 960;

  return v_flex().flex_grow(1.18).flex_basis(0).min_w(0).rounded(R.card).bg(c.card).border_1().border_color(c.border).overflow_hidden()
    .child(div().w_full().h(2).bg(accent))
    .child(v_flex().w_full().p(14).gap(12)
      // Header
      .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.xs)
        .child(h_flex().items_center().gap(8)
          .child(div().text_size(T.card).font_semibold().text_color(c.text)
            .child(`${s("planGaugeTitle")} · ${format7dRange(win7d)}`))
          .child(tintedPill(statusText(win7d, s), statusColor(win7d, c, accent), { dot: true })))
        .child(h_flex().items_center().gap(6)
          .when(showManualToggle, (el) => el.child(
            Button.new(`ins-plan-manual-exh-${account.id}-${win7d.endMs}`)
              .h(H.compact).px(8).items_center().justify_center().rounded_full()
              .bg(win7d.manualExhausted ? tint(c.destructive, "1c") : c.secondary)
              .border_1().border_color(win7d.manualExhausted ? tint(c.destructive, "55") : c.border)
              .cursor_pointer().hover((st) => st.bg(c.subtle))
              .tooltip(win7d.manualExhausted ? s("planUnmarkExhaustedTip") : s("planMarkExhaustedTip"))
              .on_click((_ev, clickCx) => {
                if (manualBusy) return;
                onToggleManualExhausted({
                  accountId: account.id,
                  harness: account.harness,
                  poolId: pool.poolId,
                  windowKind: "7d",
                  resetsAtMs: win7d.endMs,
                  exhausted: !win7d.manualExhausted,
                }, clickCx);
              })
              .child(div().text_size(T.label).font_medium()
                .text_color(win7d.manualExhausted ? c.destructive : c.text)
                .child(win7d.manualExhausted ? s("planUnmarkExhausted") : s("planMarkExhausted"))),
          ))
          .child(mutedText(includeCache ? s("cacheIncluded") : s("cacheExcluded"), c, T.label))))
      // Ring Gauge + Shared-Axis 3-Bar Bullet Comparison
      .child((narrowCard ? v_flex() : h_flex()).w_full().gap(16).items_center()
        .child(concentricRingGauge(account, win7d, { c, lang, includeCache }))
        .child(v_flex().flex_1().min_w(0).w_full().gap(10)
          .child(bulletRow({
            label: s("planActualUsed"),
            value7d: formatCompact(actTok, lang),
            pill5h: win7d.actual.cost > 0 ? formatCost(win7d.actual.cost) : null,
            barFrac: actFrac,
            colorFrom: tint(accent, "aa"),
            colorTo: accent,
            note: `${formatInt(win7d.actual.requests)} ${s("unitRequests")} · ${s("cacheHit")} ${formatPctRate(trueCacheHitRate(win7d.actual))}`,
            tooltip: `${s("planActualUsed")}: ${formatTooltipNumber(actTok, lang)} ${s("unitTokens")}`,
            c,
          }))
          .child(bulletRow({
            label: s("planEstCurrentMix"),
            value7d: curMix7d !== null ? formatCompact(curMix7d, lang) : "—",
            pill5h: curMix5hPill,
            barFrac: curMixFrac,
            solidFrac: win7d.exhausted ? curMixFrac : Math.min(curMixFrac, actFrac),
            colorFrom: tint(win7d.exhausted ? c.destructive : EST_COLOR, "aa"),
            colorTo: win7d.exhausted ? c.destructive : EST_COLOR,
            hatchColor: win7d.exhausted ? null : EST_COLOR,
            note: win7d.exhausted ? s("planExactEqualShort") : (curMix7d !== null ? s("planCurrentMixNote") : s("planNeeds80Short")),
            tooltip: curMixTip,
            c,
          }))
          .child(bulletRow({
            label: s("planEstPrimaryPure"),
            value7d: pb7d !== null ? formatCompact(pb7d, lang) : "—",
            pill5h: pb5hPill,
            deltaBadge,
            barFrac: pbFrac,
            colorFrom: tint(BENCH_COLOR, "aa"),
            colorTo: BENCH_COLOR,
            note: pbProfileNote,
            tooltip: pbTip,
            c,
          })))));
}

// ---------------------------------------------------------------------------
// Chart 2 (Top-Right): Adaptive Vector Column Chart (`7d 周期` ⇄ `本周 5h`)

function cycleColumnChartCard(account, pool, windows7d, safeIdx, ctx) {
  const { c, lang, includeCache, chartMode, onChangeChartMode, onSelect7d } = ctx;
  const s = tr(lang);
  const win7d = windows7d[safeIdx];
  const accent = agentColor(account.harness);
  const fh = win7d.fiveHourStats ?? {};
  const fhWindows = fh.windows ?? [];

  const hasMulti7d = windows7d.length >= 2;
  const effectiveMode = chartMode === "5h" || (!hasMulti7d && fhWindows.length > 0) ? "5h" : "7d";
  const cal7d = pool.calibration?.["7d"] ?? {};
  const cal5h = pool.calibration?.["5h"] ?? {};

  const bars = [];
  let refLineVal = null;
  let refLabel = "";

  if (effectiveMode === "7d") {
    const sliceCount = Math.min(windows7d.length, 8);
    for (let i = sliceCount - 1; i >= 0; i -= 1) {
      const w = windows7d[i];
      bars.push({
        key: `7d-${i}`,
        originalIdx: i,
        selected: i === safeIdx,
        actual: pickTokens(w.actual, includeCache),
        est: w.estimatedFull ? pickTokens(w.estimatedFull, includeCache) : null,
        exhausted: w.exhausted,
        pct: w.exhausted ? 100 : w.peakPercent,
        xLabel: shortDate(w.startMs),
        clickable: true,
        tip: [
          `${dayLabel(dayKeyAt(w.startMs), { lang })} ${format7dRange(w)} · ${statusText(w, s)}${w.peakPercent !== null ? ` (${Math.round(w.peakPercent)}%)` : ""}`,
          `${s("planActualShort")}: ${formatTooltipNumber(pickTokens(w.actual, includeCache), lang)} ${s("unitTokens")} (${formatInt(w.actual.requests)}r)`,
          w.estimatedFull ? `${s("planEstCurrentMix")}: ${formatTooltipNumber(pickTokens(w.estimatedFull, includeCache), lang)}` : null,
        ].filter(Boolean).join("\n"),
      });
    }
    if (cal7d.calibrated) {
      refLineVal = includeCache ? cal7d.fullTokens : cal7d.fullNonCache;
      refLabel = `${s("planRefBaseline7d")} ${formatCompact(refLineVal, lang)}`;
    }
  } else {
    const allow5hEst = Boolean(cal7d.calibrated);
    for (let i = 0; i < fhWindows.length; i += 1) {
      const w5 = fhWindows[i];
      const act = includeCache ? w5.tokens : w5.nonCacheTokens;
      const est = allow5hEst ? (includeCache ? w5.estimatedFullTokens : w5.estimatedFullNonCache) : null;
      const d = shortDate(w5.startMs);
      const t = clockAt(w5.startMs);
      bars.push({
        key: `5h-${i}`,
        originalIdx: i,
        selected: false,
        actual: act,
        est,
        exhausted: w5.exhausted,
        pct: w5.exhausted ? 100 : w5.peakPercent,
        xLabel: `${d.slice(3)} ${t.slice(0, 2)}h`,
        clickable: false,
        tip: [
          `${dayLabel(dayKeyAt(w5.startMs), { lang })} ${t}–${clockAt(w5.endMs)}${w5.peakPercent !== null ? ` (${Math.round(w5.peakPercent)}%)` : ""}`,
          `${s("planActualShort")}: ${formatTooltipNumber(act, lang)} ${s("unitTokens")} (${formatInt(w5.requests)}r)`,
          est !== null ? `${s("planEstShort")}: ${formatTooltipNumber(est, lang)}${w5.exhausted ? ` (${s("planExactEqualShort")})` : ""}` : null,
        ].filter(Boolean).join("\n"),
      });
    }
    const derived5h = allow5hEst ? (includeCache ? fh.derivedFullTokens : fh.derivedFullNonCache) : null;
    const cal5hFull = allow5hEst && cal5h.calibrated ? (includeCache ? cal5h.fullTokens : cal5h.fullNonCache) : null;
    refLineVal = derived5h ?? cal5hFull;
    if (refLineVal) refLabel = `${s("planRefBaseline5h")} ${formatCompact(refLineVal, lang)}`;
  }

  let maxY = Math.max(1, refLineVal ?? 0);
  for (const b of bars) {
    const estCap = b.est !== null && refLineVal ? Math.min(b.est, refLineVal * 2.1) : (b.est ?? 0);
    maxY = Math.max(maxY, b.actual, estCap);
  }
  maxY *= 1.08;

  const refYPct = refLineVal ? Math.max(4, Math.min(96, (1 - refLineVal / maxY) * 100)) : null;
  const refPath = refYPct !== null ? buildDashedHLinePath(refYPct, [4, 4], 1.3) : null;
  const axisW = lang === "zh" ? 42 : 36;
  const n = bars.length;
  const stride = n <= 6 ? 1 : (n <= 12 ? 2 : 3);

  const modeBtn = (mode, label) => {
    const active = effectiveMode === mode;
    return Button.new(`ins-plan-col-mode-${account.id}-${mode}`)
      .h(22).px(8).items_center().justify_center().rounded(R.control)
      .bg(active ? c.card : c.secondary)
      .border_1().border_color(active ? c.border : c.secondary)
      .cursor_pointer()
      .on_click((_ev, clickCx) => {
        if (!active) onChangeChartMode?.(mode, clickCx);
      })
      .child(div().text_size(T.label).font_medium().text_color(active ? c.text : c.mutedForeground).child(label));
  };

  return card(c, 14, 10).flex_grow(1.0).flex_basis(0).min_w(0)
    // Header with adaptive mode switcher
    .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.xs)
      .child(h_flex().items_baseline().gap(6)
        .child(div().text_size(T.card).font_semibold().text_color(c.text)
          .child(effectiveMode === "7d" ? s("planColChart7dTitle") : s("planColChart5hTitle")))
        .child(mutedText(
          effectiveMode === "7d"
            ? `${formatInt(n)} ${s("planCyclesUnit")}`
            : s("planCyclesTriggeredShort").replace("{n}", formatInt(fh.cycleCount ?? n)),
          c,
          T.label,
        )))
      .child(h_flex().items_center().gap(6)
        .when(hasMulti7d && fhWindows.length > 0, (el) => el.child(
          h_flex().p(2).gap(2).rounded(R.control).bg(c.secondary).border_1().border_color(c.border)
            .child(modeBtn("7d", s("planTab7dCycles")))
            .child(modeBtn("5h", s("planTab5hInside"))),
        ))
        .when(Boolean(refLabel), (el) => el.child(
          div().px(6).py(1).rounded_full().bg(tint(EST_COLOR, "18")).border_1().border_color(tint(EST_COLOR, "48"))
            .text_size(9.5).font_medium().text_color(EST_COLOR).whitespace_nowrap()
            .child(refLabel),
        ))))
    // Vector Column Plot
    .when(n === 0, (el) => el.child(v_flex().w_full().h(COL_CHART_H + 22).items_center().justify_center()
      .child(mutedText(s("planNoWindowsYet"), c, T.small))))
    .when(n > 0, (el) => el.child(
      v_flex().w_full().gap(4)
        .child(h_flex().w_full().gap(G.xs).items_stretch()
          // Y axis
          .child(v_flex().w(axisW).flex_none().h(COL_CHART_H).py(2).justify_between()
            .child(div().text_size(9).text_color(c.dim).whitespace_nowrap().child(formatCompact(maxY, lang)))
            .child(div().text_size(9).text_color(c.dim).whitespace_nowrap().child(formatCompact(maxY / 2, lang)))
            .child(div().text_size(9).text_color(c.dim).whitespace_nowrap().child("0")))
          // Plot canvas
          .child(div().flex_1().min_w(0).h(COL_CHART_H).relative()
            // Gridlines
            .child(div().absolute().top(0).left(0).w_full().h(1).bg(c.border).opacity(0.35))
            .child(div().absolute().top(Math.round(COL_CHART_H / 2)).left(0).w_full().h(1).bg(c.border).opacity(0.35))
            .child(div().absolute().bottom(0).left(0).w_full().h(1).bg(c.border))
            // Columns
            .child(h_flex().absolute().top(0).left(0).size_full().gap(n > 10 ? 3 : 6).px(2)
              .children(bars.map((b) => {
                const actPct = Math.max(0, Math.min(100, (b.actual / maxY) * 100));
                const estClamped = b.est !== null ? Math.min(b.est, maxY) : 0;
                const estPct = Math.max(actPct, Math.min(100, (estClamped / maxY) * 100));
                const showHatch = !b.exhausted && b.est !== null && estPct > actPct + 2;
                const barClr = b.exhausted ? c.destructive : accent;
                const actPath = actPct > 0.5 ? buildPctRectPath(14, 100 - actPct, 86, 100) : null;
                const hatchPath = showHatch ? buildPctRectPath(14, 100 - estPct, 86, 100 - actPct) : null;
                const capLine = showHatch ? buildPctRectPath(14, 100 - estPct, 86, Math.min(100, 100 - estPct + 1.5)) : null;

                const col = div().id(`ins-plan-col-${account.id}-${b.key}`).flex_1().h_full().relative().rounded_t(4)
                  .when(b.selected, (x) => x.bg(tint(accent, "16")))
                  .when(b.clickable, (x) => x.cursor_pointer().hover((st) => st.bg(tint(accent, "1c")))
                    .on_click((_ev, clickCx) => onSelect7d?.(b.originalIdx, clickCx)))
                  .when(!b.clickable, (x) => x.hover((st) => st.bg("#ffffff0e")))
                  .tooltip(b.tip)
                  .when(Boolean(hatchPath), (x) => x.child(
                    window.paint_path(hatchPath, Background.pattern_slash(EST_COLOR, 1.4, 5)).absolute().top(0).left(0).size_full(),
                  ))
                  .when(Boolean(capLine), (x) => x.child(
                    window.paint_path(capLine, EST_COLOR).absolute().top(0).left(0).size_full(),
                  ))
                  .when(Boolean(actPath), (x) => x.child(
                    window.paint_path(actPath, Background.linear_gradient(180, barClr, tint(barClr, b.selected || !hasMulti7d ? "88" : "55"))).absolute().top(0).left(0).size_full(),
                  ))
                  .when(b.selected, (x) => x.child(
                    div().absolute().bottom(0).left("14%").w("72%").h(2).rounded_full().bg(accent),
                  ))
                  .when(b.exhausted, (x) => x.child(
                    div().absolute().top(Math.max(2, Math.round((1 - actPct / 100) * COL_CHART_H) - 8)).left(0).w_full().flex().justify_center()
                      .child(div().size(5).rounded_full().bg(c.destructive)),
                  ));
                return col;
              })))
            // Dashed reference baseline painted cleanly over columns
            .when(Boolean(refPath), (p) => p.child(
              window.paint_path(refPath, EST_COLOR).absolute().top(0).left(0).size_full(),
            ))))
        // X-axis labels
        .child(h_flex().w_full().gap(G.xs)
          .child(div().w(axisW).flex_none())
          .child(h_flex().flex_1().min_w(0).gap(n > 10 ? 3 : 6).px(2).overflow_hidden()
            .children(bars.map((b, idx) => {
              const show = idx === 0 || idx === n - 1 || idx % stride === 0;
              return div().flex_1().min_w(0).text_center().text_size(9)
                .text_color(b.selected ? c.text : c.dim)
                .when(b.selected, (x) => x.font_semibold())
                .whitespace_nowrap()
                .child(show ? b.xLabel : "");
            }))))
        // Compact legend
        .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(8).pt(2)
          .child(h_flex().items_center().gap(10)
            .child(h_flex().items_center().gap(4)
              .child(div().size(7).rounded(2).bg(accent))
              .child(mutedText(s("planActualShort"), c, T.label)))
            .child(h_flex().items_center().gap(4)
              .child(div().size(7).rounded(2).bg(tint(EST_COLOR, "30")).border_1().border_color(EST_COLOR))
              .child(mutedText(s("planHeadroomLegend"), c, T.label)))
            .child(h_flex().items_center().gap(4)
              .child(div().size(5).rounded_full().bg(c.destructive))
              .child(mutedText(s("planStatusExhausted"), c, T.label))))
          .when(effectiveMode === "7d" && hasMulti7d, (el) => el.child(
            mutedText(s("planClickBarHint"), c, 9.5),
          )))));
}

// ---------------------------------------------------------------------------
// Chart 3 (Bottom-Left): Native GPU Cubic-Bezier Sankey Flow (`Model ──▶ Effort`)

function prepareFlowData(win7d, includeCache) {
  const totalTok = pickTokens(win7d.actual, includeCache);
  const rawModels = new Map();
  const minorItems = [];
  let minorTokens = 0;

  for (const row of win7d.models ?? []) {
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

  // Allocate proportional heights with minimum readability floor, then re-normalize cleanly.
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
    ? Math.max(24, Math.floor((totalH - minGap * (nodes.length - 1)) / nodes.length))
    : labelH;
  const effStep = effH + minGap;
  const tops = nodes.map((nd) => {
    const midPx = ((nd.y0 + nd.y1) / 200) * totalH;
    return Math.max(0, Math.min(totalH - effH, midPx - effH / 2));
  });
  // Push downward to remove overlaps
  for (let i = 1; i < tops.length; i += 1) {
    if (tops[i] < tops[i - 1] + effStep) tops[i] = tops[i - 1] + effStep;
  }
  // Pull back inside bottom edge
  const last = tops.length - 1;
  if (tops[last] > totalH - effH) {
    tops[last] = Math.max(0, totalH - effH);
    for (let i = last - 1; i >= 0; i -= 1) {
      if (tops[i] > tops[i + 1] - effStep) tops[i] = Math.max(0, tops[i + 1] - effStep);
    }
  }
  return tops.map((y) => Math.round(y));
}

function sankeyFlowCard(win7d, ctx) {
  const { c, lang, includeCache, logo } = ctx;
  const s = tr(lang);
  const { keptModels, effortNodes, links, keptTotal, totalTok, minorItems, minorTokens } = prepareFlowData(win7d, includeCache);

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
  const leftLabelTops = solveLabelPositions(leftNodes, SANKEY_H);
  const rightLabelTops = solveLabelPositions(rightNodes, SANKEY_H);

  const leftByKey = new Map(leftNodes.map((n) => [n.key, n]));
  const rightByKey = new Map(rightNodes.map((n) => [n.key, n]));

  // Sort links consistently (left order then right order) to minimize crossings!
  const leftOrder = new Map(leftNodes.map((n, i) => [n.key, i]));
  const rightOrder = new Map(rightNodes.map((n, i) => [n.key, i]));
  const orderedLinks = [...links].sort(
    (a, b) => (leftOrder.get(a.model) - leftOrder.get(b.model)) || (rightOrder.get(a.effort) - rightOrder.get(b.effort)),
  );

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
    const path = buildSankeyRibbonPath(4, yL0, yL1, 96, yR0, yR1);
    const clr = effortColor(lk.effort);
    ribbonPaths.push({ path, color: clr });
  }

  const leftNodeRects = leftNodes.map((ln) => ({
    path: buildPctRectPath(0, ln.y0, 4, ln.y1),
    color: c.mutedForeground,
  }));
  const rightNodeRects = rightNodes.map((rn) => ({
    path: buildPctRectPath(96, rn.y0, 100, rn.y1),
    color: effortColor(rn.key),
  }));

  const minorShare = totalTok > 0 ? minorTokens / totalTok : 0;
  const minorTip = minorItems.length > 0
    ? minorItems.map((it) => {
      const name = it.effort ? `${modelDisplayName(it.model, lang)} · ${effortLabel(it.effort)}` : modelDisplayName(it.model, lang);
      return `${name}: ${formatTooltipNumber(it.tokens, lang)} (${sharePct(it.share)})`;
    }).join("\n")
    : "";
  const minorNames = [...new Set(minorItems.map((it) => (
    it.effort === "unspecified" ? s("planMinorUnlabelled") : modelDisplayName(it.model, lang)
  )))].slice(0, 2).join(" / ");

  return card(c, 14, 10).flex_1().min_w(0)
    .child(h_flex().w_full().items_baseline().justify_between().gap(G.xs)
      .child(div().text_size(T.card).font_semibold().text_color(c.text).child(s("planSankeyTitle")))
      .child(mutedText(s("planSankeySub"), c, T.label)))
    .when(leftNodes.length === 0, (el) => el.child(v_flex().w_full().h(SANKEY_H).items_center().justify_center()
      .child(mutedText(s("noModelUsageWindow"), c, T.small))))
    .when(leftNodes.length > 0, (el) => el.child(
      h_flex().w_full().h(SANKEY_H).gap(8).items_stretch()
        // Left: Model labels aligned to each node's actual vertical center
        .child(div().w(136).flex_none().h_full().relative()
          .children(leftNodes.map((ln, idx) => {
            const m = ln.data;
            const icon = logo?.(m.model);
            const tip = [
              `${modelDisplayName(m.model, lang)} · ${sharePct(m.share)}`,
              `${formatTooltipNumber(m.keptTokens, lang)} ${s("unitTokens")} (${formatInt(m.requests)} ${s("unitRequests")})`,
              `${s("cacheHit")} ${formatPctRate(trueCacheHitRate(m))}`,
            ].join("\n");
            return v_flex().absolute().top(leftLabelTops[idx]).left(0).w_full()
              .gap(1).px(6).py(2).rounded(R.control).hover((st) => st.bg(c.subtle)).tooltip(tip)
              .child(h_flex().w_full().items_center().gap(5)
                .when(Boolean(icon), (x) => x.child(icon))
                .child(div().min_w(0).truncate().text_size(T.small).font_semibold().text_color(c.text)
                  .child(modelDisplayName(m.model, lang))))
              .child(h_flex().items_baseline().gap(6)
                .child(div().text_size(T.label).font_semibold().text_color(c.mutedForeground).child(formatCompact(m.keptTokens, lang)))
                .child(mutedText(sharePct(m.share), c, 9.5)));
          })))
        // Center: GPU Cubic-Bezier Flow Ribbons
        .child(div().flex_1().min_w(80).h_full().relative()
          .children(ribbonPaths.map((rb) => window.paint_path(
            rb.path,
            Background.linear_gradient(90, tint(rb.color, "30"), tint(rb.color, "78")),
          ).absolute().top(0).left(0).size_full()))
          .children(leftNodeRects.filter((r) => r.path).map((r) => window.paint_path(
            r.path,
            tint(r.color, "aa"),
          ).absolute().top(0).left(0).size_full()))
          .children(rightNodeRects.filter((r) => r.path).map((r) => window.paint_path(
            r.path,
            r.color,
          ).absolute().top(0).left(0).size_full())))
        // Right: Effort labels aligned to each node's actual vertical center
        .child(div().w(122).flex_none().h_full().relative()
          .children(rightNodes.map((rn, idx) => {
            const e = rn.data;
            const effClr = effortColor(e.effort);
            const rsnPct = e.output > 0 ? Math.round((e.reasoning / e.output) * 100) : 0;
            const tip = [
              `${effortLabel(e.effort)} · ${sharePct(e.share)}`,
              `${formatTooltipNumber(e.tokens, lang)} ${s("unitTokens")} (${formatInt(e.requests)} ${s("unitRequests")})`,
              `${s("cacheHit")} ${formatPctRate(trueCacheHitRate(e))}${e.reasoning > 0 ? ` · ${s("planReasoningShare")} ${rsnPct}%` : ""}`,
            ].join("\n");
            return v_flex().absolute().top(rightLabelTops[idx]).left(0).w_full()
              .gap(1).px(6).py(2).rounded(R.control).hover((st) => st.bg(c.subtle)).tooltip(tip)
              .child(h_flex().w_full().items_center().justify_between().gap(4)
                .child(h_flex().items_center().gap(4)
                  .child(div().size(6).rounded_full().bg(effClr))
                  .child(div().text_size(T.small).font_semibold().text_color(c.text).child(effortLabel(e.effort))))
                .child(mutedText(sharePct(e.share), c, 9.5)))
              .child(div().text_size(T.label).font_semibold().text_color(c.mutedForeground)
                .child(formatCompact(e.tokens, lang)));
          }))),
    ))
    .when(minorTokens > 0, (el) => el.child(
      div().w_full().pt(4).border_t(1).border_color(c.border).tooltip(minorTip)
        .child(mutedText(
          s("planMinorFooter")
            .replace("{names}", minorNames || s("otherModel"))
            .replace("{tokens}", formatCompact(minorTokens, lang))
            .replace("{share}", sharePct(minorShare)),
          c,
          9.5,
        )),
    ));
}

// ---------------------------------------------------------------------------
// Chart 4 (Bottom-Right): Synchronized Single-Use Capacity + Diverging Value-Efficiency Chart

function efficiencyDivergingCard(win7d, ctx) {
  const { c, lang, includeCache, logo } = ctx;
  const s = tr(lang);

  const qualified = (win7d.models ?? [])
    .filter((m) => m.eligible && m.effort !== "unspecified")
    .map((m) => ({
      ...m,
      est7dTok: m.est7d ? pickTokens(m.est7d, includeCache) : null,
      est5hTok: m.est5h ? pickTokens(m.est5h, includeCache) : null,
      ratio: includeCache ? m.valueRatio : m.valueRatioNonCache,
    }))
    .sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0) || (b.est7dTok ?? 0) - (a.est7dTok ?? 0))
    .slice(0, 6);

  const hasEstimates = qualified.some((r) => r.est7dTok !== null && r.est7dTok > 0);
  const curMixRefTok = win7d.estimatedFull ? pickTokens(win7d.estimatedFull, includeCache) : null;
  let maxCap = Math.max(1, curMixRefTok ?? 0);
  let maxDev = 0.25;
  for (const r of qualified) {
    if (r.est7dTok) maxCap = Math.max(maxCap, r.est7dTok);
    if (Number.isFinite(r.ratio) && r.ratio > 0) {
      maxDev = Math.max(maxDev, Math.abs(r.ratio - 1));
    }
  }
  const refCapPct = curMixRefTok && hasEstimates ? Math.max(4, Math.min(96, (curMixRefTok / maxCap) * 100)) : null;
  const refVLine = refCapPct !== null ? buildDashedVLinePath(refCapPct, [3, 3], 1.1) : null;

  return card(c, 14, 10).flex_1().min_w(0)
    .child(h_flex().w_full().flex_wrap().items_baseline().justify_between().gap(G.xs)
      .child(div().text_size(T.card).font_semibold().text_color(c.text).child(s("planEffChartTitle")))
      .child(mutedText(s("planEffChartSub"), c, T.label)))
    .when(qualified.length === 0, (el) => el.child(v_flex().w_full().h(SANKEY_H).items_center().justify_center()
      .child(mutedText(s("planInsufficientModelData"), c, T.small))))
    .when(qualified.length > 0, (el) => el.child(
      v_flex().w_full().gap(6)
        // Column headers
        .child(h_flex().w_full().items_center().gap(8).pb(3).border_b(1).border_color(c.border)
          .child(div().w(140).flex_none().text_size(9.5).text_color(c.dim).child(s("planColModelEffort")))
          .child(div().flex_1().min_w(0).text_size(9.5).text_color(c.dim)
            .child(hasEstimates ? s("planColPureCapacity") : s("planNeeds80Short")))
          .child(div().w(118).flex_none().text_center().text_size(9.5).text_color(c.dim).child(s("planColValueAxis"))))
        // Rows with synchronized capacity + diverging efficiency bars
        .child(v_flex().w_full().gap(7)
          .children(qualified.map((r) => {
            const effClr = effortColor(r.effort);
            const capFrac = hasEstimates && r.est7dTok ? Math.max(0.05, Math.min(1, r.est7dTok / maxCap)) : 0;
            const capBarPath = capFrac > 0 ? buildPctRectPath(0, 14, capFrac * 100, 86) : null;

            const ratio = Number.isFinite(r.ratio) && r.ratio > 0 ? r.ratio : 1;
            const diff = ratio - 1;
            const divSpan = Math.min(48, (Math.abs(diff) / maxDev) * 46);
            const divColor = diff >= 0.02 ? EMERALD : (diff <= -0.02 ? EST_COLOR : c.mutedForeground);
            const divPath = divSpan >= 1
              ? (diff >= 0
                ? buildPctRectPath(50, 20, 50 + divSpan, 80)
                : buildPctRectPath(50 - divSpan, 20, 50, 80))
              : null;

            const rsnPct = r.output > 0 ? Math.round((r.reasoning / r.output) * 100) : 0;
            const icon = logo?.(r.model);
            const tip = [
              `${modelDisplayName(r.model, lang)} · ${effortLabel(r.effort)} (${formatInt(r.requests)} ${s("unitRequests")})`,
              r.est7dTok ? `${s("planSingleUseShort")} 7d: ${formatTooltipNumber(r.est7dTok, lang)} (~${formatInt(r.est7d.requests)}r)` : s("planNeeds80Note"),
              r.est5hTok ? `${s("planSingleUseShort")} 5h: ${formatTooltipNumber(r.est5hTok, lang)} (~${formatInt(r.est5h.requests)}r)` : null,
              `${s("planColValue")}: ${formatRatio(ratio)} (${s("planValueRatioTip")})`,
              `${s("cacheHit")} ${formatPctRate(trueCacheHitRate(r))}${r.reasoning > 0 ? ` · ${s("planReasoningShare")} ${rsnPct}%` : ""}`,
            ].filter(Boolean).join("\n");

            return h_flex().w_full().items_center().gap(8).py(3).px(4).rounded(R.control)
              .hover((st) => st.bg(c.subtle)).tooltip(tip)
              // Model + Effort identity
              .child(v_flex().w(140).flex_none().min_w(0).gap(2)
                .child(h_flex().w_full().items_center().gap(4)
                  .when(Boolean(icon), (x) => x.child(icon))
                  .child(div().min_w(0).truncate().text_size(T.label).font_semibold().text_color(c.text)
                    .child(modelDisplayName(r.model, lang))))
                .child(h_flex().items_center().gap(4)
                  .child(div().size(5).rounded_full().bg(effClr))
                  .child(div().text_size(9.5).font_medium().text_color(c.mutedForeground).child(effortLabel(r.effort)))
                  .child(mutedText(`· ${formatCompact(pickTokens(r, includeCache), lang)}`, c, 9))))
              // Single-use capacity bar + dashed 1.0x reference line
              .child(v_flex().flex_1().min_w(0).gap(2)
                .child(div().w_full().h(12).rounded(3).bg(c.muted).relative().overflow_hidden()
                  .when(Boolean(capBarPath), (el) => el.child(
                    window.paint_path(capBarPath, Background.linear_gradient(90, tint(effClr, "80"), effClr)).absolute().top(0).left(0).size_full(),
                  ))
                  .when(Boolean(refVLine), (el) => el.child(
                    window.paint_path(refVLine, tint(c.text, "88")).absolute().top(0).left(0).size_full(),
                  )))
                .child(div().w_full().truncate().text_size(9.5).text_color(hasEstimates ? c.mutedForeground : c.dim)
                  .child(r.est7dTok !== null
                    ? `7d ${formatCompact(r.est7dTok, lang)}${r.est5hTok !== null ? ` · 5h ${formatCompact(r.est5hTok, lang)}` : ""}`
                    : "—")))
              // Diverging efficiency bar around 1.0x center axis + numeric pill
              .child(h_flex().w(118).flex_none().items_center().gap(6)
                .child(div().flex_1().h(14).rounded(3).bg(c.canvas).border_1().border_color(c.border).relative().overflow_hidden()
                  .child(div().absolute().top(0).left("50%").w(1).h_full().bg(c.mutedForeground).opacity(0.45))
                  .when(Boolean(divPath), (el) => el.child(
                    window.paint_path(divPath, divColor).absolute().top(0).left(0).size_full(),
                  )))
                .child(div().w(40).flex_none().text_right().text_size(T.label).font_semibold().text_color(divColor)
                  .child(formatRatio(ratio))));
          }))),
    ));
}

export function planUsageBody(planUsage, ctx) {
  const {
    c, lang, width = 960,
    selectedAccount,
    selected7dIndex = 0,
    chartMode = null,
    includeCache,
    logo,
    onSelect7d,
    onChangeChartMode,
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
  const safeIdx = Math.max(0, Math.min(Math.max(0, windows7d.length - 1), selected7dIndex));
  const win7d = windows7d[safeIdx] ?? null;
  if (!win7d) {
    return card(c, G.lg, G.sm).child(mutedText(s("planNoWindowsYet"), c));
  }

  const stacked = width < 860;

  return v_flex().w_full().gap(G.md)
    // Row 1: Concentric Ring Gauge + Bullet Compare  |  Adaptive 7d/5h Vector Column Chart
    .child((stacked ? v_flex() : h_flex()).w_full().gap(G.md).items_stretch()
      .child(capacityGaugeCard(account, pool, win7d, {
        c, lang, includeCache, width, onToggleManualExhausted, manualBusy,
      }))
      .child(cycleColumnChartCard(account, pool, windows7d, safeIdx, {
        c, lang, includeCache, chartMode, onChangeChartMode, onSelect7d,
      })))
    // Row 2: GPU Cubic-Bezier Sankey Flow  |  Capacity + Diverging Value-Efficiency Chart
    .child((stacked ? v_flex() : h_flex()).w_full().gap(G.md).items_stretch()
      .child(sankeyFlowCard(win7d, { c, lang, includeCache, logo }))
      .child(efficiencyDivergingCard(win7d, { c, lang, includeCache, logo })));
}
