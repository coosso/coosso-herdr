// The bar for the current tab's agent: its icon, as tall as the two lines
// beside it, then per group of limits a two-line block, the 5-hour window on
// top and the week below. A line is the share used, a long bar with the
// time-passed tick (the hover panel's own `usageBar`), and the time to reset
// ("2h 15m", "3d 4h"). Antigravity has two groups (its own models, then the
// others), side by side. With no agent in the tab, only one empty block.
import { div } from "gpui-kit";
import { Popover, h_flex, v_flex } from "gpui-base";
import { levelColor, providerIcon, usageBar } from "./kit.js";

const TEXT = 10;
const LINE = 11;
const LINE_GAP = 2;
const BLOCK_H = LINE * 2 + LINE_GAP;
const ICON = BLOCK_H - 4;
const PCT_W = 26;
const BAR_W = 60;
const TIME_W = 38;
const BLOCK_GAP = 14;

const text = (s, w, color) => div().w(w).flex_none().flex().justify_end().whitespace_nowrap()
  .text_size(TEXT).line_height(`${LINE}px`).text_color(color).child(s);

function line(h, t) {
  const pct = h.percent == null ? "" : `${h.percent}%`;
  return h_flex().h(LINE).gap(5).items_center().flex_none()
    .child(text(pct, PCT_W, levelColor(h.level, t)))
    .child(usageBar(BAR_W, h.fill, h.tick ?? null, levelColor(h.level, t), t))
    .child(text(h.left, TIME_W, t.muted));
}

const block = (g, t) => v_flex().h(BLOCK_H).gap(LINE_GAP).justify_center().flex_none()
  .when(g.five != null, (e) => e.child(line(g.five, t)))
  .when(g.week != null, (e) => e.child(line(g.week, t)));

const EMPTY_LINE = { fill: 0, level: "ok", left: "", percent: null, tick: null };
const EMPTY = { five: EMPTY_LINE, week: EMPTY_LINE };

function content(m, t) {
  return h_flex().gap(8).items_center().flex_none()
    .when(Boolean(m?.icon), (e) => e.child(h_flex().size(BLOCK_H).items_center().justify_center().flex_none()
      .child(providerIcon(m.providerId, m.icon, t.foreground).size(ICON))))
    .child(h_flex().gap(BLOCK_GAP).items_center().flex_none().children((m?.rows ?? [EMPTY]).map((g) => block(g, t))));
}

const ANCHOR = { left: "bottom_left", center: "bottom_center", right: "bottom_right" };
const EDGE_DIVIDER_H = 16;

export function focusBar({ model, border, align = "left", open, panel, onResize, onOpenChange }, t) {
  const trigger = h_flex().id("ul-content").items_center().flex_none().cursor_pointer().child(content(model, t));
  const inner = h_flex().flex_1().min_w(0).h_full().px(12).items_center()
    .when(align === "left", (e) => e.justify_start())
    .when(align === "center", (e) => e.justify_center())
    .when(align === "right", (e) => e.justify_end())
    .child(Popover.new("ul-panel").anchor(ANCHOR[align] ?? "bottom_left").open(open).on_open_change(onOpenChange)
      .trigger(trigger)
      .content(panel));
  return h_flex().id("root").size_full().items_center().overflow_hidden()
    .bg(t.chrome).when(border !== false, (e) => e.border_t(1).border_color(t.border)).text_color(t.muted)
    .on_size_change(onResize)
    .child(div().w(1).h(EDGE_DIVIDER_H).bg(t.border).flex_none())
    .child(inner);
}
