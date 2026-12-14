import { div, svg } from "gpui-kit";
import { HoverCard, h_flex, v_flex } from "gpui-base";
import { DIMMED, LEFT_COLUMN_W, NO_READING, PERCENT_COLUMN_W, activeAccountDot, levelColor, limitNumberColor, modIcon, numberCell, providerIcon, usageBar } from "./kit.js";
import { hasMultiAccountSwitcher } from "../lib/view.js";
import { ACCOUNT_CARD, buildFlyoutAccounts, flyoutCardHeight, providerHarness, subscriptionWeeks } from "../lib/account-cycle.js";
import { QUOTA_LINE_GAP, QUOTA_LINE_H, quotaLine } from "./focus.js";
import { dayKeyAt, formatCompact } from "../../stats/analytics.js";
import { agentColor } from "../../shared/chart.js";
import { localizeLimitStatus, localizeTickHint, localizeTimeLeft, localizeWindowLabel, tr } from "../../shared/i18n.js";
import "../../stats/hint.js"; // adds .hint(text) to elements

const PANEL_BAR_W = 110;
const HOVER_OPEN_MS = 110;
const HOVER_CLOSE_MS = 220;

// The bottom-bar popover and menu-bar panel pass `tooltips: false`: nothing
// in them pops a text tooltip. The dashboard tab keeps its tooltips.
const tooltipsOn = (panel) => panel?.tooltips !== false;

const tint = (hex, alpha) => `${String(hex || "#888888").slice(0, 7)}${alpha}`;

const thisSession = (t, s) => h_flex().gap(4).items_center().flex_none().text_size(10.5).text_color(t.accent)
  .child(activeAccountDot(t)).child(s("thisSessionInline"));


function shortDate(ms) {
  if (!Number.isFinite(ms)) return "";
  const key = dayKeyAt(ms);
  return key ? `${key.slice(5, 7)}/${key.slice(8, 10)}` : "";
}

function formatCycleRange(cycle) {
  const a = shortDate(cycle?.startMs);
  const b = shortDate(cycle?.endMs);
  return a && b ? `${a}–${b}` : "";
}

function pickTok(obj, includeCache) {
  if (!obj) return 0;
  return includeCache ? (obj.tokens ?? 0) : (obj.nonCacheTokens ?? 0);
}

function pillTag(label, color, { dot = false } = {}) {
  return h_flex().flex_none().items_center().gap(3.5).px(5.5).py(0.5).rounded_full()
    .bg(tint(color, "1c")).border_1().border_color(tint(color, "55"))
    .when(dot, (el) => el.child(div().size(4.5).flex_none().rounded_full().bg(color)))
    .child(div().text_size(8.5).font_semibold().text_color(color).whitespace_nowrap().child(label));
}

function cardRow(r, providerId, t, lang, barW = PANEL_BAR_W, idPrefix = "ul", tips = true) {
  const hint = localizeTickHint(r.hint, lang);
  const leftW = lang === "zh" ? 50 : LEFT_COLUMN_W;
  return v_flex().gap(3)
    .child(h_flex().id(`${idPrefix}-row-${providerId}-${r.id}`).gap(8).items_center()
      .when(tips && hint != null, (e) => e.hint(hint))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(localizeWindowLabel(r.long, lang)))
      .child(usageBar(barW, r.fill, r.tick, levelColor(r.level, t), t))
      .child(numberCell(PERCENT_COLUMN_W, r.percent).text_color(limitNumberColor(r.level, r.percent, t)))
      .child(numberCell(leftW, localizeTimeLeft(r.left, lang)).text_size(11).text_color(t.dim)))
    .when(r.detail !== "", (e) => e.child(div().text_size(11).text_color(t.dim).truncate().child(localizeLimitStatus(r.detail, lang))));
}

