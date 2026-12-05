import { div, svg } from "gpui-kit";
import { Button, Toggle, h_flex, v_flex } from "gpui-base";
import { modIcon, providerIcon } from "./kit.js";
import { inPanel, isOnBar } from "../lib/prefs.js";
import { settingsRows } from "../lib/settings.js";
import { formatHour } from "../lib/insights-data.js";

const DATA_NOTE = "Limits: Claude, Codex, Antigravity, OpenCode, OpenCode Go, and Pi from local files and usage endpoints. Insights: CC Switch database with Insights store fallback.";

const SESSION_ITEMS = [
  { id: "context", label: "Context", icon: "gauge", desc: "Context window fill percentage for the active session." },
  { id: "calls", label: "Calls", icon: "calls", desc: "Total model and tool calls recorded in this session." },
  { id: "compactions", label: "Compactions", icon: "compactions", desc: "Number of context compactions during this session." },
];

function palette(t) {
  const bg = t.background;
  const canvas = t.canvas ?? bg;
  const card = t.surface ?? canvas;
  const secondary = t.raised ?? card;
  return {
    bg,
    canvas,
    card,
    secondary,
    hover: t.hover ?? secondary,
    border: t.border ?? t.input,
    input: t.input ?? t.border,
    text: t.foreground,
    muted: t.muted ?? t.dim,
    dim: t.dim,
    accent: t.accent,
    accentFg: t.accent_foreground ?? bg,
    primary: t.solid ?? t.foreground,
    primaryFg: t.solid_foreground ?? bg,
    ok: t.ansi2 ?? t.done ?? t.working,
    warn: t.ansi3 ?? t.done,
    err: t.ansi1 ?? t.blocked,
  };
}

function card(c) {
  return v_flex().w_full().min_w(0).p(16).gap(12).rounded(8).bg(c.card).border_1().border_color(c.border);
}

function cardHeader(title, subtitle, c, right = null) {
  return h_flex().w_full().items_center().justify_between().gap(12)
    .child(v_flex().flex_1().min_w(0).gap(2)
      .child(div().text_size(13.5).font_semibold().text_color(c.text).child(title))
      .when(Boolean(subtitle), (el) => el.child(div().text_size(11).text_color(c.dim).child(subtitle))))
    .when(Boolean(right), (el) => el.child(right));
}

function actionButton({ id, label, icon, disabled = false, primary = false, onClick }, c) {
  const fg = primary ? c.primaryFg : c.text;
  return Button.new(id).h(30).px(11).gap(6).items_center().justify_center().rounded(6)
    .cursor_pointer().disabled(disabled)
    .bg(primary ? c.primary : c.card)
    .border_1().border_color(primary ? c.primary : c.border)
    .opacity(disabled ? 0.5 : 1)
    .when(!disabled, (el) => el.hover((s) => (primary ? s.opacity(0.9) : s.bg(c.hover))))
    .on_click((_e, cx) => { if (!disabled) onClick(cx); })
    .when(Boolean(icon), (el) => el.child(svg(modIcon(icon)).size(13).text_color(primary ? fg : c.muted)))
    .child(div().text_size(11.5).font_medium().text_color(fg).child(label));
}

function toggleSwitch(id, checked, onChange, c, label) {
  return Toggle.new(id).w(34).h(18).p(2).items_center().rounded_full()
    .bg(checked ? c.accent : c.secondary)
    .border_1().border_color(checked ? c.accent : c.input)
    .cursor_pointer().pressed(checked)
    .accessibility_label(label)
    .on_change((_next, cx) => {
      onChange();
      cx.notify();
    })
    .child(div().size(12).flex_none().rounded_full()
      .bg(checked ? c.accentFg : c.muted)
      .when(checked, (el) => el.ml(16)));
}

