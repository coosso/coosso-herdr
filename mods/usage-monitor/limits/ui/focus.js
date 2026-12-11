// The bar for the current tab's agent: its icon, as tall as the two lines
// beside it, then per group of limits a two-line block, the 5-hour window on
// top and the week below. Beside it sits a compact Model Usage indicator
// (today's tokens above, all-time tokens below) matching the same two-line rhythm.
import { div, svg } from "gpui-kit";
import { HoverCard, h_flex, v_flex } from "gpui-base";
import { levelColor, modIcon, providerIcon, usageBar } from "./kit.js";
import { PANEL } from "../lib/view.js";
import { localizeLimitStatus, tr } from "../../shared/i18n.js";

const TEXT = 10;
const LINE = 11;
const LINE_GAP = 2;
const BLOCK_H = LINE * 2 + LINE_GAP;
const ICON = BLOCK_H - 4;
const STATS_ICON = ICON;
const PCT_W = 26;
const BAR_W = 60;
const TIME_W = 38;
const BLOCK_GAP = 14;
const OPEN_DELAY_MS = 60;
const CLOSE_DELAY_MS = 180;

const text = (s, w, color) => div().w(w).flex_none().flex().justify_end().whitespace_nowrap()
  .text_size(TEXT).line_height(`${LINE}px`).text_color(color).child(s);

// One quota line: percent, bar with pace tick, time to reset. Shared with the
// account flyout cards so both draw a limit the same way.
export const QUOTA_LINE_H = LINE;
export const QUOTA_LINE_GAP = LINE_GAP;

export function quotaLine({ pct, fill, tick, level, left }, t, barW = BAR_W) {
  return h_flex().h(LINE).gap(5).items_center().flex_none()
    .child(text(pct ?? "", PCT_W, levelColor(level, t)))
    .child(usageBar(barW, fill ?? 0, tick ?? null, levelColor(level, t), t))
    .child(text(left ?? "", TIME_W, t.muted));
}

const line = (h, t) => quotaLine({ ...h, pct: h.percent == null ? "" : `${h.percent}%` }, t);

const block = (g, t) => v_flex().h(BLOCK_H).gap(LINE_GAP).justify_center().flex_none()
  .when(g.five != null, (e) => e.child(line(g.five, t)))
  .when(g.week != null, (e) => e.child(line(g.week, t)));

function providerItem(m, t, lang) {
  return h_flex().gap(8).items_center().flex_none()
    .when(Boolean(m?.icon), (e) => e.child(h_flex().size(BLOCK_H).items_center().justify_center().flex_none()
      .when(m.kind === "api-plan", (icon) => icon.tooltip(m.name))
      .when(m.kind !== "api-plan" && Boolean(m.accountLabel), (icon) => icon.tooltip(`${m.name} · ${m.accountLabel}`))
      .child(providerIcon(m.providerId, m.icon, t.foreground).size(ICON))))
    .when(m?.kind === "spend", (e) => e.child(v_flex().h(BLOCK_H).gap(LINE_GAP).justify_center().items_end().flex_none()
      .child(usageValue(m.spend?.today ?? "", t.muted, { bold: false }))
      .child(usageValue(m.spend?.week ?? "", t.muted, { bold: true }))))
    .when(m?.kind === "balance", (e) => e.child(v_flex().h(BLOCK_H).gap(LINE_GAP).justify_center().items_start().flex_none()
      .tooltip(m.status ? localizeLimitStatus(m.status, lang) : tr(lang)(m.valueLabel ?? "accountBalance"))
      .child(usageValue(m.name, t.muted))
      .child(usageValue(m.balance ?? "—", t.foreground, { bold: true }))))
    .when(m?.kind === "api-plan", (e) => e.child(v_flex().h(BLOCK_H).gap(LINE_GAP).justify_center().flex_none()
      .when(m.status != null, (col) => col.tooltip(localizeLimitStatus(m.status, lang)))
      .when(m.windows.length === 0, (col) => col.child(usageValue("—", t.muted)))
      .children(m.windows.map((w) => h_flex().gap(5).items_center().child(text(w.label, 25, t.muted)).child(line(w, t))))))
    .when(m?.kind !== "spend" && m?.kind !== "balance" && m?.kind !== "api-plan", (e) => e.child(h_flex().gap(BLOCK_GAP).items_center().flex_none()
      .children((m.rows ?? []).map((g) => block(g, t)))));
}