// The account a provider row stands for, as its flyout cards name it, beside
// the provider's name; a provider with several accounts adds a switch glyph.
function headerAccount(g, t, s, panel, multi) {
  const flyout = buildFlyoutAccounts(g, panel?.planAccounts ?? []);
  const active = flyout?.accounts.find((a) => a.active) ?? null;
  const switching = panel?.agyBusy?.kind === "switch";
  const label = switching ? s("switchingAccount") : (active?.label ?? (multi ? s("signedOutShort") : null));
  if (!label) return null;
  return h_flex().min_w(0).gap(4).items_center()
    .child(div().min_w(0).truncate().text_size(11)
      .text_color(switching ? t.accent : (active ? t.muted : t.dim)).child(label))
    .when(multi, (el) => el.child(svg(modIcon("switch")).size(11).flex_none().text_color(t.dim)));
}

function lifetimePick(life, includeCache) {
  if (!life) return null;
  return {
    cycles: life.cycles ?? 0,
    total: includeCache ? (life.tokens ?? 0) : (life.nonCacheTokens ?? 0),
    peak: includeCache ? (life.peakTokens ?? 0) : (life.peakNonCacheTokens ?? 0),
    sinceMs: life.sinceMs ?? null,
  };
}

function accountTooltip(acct, cycle, life, current, lang, s) {
  const lines = [acct.label];
  if (acct.canSwitch && !acct.active) {
    lines.push(s("switchToAccountTip").replace("{account}", acct.label));
  }
  if (life) {
    const since = shortDate(life.sinceMs);
    lines.push(`${s("accountLifetimeTotal")} ${formatCompact(life.total, lang)} · ${s("accountCyclesTip").replace("{n}", String(life.cycles))}${since ? ` · ${s("accountSince").replace("{date}", since)}` : ""}`);
  }
  if (cycle) {
    const rangeStr = formatCycleRange(cycle);
    const scope = `${cycle.isCurrent ? s("planCurrentShort") : s("accountCycleLatest")}${rangeStr ? ` ${rangeStr}` : ""}`;
    lines.push(`${scope} · ${formatCompact(current, lang)}`);
  }
  if (life && life.peak > 0) {
    const pct = Math.round((current / life.peak) * 100);
    lines.push(`${s("accountPeakCycle")} ${formatCompact(life.peak, lang)} · ${s("accountOfPeak").replace("{pct}", String(pct))}`);
  }
  return lines.join("\n");
}

// cardRow percent text ("86%" / "—") → the bar's quota line.
const quotaLineOf = (r, t, barW) => quotaLine({
  pct: r.percent === NO_READING ? "" : r.percent,
  fill: r.fill,
  tick: r.tick,
  level: r.level,
  left: r.left || NO_READING,
}, t, barW);

const statText = (value, t, { color = null, size = 10.5, bold = true } = {}) => div().flex_none().whitespace_nowrap()
  .text_size(size).line_height(`${QUOTA_LINE_H}px`)
  .when(bold, (el) => el.font_semibold())
  .text_color(color ?? (value === NO_READING ? t.dim : t.foreground))
  .child(value);

// The account's figures as a 2×2 table in the quota lines' two-line rhythm:
// subscription length and total on top, now and peak below, every figure
// right-aligned in its column.
//   Subscribed 6.2 wk │ Total  18.4亿
//   Now        2.35亿 │ Peak   11.9亿
// The three token figures are layered by color: now in the text color (white
// on dark themes), peak and total in the theme's magenta and cyan, which the
// quota levels (red/yellow/green) and the provider colors don't use. The
// length is context, so it stays muted.
function statsBlock(life, current, hasCycle, t, lang, s, nowMs) {
  const fmt = (n) => (n > 0 ? formatCompact(n, lang) : NO_READING);
  const weeks = subscriptionWeeks(life?.sinceMs ?? null, nowMs);
  const cell = (label, value, color = null) => h_flex().flex_1().min_w(0).items_center().justify_between().gap(6)
    .child(statText(label, t, { color: t.dim, size: 9.5, bold: false }))
    .child(statText(value, t, { color }));
  const row = (a, b) => h_flex().w_full().h(QUOTA_LINE_H).items_center().gap(8)
    .child(a)
    .child(div().w(1).h(QUOTA_LINE_H - 2).flex_none().bg(t.border))
    .child(b);
  return v_flex().flex_1().min_w(0).gap(QUOTA_LINE_GAP).justify_center()
    .child(row(
      cell(s("accountPlanShort"), weeks != null ? s("accountWeeksValue").replace("{n}", String(weeks)) : NO_READING, weeks != null ? t.muted : null),
      cell(s("accountTotalShort"), life ? fmt(life.total) : NO_READING, life && life.total > 0 ? t.ansi6 ?? t.accent : null),
    ))
    .child(row(
      cell(s("accountNowShort"), hasCycle ? fmt(current) : NO_READING),
      cell(s("accountPeakShort"), fmt(life?.peak ?? 0), life && life.peak > 0 ? t.ansi5 ?? t.accent : null),
    ));
}

