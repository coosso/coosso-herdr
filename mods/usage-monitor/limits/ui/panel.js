import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { iconButton, levelColor, rule, sessionNumberColor, usageBar } from "./kit.js";
import { accountDetailStack, limitsGroup, spendLine } from "./card.js";
import { statsPanelContent } from "./stats-panel.js";
import { inPanel } from "../lib/prefs.js";
import { PANEL } from "../lib/view.js";
import { buildFlyoutAccounts, flyoutBottomMargin, flyoutCardHeight } from "../lib/account-cycle.js";
import { quotaSections } from "../lib/quota-groups.js";
import { tr } from "../../shared/i18n.js";

const PANEL_W = 376;
const PANEL_PAD_Y = 12;
const PANEL_PAD_X = 12;
const PANEL_BORDER_Y = 1;
const PANEL_GAP = 8;
const RULE_H = 1;
const FLYOUT_CARD_GAP = 8;
const SESSION_BAR_W = 60;

function estRowHeight(g) {
  if (g.kind === "spend") return 18;
  if (g.kind === "balance") return 18;
  return 18 + Math.max(1, (g.rows ?? []).length) * 24;
}

function trackHeight(el, key, panel) {
  if (typeof panel.onItemHeight !== "function") return el;
  return el.on_size_change((size, cx) => panel.onItemHeight(key, size.height, cx));
}