function agentContent(models, onHoverSection, t, lang) {
  const row = h_flex().id("ul-hover-limits").gap(12).items_center().flex_none()
    .when(Boolean(onHoverSection), (e) => e.on_hover((on, cx) => { if (on) onHoverSection(PANEL.LIMITS, cx); }));
  models.forEach((m, i) => {
    if (i > 0) row.child(div().w(1).h(EDGE_DIVIDER_H).bg(t.border).flex_none());
    row.child(providerItem(m, t, lang));
  });
  return row;
}

function usageValue(value, color, { bold = false } = {}) {
  return div().h(LINE).flex().items_center().justify_end().whitespace_nowrap()
    .text_size(TEXT).line_height(`${LINE}px`)
    .when(bold, (e) => e.font_bold())
    .when(!bold, (e) => e.font_light())
    .text_color(color).child(value);
}

function statsSummary(usage, onHoverSection, t) {
  if (!usage) return null;
  return h_flex().id("ul-hover-stats").gap(6).items_center().flex_none()
    .when(Boolean(onHoverSection), (e) => e.on_hover((on, cx) => { if (on) onHoverSection(PANEL.STATS, cx); }))
    .child(h_flex().size(BLOCK_H).items_center().justify_center().flex_none()
      .child(svg(modIcon("stats")).size(STATS_ICON).text_color(t.muted)))
    .child(v_flex().h(BLOCK_H).gap(LINE_GAP).justify_center().items_end().flex_none()
      .child(usageValue(usage.todayText, t.muted, { bold: false }))
      .child(usageValue(usage.totalText, t.muted, { bold: true })));
}

// Keep the horizontal edge pinned when a side-by-side account flyout opens:
// left/center popovers expand rightward from bottom_left; right expands left.
const ANCHOR = { left: "bottom_left", center: "bottom_left", right: "bottom_right" };
const EDGE_DIVIDER_H = 16;

export function focusBar({ model, models, stats, border, align = "left", lang = "en", panel, onResize, onHoverSection, onOpenStats }, t) {
  const items = Array.isArray(models) ? models : (model ? [model] : []);
  const usageEl = statsSummary(stats, onHoverSection, t);
  // The whole strip is one target: a click anywhere opens the Usage Monitor tab.
  const trigger = h_flex().id("ul-content").gap(12).items_center().flex_none().cursor_pointer()
    .when(Boolean(onOpenStats), (e) => e.on_click((_e, cx) => onOpenStats(cx)))
    .when(items.length > 0, (e) => e.child(agentContent(items, onHoverSection, t, lang)))
    .when(items.length > 0 && Boolean(usageEl), (e) => e.child(div().w(1).h(EDGE_DIVIDER_H).bg(t.border).flex_none()))
    .when(Boolean(usageEl), (e) => e.child(usageEl));
  const inner = h_flex().flex_1().min_w(0).h_full().px(12).items_center()
    .when(align === "left", (e) => e.justify_start())
    .when(align === "center", (e) => e.justify_center())
    .when(align === "right", (e) => e.justify_end())
    .child(HoverCard.new("ul-panel").anchor(ANCHOR[align] ?? "bottom_left")
      .open_delay(OPEN_DELAY_MS).close_delay(CLOSE_DELAY_MS)
      .trigger(trigger)
      .content(panel));
  return h_flex().id("root").size_full().items_center().overflow_hidden()
    .bg(t.chrome).when(border !== false, (e) => e.border_t(1).border_color(t.border)).text_color(t.muted)
    .on_size_change(onResize)
    .child(div().w(1).h(EDGE_DIVIDER_H).bg(t.border).flex_none())
    .child(inner);
}