function accountDetailCard(g, acct, t, lang, s, idPrefix, panel, { width, height, includeCache }) {
  const busy = panel?.agyBusy ?? null;
  const switchingThis = busy?.kind === "switch" && busy.accountId === acct.id;
  const anyBusy = Boolean(busy);
  const canSwitch = !acct.active && acct.canSwitch && typeof panel?.act?.switchAgyAccount === "function";
  const harness = providerHarness(g.providerId);
  const accent = harness ? agentColor(harness) : t.accent;
  const cycle = acct.plan?.cycle ?? null;
  const life = lifetimePick(acct.plan?.lifetime, includeCache);
  const current = cycle?.isCurrent ? pickTok(cycle, includeCache) : 0;
  const rowKey = `${g.providerId}-pop-${acct.id}`;
  const rows = acct.rows ?? [];
  const status = localizeLimitStatus(acct.status ?? "", lang);
  const C = ACCOUNT_CARD;
  const lineBarW = Math.max(48, Math.min(90, Math.round(width - 290)));

  const lines = rows.length > 0
    ? rows.map((r) => quotaLineOf(r, t, lineBarW))
    : [div().h(QUOTA_LINE_H).whitespace_nowrap().text_size(10).line_height(`${QUOTA_LINE_H}px`)
      .text_color(acct.failed ? levelColor("hot", t) : t.dim)
      .child(acct.failed ? `! ${status}` : NO_READING)];

  // The shell is always opaque; hover only tints the layer inside it, so a
  // card never turns see-through over whatever is behind the flyout.
  const inner = v_flex().id(`${idPrefix}-detail-in-${rowKey}`).size_full()
    .px(12).py(C.padY - 1).gap(C.gap).rounded(7)
    .when(canSwitch && !anyBusy, (el) => el.hover((st) => st.bg(t.hover)))
    // Header: provider icon + account + state badge | reading freshness
    .child(h_flex().w_full().h(C.headerH).flex_none().gap(6).items_center()
      .child(providerIcon(g.providerId, g.icon, t.foreground).size(12))
      .child(div().min_w(0).truncate().text_size(11.5).font_semibold()
        .text_color(acct.active ? t.foreground : t.muted).child(acct.label))
      .when(switchingThis, (el) => el.child(pillTag(s("switchingAccount"), accent)))
      .when(!switchingThis && acct.active, (el) => el.child(pillTag(s("activeAccountNow"), accent, { dot: true })))
      .when(!switchingThis && canSwitch, (el) => el.child(
        div().flex_none().px(5.5).py(0.5).rounded_full().bg(t.raised).border_1().border_color(t.border)
          .text_size(8.5).font_medium().text_color(anyBusy ? t.dim : t.muted).whitespace_nowrap()
          .child(s("clickToSwitch")),
      ))
      .child(div().flex_1())
      .when(status !== "" && !acct.failed, (el) => el.child(
        div().flex_none().whitespace_nowrap().text_size(10).text_color(t.dim).child(status),
      )))
    // Quota lines exactly as the bottom bar draws them | all-time & cycle figures
    .child(h_flex().w_full().flex_1().min_h(0).items_center().gap(10)
      .child(v_flex().flex_none().gap(QUOTA_LINE_GAP).justify_center()
        .opacity(acct.dim ? DIMMED : 1)
        .children(lines))
      .child(div().w(1).h(2 * QUOTA_LINE_H + QUOTA_LINE_GAP).flex_none().bg(t.border))
      .child(statsBlock(life, current, Boolean(cycle?.isCurrent), t, lang, s, Date.now())));

  return div().id(`${idPrefix}-detail-card-${rowKey}`)
    .w(width).h(height).flex_none().overflow_hidden().rounded(8)
    .border_1().border_color(acct.active ? tint(accent, "88") : t.border)
    .bg(t.popover).text_size(12).text_color(t.foreground)
    // In the menu-bar popup the window casts the shadow from what is drawn; a
    // soft drawn shadow there came out as a ragged dark outline.
    .when(!panel?.standalone, (el) => el.shadow_lg())
    .when(tooltipsOn(panel), (el) => el.tooltip(accountTooltip(acct, cycle, life, current, lang, s)))
    .when(canSwitch && !anyBusy, (el) => el.cursor_pointer()
      .hover((st) => st.border_color(tint(accent, "70")))
      .on_click((_e, cx) => panel.act.switchAgyAccount(acct.id, acct.label, cx)))
    .child(inner);
}

