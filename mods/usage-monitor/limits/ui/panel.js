import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { iconButton, levelColor, rule, sessionNumberColor, usageBar } from "./kit.js";
import { limitsGroup, spendLine } from "./card.js";
import { statsPanelContent } from "./stats-panel.js";
import { inPanel } from "../lib/prefs.js";
import { PANEL } from "../lib/view.js";
import { quotaSections } from "../lib/quota-groups.js";
import { tr } from "../../shared/i18n.js";

const PANEL_W = 376;
const SESSION_BAR_W = 60;

export function panelShell(panel) {
  const { t, act, standalone } = panel;
  if (standalone) {
    return v_flex().id("ul-panel-body").size_full().p(12).gap(8).bg(t.popover)
      .text_size(12).text_color(t.foreground)
      .on_hover((on, cx) => act.hoverPanel(on, cx));
  }
  return v_flex().id("ul-panel-body").w(PANEL_W).min_h(panel.minH || 0).p(12).gap(8).rounded(8).border(1).border_color(t.border).bg(t.popover).shadow_lg()
    .text_size(12).text_color(t.foreground)
    .when(Boolean(panel.onPanelSize), (el) => el.on_size_change((size, cx) => panel.onPanelSize(size, cx)))
    .on_hover((on, cx) => act.hoverPanel(on, cx));
}

function sessionBlock(v, s, t) {
  const stats = [v.who, v.context.detail, v.calls, v.compactions, v.last].filter(Boolean).join(" · ");
  return v_flex().gap(4)
    .child(h_flex().gap(6).items_center()
      .child(div().flex_none().font_semibold().child(s("thisSession")))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(v.title))
      .when(v.context.fill != null, (r) => r.child(usageBar(SESSION_BAR_W, v.context.fill, null, levelColor(v.context.level, t), t)))
      .child(div().flex_none().whitespace_nowrap().text_color(sessionNumberColor(v.context.level, v.context.text, t)).child(`ctx ${v.context.text}`)))
    .child(div().text_size(11).text_color(t.dim).child(stats));
}

function choiceRow(row, panel) {
  return div().id(`ul-session-${row.id}`).py(4).px(6).rounded(4)
    .cursor_pointer().hover((st) => st.bg(panel.t.hover)).on_click((_e, cx) => panel.act.chooseSession(row, cx))
    .child(div().truncate().child(row.title || row.id));
}

function sessionPicker(panel, s) {
  const { t, act, choosing, choices } = panel;
  return v_flex().gap(5)
    .child(div().font_semibold().child(s("thisSession")))
    .child(div().id("ul-pick-session").text_size(11).text_color(t.dim).cursor_pointer()
      .on_click((_e, cx) => act.togglePicker(cx))
      .child(choosing ? s("cancel") : s("chooseCodexSession")))
    .when(choosing, (el) => el.children(choices.choices.map((row) => choiceRow(row, panel))));
}

const changeSession = (panel, s) => div().id("ul-change-session").text_size(11).text_color(panel.t.dim).cursor_pointer()
  .on_click((_e, cx) => panel.act.changeSession(cx)).child(s("changeCodexSession"));

function panelSwitcher(active, act, s, t) {
  const items = [
    { key: PANEL.LIMITS, label: s("modeLimits") },
    { key: PANEL.STATS, label: s("modeStats") },
  ];
  return h_flex().id("ul-mode-switch").flex_none().p(2).gap(2).rounded(7).border_1().border_color(t.border).bg(t.background)
    .children(items.map((item) => {
      const on = active === item.key;
      return div().id(`ul-mode-${item.key}`).px(9).py(2).rounded(5).text_size(11).whitespace_nowrap()
        .when(on, (e) => e.bg(t.raised).text_color(t.foreground).font_medium().border_1().border_color(t.border))
        .when(!on, (e) => e.text_color(t.muted).cursor_pointer().hover((st) => st.text_color(t.foreground))
          .on_click((_e, cx) => act.show(item.key, cx)))
        .child(item.label);
    }));
}

