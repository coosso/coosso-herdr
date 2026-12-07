import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { DIMMED, LEFT_COLUMN_W, NO_READING, PERCENT_COLUMN_W, activeAccountDot, levelColor, limitNumberColor, numberCell, providerIcon, usageBar } from "./kit.js";
import { localizeLimitStatus, localizeTickHint, localizeTimeLeft, localizeWindowLabel, tr } from "../../shared/i18n.js";

const PANEL_BAR_W = 110;

const thisSession = (t, s) => h_flex().gap(4).items_center().flex_none().text_size(10.5).text_color(t.accent)
  .child(activeAccountDot(t)).child(s("thisSessionInline"));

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

function groupBody(g, t, lang, barW, idPrefix) {
  const body = [];
  if (g.age != null) body.push(div().text_size(11).text_color(t.dim).child(localizeLimitStatus(g.age, lang)));
  if (g.rows.length > 0) body.push(v_flex().gap(6).opacity(g.dim ? DIMMED : 1).children(g.rows.map((r) => cardRow(r, g.providerId, t, lang, barW, idPrefix))));
  return body;
}

export function failure(text, t) {
  return div().flex_1().min_w(0).truncate().text_size(11).text_color(levelColor("hot", t)).child(`! ${text}`);
}

export function rightLabel(text, t) {
  return div().flex_1().min_w(0).flex().justify_end()
    .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(text));
}

// A fresh "updated just now / 3 min ago" says nothing the numbers don't; it
// only shows when the reading is stale, failed or still loading. The exact
// age stays in the name's tooltip.
const freshStatus = (g) => !g.failed && !g.dim && typeof g.status === "string" && g.status.startsWith("updated ");

function header(g, t, lang, s, idPrefix = "ul", trailing = null) {
  const id = g.providerId;
  const status = localizeLimitStatus(g.status, lang);
  const showStatus = !freshStatus(g) && (g.failed || g.active !== true);
  return h_flex().id(`${idPrefix}-head-${id}`).gap(6).items_center().tooltip(status)
    .child(providerIcon(id, g.icon, t.foreground))
    .child(div().flex_none().font_semibold().child(g.name))
    .when(g.plan != null, (e) => e.child(div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10).text_color(t.accent).child(g.plan)))
    .when(g.active === true, (e) => e.child(thisSession(t, s)))
    .child(div().flex_1())
    .when(showStatus, (e) => e.child(div().min_w(0).truncate().text_size(11).text_color(g.failed ? levelColor("hot", t) : t.dim).child(status)))
    .when(Boolean(trailing), (e) => e.child(trailing));
}

export function limitsGroup(g, _arrows, panel, options = {}) {
  const { t } = panel;
  const lang = panel.prefs?.language ?? "en";
  const s = tr(lang);
  const barW = options.barW ?? PANEL_BAR_W;
  const idPrefix = options.idPrefix ?? "ul";
  // A balance is one number: it sits on the header line instead of a row of its own.
  const balance = g.kind === "balance" && g.balance != null
    ? div().flex_none().font_semibold().text_color(t.foreground).tooltip(s(g.valueLabel ?? "accountBalance")).child(g.balance)
    : null;
  return v_flex().gap(8).child(header(g, t, lang, s, idPrefix, balance))
    .children(groupBody(g, t, lang, barW, idPrefix));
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