/**
 * Renders the vertical stack of floating account cards for a provider, one
 * card per account, each as tall as the provider's own row in the panel.
 * A card draws the account's quota lines the way the bottom bar does, beside
 * its all-time and cycle token figures.
 */
export function accountDetailStack(g, panel, { width = 376, height = 0, idPrefix = "ul" } = {}) {
  const flyout = buildFlyoutAccounts(g, panel?.planAccounts ?? []);
  if (!flyout) return null;
  const { t } = panel;
  const lang = panel.prefs?.language ?? "en";
  const s = tr(lang);
  const includeCache = panel.includeCache !== false;
  const cardH = flyoutCardHeight(flyout, height);
  const cards = flyout.accounts.map((acct) => accountDetailCard(g, acct, t, lang, s, idPrefix, panel, {
    width,
    height: cardH,
    includeCache,
  }));
  const stack = v_flex().id(`${idPrefix}-acct-stack-${g.providerId}`).w(width).gap(8)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .children(cards);
  return flyout.accounts.length > 5 ? stack.max_h(520).overflow_y_scrollbar() : stack;
}

function groupBody(g, t, lang, barW, idPrefix, tips = true) {
  const body = [];
  if (g.age != null) body.push(div().text_size(11).text_color(t.dim).child(localizeLimitStatus(g.age, lang)));
  if (g.rows.length > 0) body.push(v_flex().gap(4).opacity(g.dim ? DIMMED : 1).children(g.rows.map((r) => cardRow(r, g.providerId, t, lang, barW, idPrefix, tips))));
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
  const account = headerAccount(g, t, s, panel, multi);
  return h_flex().id(`${idPrefix}-head-${id}`).gap(6).items_center()
    .when(tooltipsOn(panel) && Boolean(tip), (el) => el.hint(tip))
    .child(providerIcon(id, g.icon, t.foreground))
    .child(div().font_semibold().flex_none().whitespace_nowrap().child(g.name))
    .when(Boolean(account), (e) => e.child(account))
    .when(g.plan != null, (e) => e.child(div().flex_none().whitespace_nowrap().px(5).rounded(4).bg(t.raised).text_size(10).text_color(t.accent).child(g.plan)))
    .when(g.active === true, (e) => e.child(thisSession(t, s)))
    .child(div().flex_1())
    .when(status !== "", (e) => e.child(div().text_size(11).text_color(statusColor)
      .when(g.failed, (label) => label.min_w(0).truncate())
      .when(!g.failed, (label) => label.flex_none().whitespace_nowrap())
      .child(status)))
    .when(Boolean(trailing), (e) => e.child(trailing));
}