// `padX: 0` leaves the sides to the children, so a row can light up edge to
// edge of the panel (see `limitsPanel`).
export function panelShell(panel, { attachHover = true, padX = PANEL_PAD_X } = {}) {
  const { t, act, standalone } = panel;
  if (standalone) {
    // The menu-bar popup is borderless (its host draws no frame), so the
    // panel draws its own rounded edge.
    return v_flex().id("ul-panel-body").size_full().py(12).px(padX).gap(PANEL_GAP).bg(t.popover)
      .rounded(10).border_1().border_color(t.border)
      .text_size(12).text_color(t.foreground)
      .when(attachHover, (el) => el.on_hover((on, cx) => act.hoverPanel(on, cx)));
  }
  return v_flex().id("ul-panel-body").w(PANEL_W).flex_none().min_h(panel.minH || 0).py(12).px(padX).gap(PANEL_GAP).rounded(8).border(1).border_color(t.border).bg(t.popover).shadow_lg()
    .text_size(12).text_color(t.foreground)
    .when(Boolean(panel.onPanelSize), (el) => el.on_size_change((size, cx) => panel.onPanelSize(size, cx)))
    .when(attachHover, (el) => el.on_hover((on, cx) => act.hoverPanel(on, cx)));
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
  const left = standalone
    ? h_flex().flex_1().gap(2).justify_start().items_center()
      .child(iconButton({ id: "ul-quit", icon: "power", label: s("quitApp"), enabled: true, onClick: act.quitApp }, t))
    : div().flex_1();
  const row = h_flex().w_full().gap(6).items_center()
    .child(left)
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
  const { t, act, standalone } = panel;
  const s = tr(panel.prefs?.language ?? "en");
  // The menu-bar panel's leave handler sits on the whole window instead (see
  // `menubarWithFlyout`), so moving onto the account cards isn't leaving.
  // The body has no side padding: every child pads itself, and a provider row
  // pads inside its own hover target, which so spans the panel edge to edge.
  const body = panelShell(panel, { attachHover: false, padX: 0 });
  const padded = (el) => div().w_full().px(PANEL_PAD_X).child(el);
  const container = standalone
    ? v_flex().id("ul-panel-content").w_full().flex_shrink_0().gap(PANEL_GAP)
      .when(Boolean(panel.onContentSize), (el) => el.on_size_change((size, cx) => panel.onContentSize(size, cx)))
    : body;

  // Measure each child's Y offset & height inside `ul-panel-body` so the side
  // flyout card aligns precisely to the hovered row's upper & lower divider bounds.
  const heights = panel.itemHeights ?? {};
  const slotBounds = {};
  // The menu-bar panel's rows sit in a scroll area: measure from its top.
  let cursorY = standalone ? 0 : PANEL_BORDER_Y + PANEL_PAD_Y;
  let childCount = 0;
  const addTracked = (key, el, estH, { selfMeasured = false } = {}) => {
    if (childCount > 0) cursorY += PANEL_GAP;
    const top = cursorY;
    const h = heights[key] ?? estH;
    cursorY += h;
    childCount += 1;
    container.child(selfMeasured ? el : padded(trackHeight(el, key, panel)));
    return { top, height: h };
  };
  const addRule = () => {
    if (childCount > 0) cursorY += PANEL_GAP;
    cursorY += RULE_H;
    childCount += 1;
    container.child(padded(rule(t)));
  };

  const sessionInPanel = inPanel(panel.prefs, "session");
  if (session) {
    addTracked("session", sessionBlock(session, s, t), 40);
    addRule();
  }
  if (sessionInPanel && panel.manual) addTracked("session-manual", changeSession(panel, s), 16);
  if (sessionInPanel && panel.choices) {
    addTracked("session-picker", sessionPicker(panel, s), 48);
    addRule();
  }

  // The menu-bar window hangs from the top, so it shows the sections in the
  // reverse of the bottom-bar popover's order.
  const ordered = quotaSections(model.groups, panel.prefs);
  const sections = standalone ? [...ordered].reverse() : ordered;
  if (model.groups.length === 0 && !session && !(sessionInPanel && (panel.choices || panel.manual))) {
    addTracked("empty", emptyLimitsBlock(panel, s), 68);
  } else {
    sections.forEach(({ label, cards }, index) => {
      if (index > 0) addRule();
      addTracked(`sec:${label}`, div().text_size(11).font_medium().text_color(t.muted).child(s(label)), 16);
      cards.forEach((g, i) => {
        if (i > 0) addRule();
        const atTop = index === 0 && i === 0;
        // The slot spans from the upper divider / section gap through the lower
        // divider gap; the hover band and the flyout cards both use it.
        const padTop = i > 0 ? PANEL_GAP : 6;
        const padBottom = PANEL_GAP;
        const rowEl = g.kind === "spend"
          ? spendLine(g, t, s)
          : limitsGroup(g, model.arrows, panel, {
            externalFlyout: true,
            hoverAnchor: atTop ? "top_center" : "bottom_center",
            hoverWidth: 352,
            hoverHeight: 88,
            band: { top: padTop, bottom: padBottom, x: PANEL_PAD_X },
            measure: (core) => trackHeight(core, `card:${g.providerId}`, panel),
          });
        const pos = addTracked(`card:${g.providerId}`, rowEl, estRowHeight(g), { selfMeasured: g.kind !== "spend" });
        slotBounds[g.providerId] = {
          top: Math.max(0, pos.top - padTop),
          height: pos.height + padTop + padBottom,
        };
      });
    });
  }

  if (standalone) {
    body
      .child(padded(footer(PANEL.LIMITS, panel, s)))
      .child(padded(rule(t)))
      .child(v_flex().id("ul-panel-scroll").flex_1().min_h(0).w_full().overflow_y_scrollbar().child(container));
    return menubarWithFlyout(body, model, slotBounds, panel);
  }

  body.child(div().flex_1()).child(padded(rule(t))).child(padded(footer(PANEL.LIMITS, panel, s)));

  // Render the parallel equal-sized account detail card(s) beside `ul-panel-body`
  // toward screen center, matching the hovered provider slot's exact height & bounds.
  let flyoutEl = null;
  const flyoutSide = panel.prefs?.barAlign === "right" ? "left" : "right";
  if (panel.accountMenu) {
    const activeGroup = model.groups.find((g) => g.providerId === panel.accountMenu) ?? null;
    const flyoutData = activeGroup ? buildFlyoutAccounts(activeGroup, panel.planAccounts ?? []) : null;
    const slot = activeGroup ? slotBounds[activeGroup.providerId] : null;
    if (activeGroup && flyoutData && slot) {
      const cardH = flyoutCardHeight(flyoutData, slot.height);
      const estPanelH = cursorY + PANEL_GAP * 2 + RULE_H + PANEL_GAP + 28 + PANEL_PAD_Y + PANEL_BORDER_Y;
      const panelH = Math.max(panel.panelH || 0, panel.minH || 0, estPanelH);
      const mb = flyoutBottomMargin(slot, cardH, flyoutData.accounts.length, panelH, FLYOUT_CARD_GAP);
      const stack = accountDetailStack(activeGroup, panel, { width: PANEL_W, height: cardH, idPrefix: "ul" });
      if (stack) {
        flyoutEl = v_flex().id(`ul-acct-flyout-${activeGroup.providerId}`).flex_none()
          .when(mb > 0, (el) => el.mb(mb))
          .when(flyoutSide === "right", (el) => el.pl(8))
          .when(flyoutSide === "left", (el) => el.pr(8))
          .on_hover((on, cx) => act.hoverAccountPopup(activeGroup.providerId, on, cx))
          .child(stack);
      }
    }
  }

  return h_flex().id("ul-panel-shell").items_end()
    .on_hover((on, cx) => act.hoverPanel(on, cx))
    .when(Boolean(flyoutEl) && flyoutSide === "left", (el) => el.child(flyoutEl))
    .child(body)
    .when(Boolean(flyoutEl) && flyoutSide === "right", (el) => el.child(flyoutEl));
}

