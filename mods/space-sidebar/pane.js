// Forked from Herdr Desktop v0.1.20's sheet-pane mod.
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, terminals, props, run, settings, theme, home, shared } from "herdr";
import { CODEX_PROMPTS, promptForPane } from "./prompt-title.mjs";

const LOCATION_MAX_W = 340;
const BRANCH_MAX_W = 120;
// Four 20px buttons, 2px apart: the width of the hover actions.
const ACTIONS_W = 86;

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const path = cwd.replaceAll("\\", "/");
  const h = home().replaceAll("\\", "/").replace(/\/$/, "");
  const windows = /^[a-z]:/i.test(path);
  const key = value => windows ? value.toLowerCase() : value;
  if (key(path) === key(h)) return "~";
  return key(path).startsWith(key(h) + "/") ? "~" + path.slice(h.length) : path;
}

function programInk(theme, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

export default class Pane {
  init() {
    this.hovered = false;
    this.width = 0;
    this.endWidth = 0;
  }

  location(t, p) {
    const path = folder(p.cwd);
    const branch = p.branch;
    const deepPath = path.split("/").filter(Boolean).length > 3;
    const available = this.width ? this.width / (settings().zoom || 1) * 0.45 : LOCATION_MAX_W;
    const maxWidth = Math.min(LOCATION_MAX_W, available);
    return h_flex().min_w(0).max_w(maxWidth).gap(6).items_center().overflow_hidden()
      .tooltip([p.cwd, branch].filter(Boolean).join(" · "))
      .when(Boolean(path), row => row.child(div().min_w(0).overflow_hidden().whitespace_nowrap()
        .when(deepPath, text => text.text_ellipsis_start())
        .when(!deepPath, text => text.text_ellipsis_middle())
        .text_color(t.dim).child(path)))
      .when(Boolean(path && branch), row => row.child(div().flex_none().text_color(t.dim).child("·")))
      .when(Boolean(branch), row => row.child(div().flex_none().max_w(Math.min(BRANCH_MAX_W, maxWidth * 0.4))
        .overflow_hidden().whitespace_nowrap().text_ellipsis_middle().text_color(t.muted).child(branch)));
  }

  button(t, id, icon, label, command, args) {
    return h_flex()
      .id(id)
      .size(20)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(4)
      .accessibility_label(label)
      .tooltip(label)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  render() {
    const pane = props()?.pane;
    const all = panes();
    const p = all.find(p => p.pane === pane);
    if (!p) return div();
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    // A program that sets no title leaves the terminal's address ("t16"): that isn't a name.
    const title = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || "terminal";
    const pic = icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    const terminal = p.app && p.app !== "codex" ? terminals().find(item => item.address === p.terminal) : null;
    const reading = promptForPane(p, terminal, shared(CODEX_PROMPTS) ?? {});
    const message = reading?.preview || reading?.title || "";
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(14)
      .gap(8)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .text_size(12.5)
      .on_size_change(({ width }, cx) => {
        if (width === this.width) return;
        this.width = width;
        cx.notify();
      })
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      // Left: who is here and what it is doing, then the latest message.
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane/unzoom.svg").size(12))
        .child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`)))
      .child(h_flex().id(`ph-prompt-${pane}`).flex_1().min_w(0).items_center().gap(8).overflow_hidden()
        .when(Boolean(message), row => row
          .child(div().w(1).h(12).flex_none().bg(t.dim).opacity(0.4))
          .child(div().min_w(0).flex_1().overflow_hidden().whitespace_nowrap().text_color(t.muted).child(message))))
      // Right: one slot that shows where the pane is, and its actions while
      // the pointer is over the header. The slot never narrows below the
      // actions and keeps the path's width while hovered, so the swap moves
      // nothing else.
      .child(h_flex().id(`ph-end-${pane}`).flex_none().items_center().justify_end()
        .when(Boolean(p.cwd || p.branch) || this.hovered, el => el.min_w(Math.max(ACTIONS_W, this.hovered ? this.endWidth : 0)))
        .on_size_change(({ width }) => { if (!this.hovered) this.endWidth = width / (settings().zoom || 1); })
        .when(this.hovered, el => el.gap(2)
          .child(this.button(t, `ph-r-${pane}`, "split-right", "Split right", "pane.split", { direction: "right", pane }))
          .child(this.button(t, `ph-d-${pane}`, "split-down", "Split down", "pane.split", { direction: "down", pane }))
          .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", p.zoomed ? "Show all panes" : "Zoom", "pane.zoom", { pane }))
          .child(this.button(t, `ph-x-${pane}`, "close", "Close pane", "pane.close", { pane })))
        .when(!this.hovered && Boolean(p.cwd || p.branch), el => el.child(this.location(t, p))));
  }
}
