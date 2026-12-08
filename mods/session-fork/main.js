import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, focused, notify, panes, props, run, spaces, theme, window } from "herdr";
import { FORK_AGENTS, forkTarget } from "./fork-target.mjs";
import { runFork } from "./node.js";

function icon(name) {
  return svg("mods/workspace-chrome/" + name + ".svg").size(14).flex_none();
}

export default class SessionFork extends View {
  init(_options, cx) {
    const options = props() ?? {};
    this.overlay = options.overlay;
    this.target = options.target;
    this.at = 0;
    if (checking()) return;
    if (this.target) {
      this.focus = cx.focus_handle();
      this.focus.focus();
    } else {
      const active = focused();
      this.fork(active && this.source({ id: active.tab, space: active.space }), cx);
    }
  }

  source({ id, space }) {
    const target = forkTarget(id, panes());
    const agent = target && Object.hasOwn(FORK_AGENTS, target.app) ? FORK_AGENTS[target.app] : null;
    const remote = Boolean(spaces().find(item => item.id === space)?.machine);
    const unsupported = window()?.platform === "windows" && ["codex", "antigravity"].includes(target?.app);
    const unavailable = remote ? "Fork is available for local tabs."
      : unsupported ? "Session lookup for this agent is unavailable on Windows."
        : !agent ? "This tab has no agent with a supported fork command." : null;
    return { agent, unavailable, request: { space, tab: id, terminal: target?.terminal, app: target?.app } };
  }

  fork(source, cx) {
    if (this.forking) return;
    if (!source || source.unavailable) {
      closeOverlay(this.overlay);
      notify({ title: "Couldn’t fork conversation", body: source?.unavailable ?? "Select a tab with an agent first.", level: "error" });
      return;
    }
    this.forking = true;
    cx.spawn(async () => {
      try {
        await runFork(source.request);
        closeOverlay(this.overlay);
      } catch (error) {
        closeOverlay(this.overlay);
        notify({ title: "Couldn’t fork conversation", body: error.message, level: "error" });
      }
    });
  }

  items() {
    const { id, space } = this.target;
    const source = this.source(this.target);
    const command = (label, icon, name, args) => ({ label, icon, action: () => {
      closeOverlay(this.overlay);
      run(name, args);
    } });
    return [
      command("Rename", "square-pen", "tab.rename", { id }),
      command("New tab", "plus", "tab.new", { space }),
      {
        label: this.forking ? "Forking conversation…" : "Fork conversation",
        icon: this.forking ? "spinner" : "git-branch",
        hint: source.agent,
        tooltip: source.unavailable,
        action: this.forking || source.unavailable ? null : cx => this.fork(source, cx),
      },
      { ...command("Close", "x", "tab.close", { id }), separated: true },
    ];
  }

  render() {
    const t = theme();
    if (!this.target) {
      return h_flex().min_h(46).px(14).gap(9).items_center().text_size(12.8).text_color(t.muted)
        .child(icon("spinner").spin(900)).child("Forking conversation…");
    }
    const items = this.items();
    return v_flex().id("session-fork-menu").track_focus(this.focus).w_full().p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(this.overlay);
        else if (e.key === "up" || e.key === "down") {
          this.at = (this.at + (e.key === "down" ? 1 : items.length - 1)) % items.length;
        } else if (e.key === "enter") items[this.at]?.action?.(cx);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(items.map((item, index) => {
        const row = h_flex().id("session-fork-item-" + index).h(31).px(8).gap(9).rounded(7).items_center()
          .text_color(item.action ? t.foreground : t.dim)
          .when(index === this.at, el => el.bg(t.selected))
          .when(Boolean(item.action), el => el.hover(s => s.bg(t.hover)).cursor_pointer())
          .when(Boolean(item.tooltip), el => el.tooltip(item.tooltip))
          .on_click((_e, cx) => {
            this.at = index;
            item.action?.(cx);
            cx.notify();
          })
          .child(icon(item.icon).text_color(t.muted).when(item.icon === "spinner", el => el.spin(900)))
          .child(div().flex_1().truncate().child(item.label))
          .when(Boolean(item.hint), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(item.hint)));
        return item.separated ? v_flex().child(div().mx(7).my(4).h(1).bg(t.border)).child(row) : row;
      }));
  }
}
