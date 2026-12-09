import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, focused, notify, openOverlay, panes, props, run, shared, spaces, theme, window } from "herdr";
import { FORK_AGENTS, READY_STATES, forkTarget } from "./fork-target.mjs";
import { runFork } from "./node.js";

const inFlight = new Map();
const IN_FLIGHT_TTL = 30000;

function isForkInFlight(terminal) {
  if (!terminal) return false;
  const startedAt = inFlight.get(terminal);
  if (!startedAt) return false;
  if (Date.now() - startedAt > IN_FLIGHT_TTL) {
    inFlight.delete(terminal);
    return false;
  }
  return true;
}

function icon(name) {
  return svg("mods/workspace-chrome/" + name + ".svg").size(14).flex_none();
}

function launchFork(target, send = false) {
  openOverlay({
    mod: "session-fork",
    kind: "window",
    frame: "none",
    props: { run: { target, send } },
  });
}

export default class SessionFork extends View {
  init(_options, cx) {
    const options = props() ?? {};
    this.overlay = options.overlay;
    this.target = options.target;
    this.run = options.run;
    this.at = 0;
    this.inFlightTerminal = null;
    if (checking()) return;
    if (this.target) {
      this.focus = cx.focus_handle();
      this.focus.focus();
      return;
    }
    if (this.run) {
      const active = focused();
      const target = this.run.target ?? (active && { id: active.tab, space: active.space });
      this.execute(target && this.source(target), Boolean(this.run.send), cx);
      return;
    }
    // Hand off from mod-session-fork immediately so repeating the shortcut never
    // toggles an in-flight run, and run inside a focusless window overlay.
    const active = focused();
    launchFork(active && { id: active.tab, space: active.space }, false);
    closeOverlay(this.overlay);
  }

  close() {
    if (this.inFlightTerminal) {
      inFlight.delete(this.inFlightTerminal);
      this.inFlightTerminal = null;
    }
  }

  source({ id, space }) {
    const target = forkTarget(id, panes());
    const agent = target && Object.hasOwn(FORK_AGENTS, target.app) ? FORK_AGENTS[target.app] : null;
    const spaceInfo = spaces().find(item => item.id === space);
    const tabInfo = spaceInfo?.tabs?.find(item => item.id === id);
    const remote = Boolean(spaceInfo?.machine);
    const unsupported = window()?.platform === "windows" && ["codex", "antigravity"].includes(target?.app);
    const busy = Boolean(target?.status && !READY_STATES.includes(target.status));
    const activeFork = isForkInFlight(target?.terminal);
    const unavailable = remote ? "Fork is available for local tabs."
      : unsupported ? "Session lookup for this agent is unavailable on Windows."
        : !agent ? "This tab has no agent with a supported fork command."
          : busy ? "Wait for the agent to finish its turn, then fork."
            : activeFork ? "A fork is already starting for this tab." : null;
    const name = tabInfo?.named && tabInfo.name ? tabInfo.name : undefined;
    const codexPrompt = target?.app === "codex" && target.terminal
      ? shared("space-sidebar.codex-prompts")?.[target.terminal]
      : null;
    const prompt = codexPrompt?.title && Number.isFinite(codexPrompt.at)
      ? JSON.stringify({ app: "codex", ...codexPrompt })
      : undefined;
    return {
      agent,
      activeFork,
      unavailable,
      request: {
        space,
        tab: id,
        terminal: target?.terminal,
        app: target?.app,
        ...(name ? { name } : {}),
        ...(prompt ? { prompt } : {}),
      },
    };
  }

  execute(source, send, cx) {
    if (!source) {
      closeOverlay(this.overlay);
      notify({ title: "Couldn’t fork conversation", body: "Select a tab with an agent first.", level: "error" });
      return;
    }
    if (source.activeFork) {
      closeOverlay(this.overlay);
      return;
    }
    if (source.unavailable) {
      closeOverlay(this.overlay);
      notify({ title: "Couldn’t fork conversation", body: source.unavailable, level: "error" });
      return;
    }
    const terminal = source.request.terminal;
    inFlight.set(terminal, Date.now());
    this.inFlightTerminal = terminal;
    cx.spawn(async () => {
      try {
        await runFork({ ...source.request, send });
      } catch (error) {
        notify({ title: "Couldn’t fork conversation", body: error.message, level: "error" });
      } finally {
        inFlight.delete(terminal);
        this.inFlightTerminal = null;
        closeOverlay(this.overlay);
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
        label: source.activeFork ? "Forking conversation…" : "Fork conversation",
        icon: source.activeFork ? "spinner" : "git-branch",
        hint: source.agent,
        tooltip: source.unavailable,
        action: source.unavailable ? null : () => {
          closeOverlay(this.overlay);
          launchFork(this.target, false);
        },
      },
      { ...command("Close", "x", "tab.close", { id }), separated: true },
    ];
  }

  render() {
    if (!this.target) return div().size(0);
    const t = theme();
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
