import { div, svg } from "gpui-kit";
import { HoverCard, h_flex, v_flex } from "gpui-base";
import { DIMMED, LEFT_COLUMN_W, NO_READING, PERCENT_COLUMN_W, activeAccountDot, levelColor, limitNumberColor, modIcon, numberCell, providerIcon, rule, usageBar } from "./kit.js";
import { compactAccountLabel, hasMultiAccountSwitcher } from "../lib/view.js";
import { localizeLimitStatus, localizeTickHint, localizeTimeLeft, localizeWindowLabel, tr } from "../../shared/i18n.js";

const PANEL_BAR_W = 110;
const HOVER_OPEN_MS = 110;
const HOVER_CLOSE_MS = 220;

const thisSession = (t, s) => h_flex().gap(4).items_center().flex_none().text_size(10.5).text_color(t.accent)
  .child(activeAccountDot(t)).child(s("thisSessionInline"));

const smallDot = (color) => div().size(5).rounded_full().bg(color).flex_none();
const smallRing = (color) => div().size(5).rounded_full().border_1().border_color(color).flex_none();
const inactiveAccountDot = (t) => div().size(6).rounded(3).border_1().border_color(t.dim).flex_none();

function cardRow(r, providerId, t, lang, barW = PANEL_BAR_W, idPrefix = "ul") {
  const hint = localizeTickHint(r.hint, lang);
  const leftW = lang === "zh" ? 50 : LEFT_COLUMN_W;
  return v_flex().gap(3)
    .child(h_flex().id(`${idPrefix}-row-${providerId}-${r.id}`).gap(8).items_center()
      .when(hint != null, (e) => e.tooltip(hint))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(localizeWindowLabel(r.long, lang)))
      .child(usageBar(barW, r.fill, r.tick, levelColor(r.level, t), t))
      .child(numberCell(PERCENT_COLUMN_W, r.percent).text_color(limitNumberColor(r.level, r.percent, t)))
      .child(numberCell(leftW, localizeTimeLeft(r.left, lang)).text_size(11).text_color(t.dim)))
    .when(r.detail !== "", (e) => e.child(div().text_size(11).text_color(t.dim).truncate().child(localizeLimitStatus(r.detail, lang))));
}

function multiAccountPill(g, t, s, panel) {
  const accounts = g.accounts ?? [];
  const active = accounts.find((a) => a.active) ?? null;
  const busy = panel?.agyBusy ?? null;
  const switching = busy?.kind === "switch";
  const label = switching
    ? s("switchingAccount")
    : active
      ? compactAccountLabel(active, accounts)
      : s("signedOutShort");
  const count = accounts.length;
  return h_flex().flex_none().min_w(0).max_w(150).gap(4).items_center()
    .px(5).py(1).rounded(4).bg(t.raised).border_1().border_color(t.border)
    .child(active ? smallDot(t.accent) : smallRing(t.dim))
    .child(div().min_w(0).truncate().text_size(10).font_medium()
      .text_color(switching ? t.accent : active ? t.foreground : t.muted).child(label))
    .when(count > 1 && !switching, (el) => el.child(
      div().flex_none().text_size(9.5).text_color(t.muted).child(`· ${count}`),
    ))
    .child(svg(modIcon("chevron-down")).size(9).flex_none().text_color(t.muted));
}

function hoverAccountItem(g, acct, t, lang, s, barW, idPrefix, panel) {
  const busy = panel?.agyBusy ?? null;
  const switchingThis = busy?.kind === "switch" && busy.accountId === acct.id;
  const anyBusy = Boolean(busy);
  const canSwitch = !acct.active && acct.canSwitch && typeof panel?.act?.switchAgyAccount === "function";
  const rowKey = `${g.providerId}-pop-${acct.id}`;

  return v_flex().id(`${idPrefix}-pop-acct-${rowKey}`)
    .px(8).py(6).gap(4).rounded(6)
    .when(acct.active, (el) => el.bg(t.raised))
    .when(canSwitch && !anyBusy, (el) => el.cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => panel.act.switchAgyAccount(acct.id, acct.label, cx)))
    .child(h_flex().gap(6).items_center()
      .child(acct.active ? activeAccountDot(t) : inactiveAccountDot(t))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium()
        .text_color(acct.active ? t.foreground : t.muted).child(acct.label))
      .when(acct.cached && !acct.failed && !switchingThis, (el) => el.child(
        div().flex_none().whitespace_nowrap().text_size(10).text_color(t.dim)
          .tooltip(s("cachedQuotaTip")).child(localizeLimitStatus(acct.status, lang)),
      ))
      .when(switchingThis, (el) => el.child(
        div().flex_none().whitespace_nowrap().text_size(10).font_medium().text_color(t.accent).child(s("switchingAccount")),
      ))
      .when(!switchingThis && acct.active, (el) => el.child(
        div().flex_none().whitespace_nowrap().text_size(10).font_medium().text_color(t.accent).child(s("activeAccount")),
      ))
      .when(!switchingThis && canSwitch, (el) => el.child(
        div().flex_none().whitespace_nowrap().text_size(10).font_medium()
          .text_color(anyBusy ? t.dim : t.muted).child(s("switchAccount")),
      )))
    .when(acct.failed, (el) => el.child(
      div().text_size(11).text_color(levelColor("hot", t)).truncate().child(`! ${localizeLimitStatus(acct.status, lang)}`),
    ))
    .when(!acct.failed && acct.rows.length > 0, (el) => el.child(
      v_flex().gap(4).opacity(acct.dim ? DIMMED : 1)
        .children(acct.rows.map((r) => cardRow(r, rowKey, t, lang, barW, idPrefix))),
    ));
}