function hoverBridgeFor(anchor, content, bridgePad = 10) {
  const wrap = v_flex().child(content);
  if (anchor === "left_center") return wrap.pl(bridgePad);
  if (anchor === "right_center") return wrap.pr(bridgePad);
  if (anchor.startsWith("bottom_")) return wrap.pb(Math.min(12, bridgePad));
  return wrap.pt(Math.min(12, bridgePad));
}

export function limitsGroup(g, _arrows, panel, options = {}) {
  const { t } = panel;
  const lang = panel.prefs?.language ?? "en";
  const s = tr(lang);
  const barW = options.barW ?? PANEL_BAR_W;
  const idPrefix = options.idPrefix ?? "ul";
  const multi = hasMultiAccountSwitcher(g);
  const flyout = buildFlyoutAccounts(g, panel?.planAccounts ?? []);

  // A balance is one number: it sits on the header line instead of a row of its own.
  const balance = g.kind === "balance" && g.balance != null
    ? div().flex_none().font_semibold().text_color(t.foreground)
      .when(tooltipsOn(panel), (el) => el.hint(s(g.valueLabel ?? "accountBalance"))).child(g.balance)
    : null;

  const core = v_flex().w_full().gap(6)
    .child(header(g, t, lang, s, idPrefix, balance, panel, multi))
    .children(groupBody(g, t, lang, barW, idPrefix, tooltipsOn(panel)));

  if (!flyout) {
    const measured = typeof options.measure === "function" ? options.measure(core) : core;
    return options.band ? div().w_full().px(options.band.x).child(measured) : measured;
  }

  // Inside the bottom bar's HoverCard popover (!standalone), the side-by-side
  // flyout is rendered in-flow beside `ul-panel-body` by `limitsPanel` so the
  // outer HoverCard keeps its hover hitbox across both panels.
  if (options.externalFlyout === true) {
    const hoverAct = panel.act;
    const isActive = panel.accountMenu === g.providerId;
    // The row's whole slot (edge to edge of the panel, divider to divider) is
    // both its hover target and, while its flyout is open, its highlight: as
    // tall as the account cards beside it. The panel gives the row no side
    // padding, so the box pads itself (`band.x`) and spans the full width;
    // negative top/bottom margins with matching padding reach the dividers
    // without moving anything. The panel measures the row itself
    // (`options.measure`), not the grown box.
    const band = options.band ?? { top: 0, bottom: 0, x: 0 };
    const measured = typeof options.measure === "function" ? options.measure(core) : core;
    return v_flex().id(`${idPrefix}-group-wrap-${g.providerId}`)
      .w_full().px(band.x).mt(-band.top).pt(band.top).mb(-band.bottom).pb(band.bottom)
      .when(isActive, (el) => el.bg(t.hover))
      .when(typeof hoverAct?.hoverAccountTrigger === "function", (el) => el.on_hover((on, cx) => hoverAct.hoverAccountTrigger(g.providerId, on, cx)))
      .child(measured);
  }

  // Dashboard & standalone menubar popup: native GPUI HoverCard anchored
  // horizontally parallel (`left_center` -> right, `right_center` -> left) on
  // wide surfaces, or vertically inside the narrow 376px menubar window.
  const anchor = options.hoverAnchor ?? "right_center";
  const popW = options.hoverWidth ?? 360;
  const popH = options.hoverHeight ?? 0;
  const bridgePad = options.hoverBridgePad ?? 10;
  const stack = accountDetailStack(g, panel, { width: popW, height: popH, idPrefix });
  if (!stack) return core;

  return HoverCard.new(`${idPrefix}-accounts-${g.providerId}`)
    .anchor(anchor)
    .open_delay(HOVER_OPEN_MS)
    .close_delay(HOVER_CLOSE_MS)
    .trigger(core)
    .content(hoverBridgeFor(anchor, stack, bridgePad));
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