function segmentedControl({ id, choices, selected, onPick }, c) {
  return h_flex().id(id).flex_none().p(2).gap(2).rounded(7).bg(c.secondary).border_1().border_color(c.border)
    .children(choices.map((choice) => {
      const on = choice.value === selected;
      return Button.new(`${id}-${String(choice.value)}`).h(24).px(10).items_center().justify_center().rounded(5)
        .border_1().border_color(on ? c.border : c.secondary)
        .bg(on ? c.card : c.secondary)
        .selected(on)
        .cursor_pointer()
        .when(!on, (el) => el.hover((s) => s.bg(c.hover)))
        .on_click((_e, cx) => {
          if (on) return;
          onPick(choice.value);
          cx.notify();
        })
        .child(div().text_size(11).font_medium().text_color(on ? c.text : c.muted).child(choice.label));
    }));
}

function hourPicker({ id, value, onPick }, c) {
  const step = (delta, cx) => onPick((value + delta + 24) % 24, cx);
  return h_flex().id(id).flex_none().p(2).gap(2).items_center().rounded(7).bg(c.secondary).border_1().border_color(c.border)
    .child(Button.new(`${id}-dec`).size(24).items_center().justify_center().rounded(5).cursor_pointer()
      .hover((s) => s.bg(c.hover)).on_click((_e, cx) => step(-1, cx))
      .child(div().text_size(12).text_color(c.muted).child("−")))
    .child(div().w(48).flex().justify_center().text_size(11).font_medium().text_color(c.text).child(formatHour(value)))
    .child(Button.new(`${id}-inc`).size(24).items_center().justify_center().rounded(5).cursor_pointer()
      .hover((s) => s.bg(c.hover)).on_click((_e, cx) => step(1, cx))
      .child(div().text_size(12).text_color(c.muted).child("+")));
}

function prefRow({ title, desc, control, divided = false }, c) {
  return h_flex().w_full().items_center().justify_between().gap(16).py(8)
    .when(divided, (el) => el.border_t(1).border_color(c.border))
    .child(v_flex().flex_1().min_w(0).gap(2)
      .child(div().text_size(12).font_medium().text_color(c.text).child(title))
      .when(Boolean(desc), (el) => el.child(div().text_size(10.5).text_color(c.dim).child(desc))))
    .child(control);
}

function statusPill(row, state, c) {
  if (row.reason) {
    const isMissing = row.dim;
    return div().px(7).py(2).rounded_full().text_size(10).font_medium()
      .bg(c.card).border_1().border_color(c.border)
      .text_color(isMissing ? c.dim : c.warn)
      .child(row.reason);
  }
  const plan = state?.report?.status === "ok" && state.report.plan
    ? state.report.plan.charAt(0).toUpperCase() + state.report.plan.slice(1)
    : null;
  if (plan) {
    return div().px(7).py(2).rounded_full().text_size(10).font_medium()
      .bg(c.card).border_1().border_color(c.border).text_color(c.muted)
      .child(plan);
  }
  if (state?.report?.status === "ok") {
    return h_flex().gap(4).items_center().px(7).py(2).rounded_full()
      .bg(c.card).border_1().border_color(c.border)
      .child(div().size(6).rounded_full().bg(c.ok))
      .child(div().text_size(10).text_color(c.muted).child("Active"));
  }
  return null;
}

function windowChip(p, w, active, act, c) {
  const on = w.on;
  return div().id(`ul-set-win-${p.id}-${w.id}`).px(9).py(4).rounded(6).cursor_pointer()
    .border_1().border_color(on ? c.accent : c.border)
    .bg(on ? c.card : c.secondary)
    .opacity(active ? 1 : 0.6)
    .hover((s) => s.bg(c.hover))
    .on_click((_e, cx) => {
      act.toggleWindow(p.id, w.id, w.offBarByDefault);
      cx.notify();
    })
    .child(h_flex().gap(6).items_center()
      .child(div().size(12).rounded(3).border_1()
        .border_color(on ? c.accent : c.input)
        .bg(on ? c.accent : c.card)
        .flex().items_center().justify_center()
        .text_size(8.5).text_color(c.accentFg).child(on ? "✓" : ""))
      .child(div().text_size(11).text_color(on ? c.text : c.muted).child(w.long)));
}