function accountsFloatingCard(g, t, lang, s, idPrefix, panel, { width = 352, barW = PANEL_BAR_W } = {}) {
  const accounts = g.accounts ?? [];
  const canAnySwitch = accounts.some((a) => !a.active && a.canSwitch) && typeof panel?.act?.switchAgyAccount === "function";
  return v_flex().id(`${idPrefix}-acct-card-${g.providerId}`)
    .w(width).p(10).gap(6).rounded(8).border_1().border_color(t.border).bg(t.popover).shadow_lg()
    .text_size(12).text_color(t.foreground)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(h_flex().px(2).gap(6).items_center()
      .child(providerIcon(g.providerId, g.icon, t.foreground).size(12))
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.muted)
        .child(g.name))
      .child(div().flex_none().whitespace_nowrap().text_size(10).text_color(t.dim)
        .child(canAnySwitch ? s("clickToSwitch") : s("agyAccountsCount").replace("{n}", String(accounts.length)))))
    .child(rule(t))
    .child(v_flex().gap(4)
      .children(accounts.map((acct) => hoverAccountItem(g, acct, t, lang, s, barW, idPrefix, panel))));
}

function groupBody(g, t, lang, barW, idPrefix) {
  const body = [];
  if (g.age != null) body.push(div().text_size(11).text_color(t.dim).child(localizeLimitStatus(g.age, lang)));
  if (g.rows.length > 0) body.push(v_flex().gap(4).opacity(g.dim ? DIMMED : 1).children(g.rows.map((r) => cardRow(r, g.providerId, t, lang, barW, idPrefix))));
  return body;
}

export function failure(text, t) {
  return div().flex_1().min_w(0).truncate().text_size(11).text_color(levelColor("hot", t)).child(`! ${text}`);
}

export function rightLabel(text, t) {
  return div().flex_1().min_w(0).flex().justify_end()
    .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(text));
}

function header(g, t, lang, s, idPrefix = "ul", trailing = null, panel = null, multi = false) {
  const id = g.providerId;
  const status = localizeLimitStatus(g.status, lang);
  const statusColor = g.failed ? levelColor("hot", t) : t.dim;
  const singleAccountLabel = !multi && Array.isArray(g.accounts) && g.accounts.length === 1 && g.accounts[0].active
    ? g.accounts[0].label
    : null;
  const tip = singleAccountLabel && status ? `${singleAccountLabel} · ${status}` : (singleAccountLabel || status);
  return h_flex().id(`${idPrefix}-head-${id}`).gap(6).items_center().tooltip(tip)
    .child(providerIcon(id, g.icon, t.foreground))
    .child(div().font_semibold()
      .when(multi, (el) => el.flex_none())
      .when(!multi, (el) => el.min_w(0).truncate())
      .child(g.name))
    .when(multi, (e) => e.child(multiAccountPill(g, t, s, panel)))
    .when(g.plan != null, (e) => e.child(div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10).text_color(t.accent).child(g.plan)))
    .when(g.active === true, (e) => e.child(thisSession(t, s)))
    .child(div().flex_1())
    .when(status !== "", (e) => e.child(div().text_size(11).text_color(statusColor)
      .when(g.failed, (label) => label.min_w(0).truncate())
      .when(!g.failed, (label) => label.flex_none().whitespace_nowrap())
      .child(status)))
    .when(Boolean(trailing), (e) => e.child(trailing));
}

