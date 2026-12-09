import { View, div, svg } from "gpui-kit";
import { Button, Toggle, h_flex, v_flex } from "gpui-base";
import { checking, openOverlay, props, settings, shared, theme } from "herdr";
import { enqueue, loadState, setAuto, tick, updateState } from "./state.js";
import { copy, phaseKey, statusKey } from "./strings.mjs";

const PANEL_HEIGHT = 268;
const failure = new Set(["failed", "timeout", "incompatible", "validation-failed", "missing-node", "missing-git", "local-changes", "diverged"]);
const icon = name => svg("mods/layout-updater/" + name + ".svg").size(15).flex_none();
const date = (value, lang) => value ? new Date(value).toLocaleString(lang === "zh" ? "zh-CN" : "en") : "—";

function language() {
  const locale = settings().language ?? shared("usage-monitor.prefs")?.language ?? shared("usage-limits.prefs")?.language;
  return String(locale).startsWith("zh") ? "zh" : "en";
}

function row(c, label, value, tip) {
  return h_flex().w_full().gap(8).justify_between().items_center()
    .child(div().flex_none().text_color(c.muted).child(label))
    .child(div().min_w(0).truncate().text_color(c.foreground)
      .when(Boolean(tip), el => el.tooltip(tip)).child(value));
}

function button(id, label, c, click, { primary = false, disabled = false } = {}) {
  return Button.new(id).h(27).px(9).rounded(6).text_size(12).items_center().justify_center()
    .bg(primary ? c.accent : c.hover).text_color(primary ? c.chrome : c.foreground)
    .disabled(disabled).on_click(click).child(div().whitespace_nowrap().child(label));
}

export default class LayoutUpdater extends View {
  init(_props, cx) {
    this.panel = props()?.part === "panel";
    if (checking()) return;
    if (!this.panel) {
      cx.spawn(async next => { await loadState(); tick(next); });
      cx.timer.every(1000, next => tick(next));
      cx.timer.every(60000, next => next.notify());
    }
  }

  openPanel() {
    openOverlay({ mod: "layout-updater", kind: "popup", width: 340,
      ...(this.anchor ? { at: this.anchor } : {}), props: { part: "panel" } });
  }