/**
 * The menu-bar popup is its own window, opened wider than the panel: the room
 * on the side facing the screen's center (`menubar.side`) holds the account
 * cards of a hovered provider, as in the bottom-bar popover, and is clear
 * otherwise. The panel is pinned to the far edge at its own width
 * (`menubar.baseW`, from the host). The window never changes size on hover,
 * so nothing flashes.
 */
function menubarWithFlyout(body, model, slotBounds, panel) {
  const mb = panel.menubar;
  const sized = (el) => (typeof panel.onWindowSize === "function"
    ? el.on_size_change((size, cx) => panel.onWindowSize(size, cx))
    : el)
    .on_hover((on, cx) => panel.act.hoverPanel(on, cx));
  // A host that reserves no room says no panel width: the panel fills the window.
  if (!mb || !(mb.baseW > 0)) return sized(body);

  const left = mb.side !== "right";
  let column = null;
  const activeGroup = panel.accountMenu ? model.groups.find((g) => g.providerId === panel.accountMenu) ?? null : null;
  const flyoutData = activeGroup ? buildFlyoutAccounts(activeGroup, panel.planAccounts ?? []) : null;
  const slot = activeGroup ? slotBounds[activeGroup.providerId] : null;
  if (activeGroup && flyoutData && slot) {
    const cardW = mb.baseW;
    const flyoutW = cardW + FLYOUT_CARD_GAP;
    const cardH = flyoutCardHeight(flyoutData, slot.height);
    const n = flyoutData.accounts.length;
    const stackH = n * cardH + (n - 1) * FLYOUT_CARD_GAP;
    // Rows start below the footer, its rule and the panel's padding.
    const rowsTop = PANEL_PAD_Y + mb.footerH + PANEL_GAP + RULE_H + PANEL_GAP;
    const top = Math.max(0, mb.winH > 0 ? Math.min(rowsTop + slot.top, mb.winH - stackH) : rowsTop + slot.top);
    const stack = accountDetailStack(activeGroup, panel, { width: cardW, height: cardH, idPrefix: "ul" });
    if (stack) {
      // The whole column has an all but invisible fill: the popup window is
      // transparent, and a pointer leaving through clear pixels never told the
      // window it left, so the cards stayed open.
      column = v_flex().id(`ul-acct-flyout-${activeGroup.providerId}`).w(flyoutW).h_full().flex_none()
        .bg("#00000001")
        .pt(top)
        .when(left, (el) => el.items_start())
        .when(!left, (el) => el.items_end())
        // The hover target spans the cards, the gaps between them and the gap
        // to the panel. The popup window is transparent and the pointer may
        // pass through fully clear pixels, so the target has an all but
        // invisible fill: crossing a gap no longer counts as leaving.
        .child(v_flex().id(`ul-acct-hit-${activeGroup.providerId}`).flex_none()
          .bg("#00000001")
          .when(left, (el) => el.pr(FLYOUT_CARD_GAP))
          .when(!left, (el) => el.pl(FLYOUT_CARD_GAP))
          .on_hover((on, cx) => panel.act.hoverAccountPopup(activeGroup.providerId, on, cx))
          .child(stack));
    }
  }

  const panelCol = div().w(mb.baseW).h_full().flex_none().child(body);
  return sized(h_flex().id("ul-menubar-shell").size_full().overflow_hidden()
    .when(left, (el) => el.justify_end())
    .when(!left, (el) => el.justify_start())
    .when(left && Boolean(column), (el) => el.child(column))
    .child(panelCol)
    .when(!left && Boolean(column), (el) => el.child(column)));
}

export function statsPanel(panel) {
  const { t } = panel;
  const s = tr(panel.prefs?.language ?? "en");
  // Tabs sit on the edge next to the bar: bottom in the popover, top in the
  // menu-bar window.
  if (panel.standalone) {
    const body = panelShell(panel)
      .child(footer(PANEL.STATS, panel, s))
      .child(rule(t))
      .child(statsPanelContent(panel));
    // The host opens the window wider than the panel (room for Limits' side
    // cards): pin Stats to the panel's own width too. It has no side cards.
    return menubarWithFlyout(body, { groups: [] }, {}, panel);
  }
  return panelShell(panel)
    .child(statsPanelContent(panel))
    .child(rule(t))
    .child(footer(PANEL.STATS, panel, s));
}