export function limitsGroup(g, _arrows, panel, options = {}) {
  const { t } = panel;
  const lang = panel.prefs?.language ?? "en";
  const s = tr(lang);
  const barW = options.barW ?? PANEL_BAR_W;
  const idPrefix = options.idPrefix ?? "ul";
  const multi = hasMultiAccountSwitcher(g);
  // A balance is one number: it sits on the header line instead of a row of its own.
  const balance = g.kind === "balance" && g.balance != null
    ? div().flex_none().font_semibold().text_color(t.foreground).tooltip(s(g.valueLabel ?? "accountBalance")).child(g.balance)
    : null;

  const core = v_flex().w_full().gap(6)
    .child(header(g, t, lang, s, idPrefix, balance, panel, multi))
    .children(groupBody(g, t, lang, barW, idPrefix));

  if (!multi) return core;

  // Inside the bottom bar's HoverCard popover (!standalone && idPrefix === "ul"),
  // a nested GPUI HoverCard uses deferred().occlude() which steals hover from
  // the outer popover and closes it early. Render an in-tree positioned overlay
  // instead so the outer HoverCard stays open while hovering and clicking.
  const inlineOverlay = options.inlineOverlay === true;
  if (inlineOverlay) {
    const open = panel.accountMenu === g.providerId;
    const opensDown = options.inlineOpensDown === true;
    const hoverAct = panel.act;
    return v_flex().id(`${idPrefix}-group-wrap-${g.providerId}`).w_full().relative()
      .when(typeof hoverAct?.hoverAccountTrigger === "function", (el) => el.on_hover((on, cx) => hoverAct.hoverAccountTrigger(g.providerId, on, cx)))
      .child(core)
      .when(open, (el) => el.child(
        v_flex().id(`${idPrefix}-acct-overlay-${g.providerId}`)
          .absolute().left(-6).right(-6)
          .when(opensDown, (pop) => pop.top_full().pt(6))
          .when(!opensDown, (pop) => pop.bottom_full().pb(6))
          .when(typeof hoverAct?.hoverAccountPopup === "function", (pop) => pop.on_hover((on, cx) => hoverAct.hoverAccountPopup(g.providerId, on, cx)))
          .child(accountsFloatingCard(g, t, lang, s, idPrefix, panel, { width: 364, barW: 96 })),
      ));
  }

  // Standalone menubar popup & Dashboard: native GPUI HoverCard with a
  // transparent hover bridge so moving into the floating card never flickers.
  const anchor = options.hoverAnchor ?? "top_right";
  const opensUp = anchor.startsWith("bottom_");
  const popW = options.hoverWidth ?? 352;
  const popBarW = options.hoverBarW ?? 96;
  const bridged = v_flex()
    .when(opensUp, (el) => el.pb(6))
    .when(!opensUp, (el) => el.pt(6))
    .child(accountsFloatingCard(g, t, lang, s, idPrefix, panel, { width: popW, barW: popBarW }));

  return HoverCard.new(`${idPrefix}-accounts-${g.providerId}`)
    .anchor(anchor)
    .open_delay(HOVER_OPEN_MS)
    .close_delay(HOVER_CLOSE_MS)
    .trigger(core)
    .content(bridged);
}

export function spendCard(g, t, lang = "en", idPrefix = "dash-ul") {
  const s = tr(lang);
  const opacity = g.failed ? DIMMED : 1;
  return v_flex().gap(8)
    .child(header(g, t, lang, s, idPrefix))
    .child(v_flex().gap(6).opacity(g.dim && !g.failed ? DIMMED : 1)
      .child(h_flex().items_center().justify_between().gap(8)
        .child(div().text_color(t.muted).child(s("periodToday")))
        .child(div().font_medium().opacity(opacity).text_color(g.today == null ? t.dim : t.foreground).child(g.today ?? NO_READING)))
      .child(h_flex().items_center().justify_between().gap(8)
        .child(div().text_color(t.muted).child(s("periodWeek")))
        .child(div().opacity(opacity).text_color(g.week == null ? t.dim : t.muted).child(g.week ?? NO_READING))));
}

export function spendLine(g, t, s = tr("en")) {
  const opacity = g.failed ? DIMMED : 1;
  return h_flex().gap(6).items_center().opacity(g.dim && !g.failed ? DIMMED : 1)
    .child(providerIcon(g.providerId, g.icon, t.foreground))
    .child(div().flex_none().font_semibold().child(g.name))
    .child(g.failed ? failure(g.status, t) : rightLabel(s("tokensToday7d"), t))
    .child(h_flex().gap(8).items_center().flex_none()
      .child(numberCell(PERCENT_COLUMN_W, g.today ?? NO_READING).opacity(opacity).text_color(g.today == null ? t.dim : t.foreground))
      .child(numberCell(LEFT_COLUMN_W, g.week ?? NO_READING).opacity(opacity).text_color(g.week == null ? t.dim : t.muted)));
}