function providerCard(row, state, act, c) {
  const p = row.provider;
  const color = row.dim ? c.dim : c.text;
  const onToggleBar = row.kind === "spend" ? () => act.toggleSpendBar(p.id) : () => act.toggleProvider(p.id);
  const pill = statusPill(row, state, c);
  const active = row.on || row.inPanel;

  return v_flex().w_full().min_w(0).px(12).py(10).gap(10).rounded(7)
    .bg(c.secondary).border_1().border_color(c.border)
    .child(h_flex().w_full().items_center().justify_between().gap(12)
      .child(h_flex().flex_1().min_w(0).items_center().gap(10)
        .child(h_flex().size(28).flex_none().rounded(6).bg(c.card).border_1().border_color(c.border)
          .items_center().justify_center()
          .child(providerIcon(p.id, p.icon, color)))
        .child(h_flex().flex_1().min_w(0).items_center().gap(8)
          .child(div().text_size(12.5).font_semibold().text_color(color).truncate().child(p.name))
          .when(Boolean(pill), (el) => el.child(pill))))
      .child(h_flex().flex_none().items_center().gap(14)
        .child(h_flex().items_center().gap(6)
          .child(div().text_size(10.5).text_color(c.dim).child("Bar"))
          .child(toggleSwitch(`ul-set-bar-${p.id}`, row.on, onToggleBar, c, `${p.name} on bar`)))
        .child(h_flex().items_center().gap(6)
          .child(div().text_size(10.5).text_color(c.dim).child("Panel"))
          .child(toggleSwitch(`ul-set-panel-${p.id}`, row.inPanel, () => act.togglePanel(p.id), c, `${p.name} in panel`)))))
    .when(row.windows.length > 0, (el) => el.child(
      v_flex().w_full().pt(8).gap(6).border_t(1).border_color(c.border)
        .child(div().text_size(9.5).font_medium().text_color(c.dim).child("QUOTA WINDOWS"))
        .child(h_flex().w_full().flex_wrap().gap(6)
          .children(row.windows.map((w) => windowChip(p, w, active, act, c)))),
    ));
}

function sessionSection(prefs, act, c) {
  const showPanel = inPanel(prefs, "session");
  return card(c)
    .child(cardHeader(
      "Current Session",
      "Live context window fill, call count, and compactions for the focused terminal.",
      c,
      h_flex().items_center().gap(8)
        .child(div().text_size(11).text_color(c.muted).child("Show in panel"))
        .child(toggleSwitch("ul-set-session-panel", showPanel, () => act.togglePanel("session"), c, "Show session in panel")),
    ))
    .child(v_flex().w_full().rounded(7).bg(c.secondary).border_1().border_color(c.border).px(12).py(2)
      .children(SESSION_ITEMS.map((item, idx) => h_flex().w_full().items_center().justify_between().gap(12).py(9)
        .when(idx > 0, (el) => el.border_t(1).border_color(c.border))
        .child(h_flex().flex_1().min_w(0).items_center().gap(10)
          .child(h_flex().size(24).flex_none().rounded(5).bg(c.card).border_1().border_color(c.border)
            .items_center().justify_center()
            .child(svg(modIcon(item.icon)).size(12).text_color(c.muted)))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().text_size(12).font_medium().text_color(c.text).child(item.label))
            .child(div().text_size(10.5).text_color(c.dim).child(item.desc))))
        .child(h_flex().flex_none().items_center().gap(6)
          .child(div().text_size(10.5).text_color(c.dim).child("Bar"))
          .child(toggleSwitch(`ul-set-session-${item.id}`, isOnBar(prefs, item.id), () => act.toggleOnBar(item.id), c, `${item.label} on bar`))))));
}