function footer(active, panel, s) {
  const { t, act, cooling, standalone } = panel;
  const row = h_flex().w_full().gap(6).items_center()
    .child(div().flex_1())
    .child(panelSwitcher(active, act, s, t))
    .child(h_flex().flex_1().gap(2).justify_end().items_center()
      .child(iconButton({ id: "ul-refresh", icon: "refresh", label: cooling ? s("refreshing") : s("refreshNow"), enabled: !cooling, onClick: act.refresh }, t))
      .child(iconButton({ id: "ul-open-stats", icon: "open-tab", label: s("openFullStats"), enabled: true, onClick: act.openFullStats }, t))
      .child(iconButton({ id: "ul-settings", icon: "gear", label: s("openSettingsTab"), enabled: true, onClick: act.openSettings }, t)));
  if (!standalone) return row;
  return row.flex_none().when(Boolean(panel.onFooterSize), (el) => el.on_size_change((size, cx) => panel.onFooterSize(size, cx)));
}

function emptyLimitsBlock(panel, s) {
  const { t, act } = panel;
  return v_flex().py(14).gap(8).items_center()
    .child(div().text_size(11.5).text_color(t.muted).child(s("noLimitsEnabled")))
    .child(div().id("ul-empty-settings").px(10).py(4).rounded(6).border_1().border_color(t.border).bg(t.raised)
      .cursor_pointer().hover((st) => st.bg(t.hover)).text_size(11).font_medium().text_color(t.foreground)
      .on_click((_e, cx) => act.openSettings(cx))
      .child(s("openSettingsBtn")));
}

export function limitsPanel(model, session, panel) {
  const { t, standalone } = panel;
  const s = tr(panel.prefs?.language ?? "en");
  const body = panelShell(panel);
  const container = standalone
    ? v_flex().id("ul-panel-content").w_full().flex_shrink_0().gap(8)
      .when(Boolean(panel.onContentSize), (el) => el.on_size_change((size, cx) => panel.onContentSize(size, cx)))
    : body;
  const sessionInPanel = inPanel(panel.prefs, "session");
  if (session) container.child(sessionBlock(session, s, t)).child(rule(t));
  if (sessionInPanel && panel.manual) container.child(changeSession(panel, s));
  if (sessionInPanel && panel.choices) container.child(sessionPicker(panel, s)).child(rule(t));
  if (model.groups.length === 0 && !session && !(sessionInPanel && (panel.choices || panel.manual))) {
    container.child(emptyLimitsBlock(panel, s));
  } else {
    quotaSections(model.groups, panel.prefs).forEach(({ label, cards }, index) => {
      if (index > 0) container.child(rule(t));
      container.child(div().text_size(11).font_medium().text_color(t.muted).child(s(label)));
      cards.forEach((g, i) => {
        if (i > 0) container.child(rule(t));
        const atTop = index === 0 && i === 0;
        container.child(g.kind === "spend"
          ? spendLine(g, t, s)
          : limitsGroup(g, model.arrows, panel, {
            inlineOverlay: !standalone,
            inlineOpensDown: atTop,
            hoverAnchor: atTop ? "top_center" : "bottom_center",
            hoverWidth: 352,
            hoverBarW: 96,
          }));
      });
    });
  }
  if (standalone) {
    return body
      .child(v_flex().id("ul-panel-scroll").flex_1().min_h(0).w_full().overflow_y_scrollbar().child(container))
      .child(rule(t))
      .child(footer(PANEL.LIMITS, panel, s));
  }
  return body.child(div().flex_1()).child(rule(t)).child(footer(PANEL.LIMITS, panel, s));
}

export function statsPanel(panel) {
  const { t } = panel;
  const s = tr(panel.prefs?.language ?? "en");
  return panelShell(panel)
    .child(statsPanelContent(panel))
    .child(rule(t))
    .child(footer(PANEL.STATS, panel, s));
}