  toolbar(c, s, state) {
    const stage = state.busy ? s[phaseKey[state.progress] ?? "checkPhase"] : s[statusKey[state.status?.status] ?? "ready"];
    const time = state.status?.checkedAt;
    const age = Math.max(0, Date.now() - (time ?? 0));
    const since = time && (age < 60000
      ? (s === copy.zh ? "刚刚" : "just now")
      : (Math.floor(age / (age < 3600000 ? 60000 : 3600000)) + (age < 3600000 ? s.minutesAgo : s.hoursAgo)));
    const status = state.status?.status;
    const notice = failure.has(status) ? c.blocked : status === "available" ? c.accent : null;
    return h_flex().size_full().items_center().justify_center().border_t(1).border_color(c.border)
      .child(div().id("layout-update-button").relative().size(24).rounded(6).flex().items_center().justify_center()
        .accessibility_label(s.title).tooltip(since ? stage + " · " + s.checked + " " + since : stage)
        .cursor_pointer().hover(st => st.bg(c.hover))
        .on_mouse_down("left", e => {
          const top = e.position.y - (e.local_position?.y ?? 12);
          this.anchor = { x: 8, y: Math.max(8, top - PANEL_HEIGHT - 10) };
        })
        .on_click(() => this.openPanel())
        .child(icon(state.busy ? "refresh" : "update").text_color(state.busy ? c.accent : c.muted)
          .when(state.busy, el => el.spin(900)))
        .when(Boolean(notice) && !state.busy, el => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(notice))));
  }

  install(result, cx) {
    if (result.confirm) {
      this.confirmRevision = result.remoteRevision;
      this.expanded = true;
      cx.notify();
      return;
    }
    enqueue({ action: "update", expected: result.remoteRevision });
  }

  popup(c, s, state, lang) {
    const result = state.status ?? {};
    const stage = s[phaseKey[state.progress] ?? "checkPhase"];
    const summary = state.busy ? stage : s[statusKey[result.status] ?? "ready"];
    const available = result.changes?.length > 0 && ["available", "local-changes", "diverged", "validation-failed", "failed", "timeout"].includes(result.status);
    const reviewing = available && !state.busy && this.confirmRevision && this.confirmRevision === result.remoteRevision;
    const changes = reviewing
      ? (result.localChanges?.length ? result.changes.filter(change => result.localChanges.includes(change.key)) : result.changes)
      : result.changes ?? [];
    const last = state.last;
    const short = rev => rev?.slice(0, 7) ?? s.unknown;
    const sourceRow = (change, i) => row(c, change.key, s[change.action === "updated" ? "changed" : change.action], change.key)
      .id("layout-update-component-" + i);
    return v_flex().id("layout-update-panel").w_full().h(PANEL_HEIGHT).p(13).gap(8)
      .text_size(12).bg(c.popover).text_color(c.foreground)
      .child(h_flex().w_full().gap(7).items_center().child(icon(state.busy ? "refresh" : "update")
        .text_color(failure.has(result.status) && !state.busy ? c.blocked : c.accent).when(state.busy, el => el.spin(900)))
        .child(div().font_semibold().text_size(14).child(s.title)))
      .child(div().text_color(state.busy ? c.accent : failure.has(result.status) ? c.blocked : available ? c.accent : c.muted).child(summary))
      .child(v_flex().gap(3).px(8).py(6).rounded(6).bg(c.hover)
        .child(row(c, s.installed, short(result.installedRevision), result.installedRevision))
        .child(row(c, s.latest, short(result.remoteRevision), result.remoteRevision))
        .child(row(c, s.checked, date(result.checkedAt, lang))))
      .when(!state.busy && failure.has(result.status) && result.phase && !["local-changes", "diverged"].includes(result.status),
        el => el.child(div().text_color(c.dim).child([s[phaseKey[result.phase]], summary].filter(Boolean).join(" · "))))
      .child(v_flex().flex_1().min_h(0)
        .child(h_flex().id("layout-update-details").gap(6).h(22).flex_none().cursor_pointer()
          .text_color(c.muted).hover(st => st.text_color(c.foreground))
          .child(div().child((this.expanded ? "▾ " : "▸ ") + (reviewing ? s.review : s.details)))
          .on_click((_e, cx) => { this.expanded = !this.expanded; cx.notify(); }))
        .when(Boolean(this.expanded), el => el.child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().mode("hover").gap(3).pr(4)
          .when(Boolean(reviewing), details => details.child(div().text_color(c.blocked).child(s.affected)))
          .children(changes.length ? changes.map(sourceRow) : [div().text_color(c.dim).child(s.none)])
          .when(Boolean(last), details => details
            .child(row(c, s.history, [s[statusKey[last?.status] ?? "ready"], date(last?.checkedAt, lang)].join(" · ")))
            .when(last?.status === "updated", body => body.child(row(c, s.backup, "github-update/previous", "data/usage-monitor/github-update/previous")))))))
      .child(h_flex().w_full().items_center().justify_between().gap(7).pt(7).border_t(1).border_color(c.border)
        .child(h_flex().items_center().gap(5).tooltip(s.autoHelp)
          .child(Toggle.new("layout-update-auto").w(29).h(17).p(2).rounded_full()
            .bg(state.auto ? c.accent : c.hover).border_1().border_color(c.border)
            .pressed(state.auto).cursor_pointer().accessibility_label(s.auto)
            .on_change(next => setAuto(next))
            .child(div().size(11).rounded_full().bg(state.auto ? c.chrome : c.muted)
              .when(state.auto, el => el.ml(11))))
          .child(div().text_size(11).text_color(c.muted).child(s.auto)))
        .child(h_flex().gap(5).items_center()
          .when(Boolean(reviewing), el => el.child(button("layout-update-cancel", s.cancel, c, (_e, cx) => {
            this.confirmRevision = null;
            cx.notify();
          })))
          .child(button("layout-update-primary", state.busy ? stage : reviewing ? s.confirm : available ? s.install : s.check, c, (_e, cx) => {
            if (reviewing) {
              this.confirmRevision = null;
              enqueue({ action: "update", expected: result.remoteRevision, force: true });
            } else if (available) this.install(result, cx);
            else enqueue({ action: "check" });
          }, { primary: Boolean(available), disabled: state.busy }))));
  }

  render() {
    const lang = language();
    const s = copy[lang];
    const state = updateState();
    const c = theme();
    return this.panel ? this.popup(c, s, state, lang) : this.toolbar(c, s, state);
  }
}