export function settingsTabView(states, panel) {
  const { t, act, prefs, providers, cooling } = panel;
  const c = palette(t);
  const rows = settingsRows(prefs, states, providers);

  return div().id("ul-settings-tab").size_full().bg(c.canvas).text_color(c.text).overflow_y_scrollbar()
    .child(v_flex().w_full().max_w(820).mx_auto().px(28).py(24).gap(16)
      // Header
      .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(12)
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(20).font_semibold().text_color(c.text).child("Usage & Insights Settings"))
          .child(div().text_size(11.5).text_color(c.dim).child("Manage live provider quotas, token & cost insights, bottom bar indicators, and session metrics.")))
        .child(h_flex().flex_none().gap(8).items_center()
          .child(actionButton({
            id: "ul-set-open-insights", label: "Open Insights", icon: "open-tab",
            onClick: act.openFullInsights,
          }, c))
          .child(actionButton({
            id: "ul-set-refresh", label: cooling ? "Refreshing…" : "Refresh", icon: "refresh",
            disabled: cooling, primary: true, onClick: act.refresh,
          }, c))))
      // Display & Bar
      .child(card(c)
        .child(cardHeader("Display & Bar", "Control how quota percentages and the bottom strip are presented.", c))
        .child(v_flex().w_full()
          .child(prefRow({
            title: "Quota display",
            desc: "Show share used or share remaining before the next reset.",
            control: segmentedControl({
              id: "ul-set-remaining",
              choices: [{ value: false, label: "Used" }, { value: true, label: "Remaining" }],
              selected: prefs.showRemaining,
              onPick: (val) => { if (val !== prefs.showRemaining) act.toggleRemaining(); },
            }, c),
          }, c))
          .child(prefRow({
            title: "Bar alignment",
            desc: "Where the active agent's quota indicator sits inside the bottom strip.",
            divided: true,
            control: segmentedControl({
              id: "ul-set-align",
              choices: [{ value: "left", label: "Left" }, { value: "center", label: "Center" }, { value: "right", label: "Right" }],
              selected: prefs.barAlign,
              onPick: (val) => { if (val !== prefs.barAlign) act.setBarAlign(val); },
            }, c),
          }, c))))
      // Embedded Insights Panel
      .child(card(c)
        .child(cardHeader("Popover Insights", "Default view when switching the usage popover to the Insights tab.", c))
        .child(v_flex().w_full()
          .child(prefRow({
            title: "Default time range",
            desc: "Time window used for model usage chart and summary metrics.",
            control: segmentedControl({
              id: "ul-set-ins-period",
              choices: [
                { value: "day", label: "Today" },
                { value: "week", label: "Week" },
                { value: "month", label: "Month" },
                { value: "all", label: "All" },
              ],
              selected: prefs.insightsPeriod,
              onPick: (val) => act.setInsightsPeriod(val),
            }, c),
          }, c))
          .child(prefRow({
            title: "Default metric",
            desc: "Measurement plotted on the model usage stacked bar chart.",
            divided: true,
            control: segmentedControl({
              id: "ul-set-ins-metric",
              choices: [{ value: "tokens", label: "Tokens" }, { value: "requests", label: "Requests" }, { value: "cost", label: "Cost" }],
              selected: prefs.insightsMetric,
              onPick: (val) => act.setInsightsMetric(val),
            }, c),
          }, c))
          .child(prefRow({
            title: "Today starts at",
            desc: "Hour of the day when Today resets (e.g. 04:00 keeps late-night coding in Today).",
            divided: true,
            control: hourPicker({
              id: "ul-set-day-start",
              value: prefs.dayStartHour,
              onPick: (h, cx) => act.setDayStartHour(h, cx),
            }, c),
          }, c))))
      // Providers & Quotas
      .child(card(c)
        .child(cardHeader("Providers & Quotas", "Toggle each provider on the bottom bar or inside the hover popover, and pick individual windows.", c))
        .child(v_flex().w_full().gap(8)
          .children(rows.map((row) => providerCard(row, states[row.provider.id], act, c)))))
      // Current Session
      .child(sessionSection(prefs, act, c))
      // Footer note
      .child(div().px(4).pb(8).text_size(10.5).text_color(c.dim).child(DATA_NOTE)));
}
