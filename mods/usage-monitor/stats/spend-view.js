// The Stats dashboard's Spend section: month pace, cost split, cache use per
// tool, the costliest sessions and projects, and spend by hour of the week.
// Rendering only; the numbers come from stats/spend.js in the Node helper.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { DEFAULT_SOURCES, dayLabel, formatCompact, formatCost, formatCostCompact, formatDuration, formatInt, intensityLevel } from "./analytics.js";
import { G, R, T, card, cardHeader, metaLabel, mutedText } from "./ui.js";
import { modelDisplayName, rangeLabel, tr } from "../shared/i18n.js";

const PACE_HEIGHT = 72;
const HOUR_CELL_H = 14;
const CARD_BASIS = 380;
const PART_KEYS = ["output", "cacheRead", "cacheWrite", "input", "other"];
const TOOL_NAMES = Object.fromEntries(DEFAULT_SOURCES.map((source) => [source.id, source.label]));
const WEEKDAYS = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  zh: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"],
};

const pct = (ratio) => `${Math.round((Number(ratio) || 0) * 100)}%`;
const pad = (value) => String(value).padStart(2, "0");

export function toolName(id) {
  const key = String(id ?? "");
  if (TOOL_NAMES[key]) return TOOL_NAMES[key];
  if (key === "copilot") return "Copilot";
  return key ? key[0].toUpperCase() + key.slice(1) : "Unknown";
}

function weekdayNames(weekStartsOn, lang) {
  const names = WEEKDAYS[lang] ?? WEEKDAYS.en;
  return weekStartsOn === 1 ? [...names.slice(1), names[0]] : names;
}

/** Token-part colors from the theme's ANSI set, so they follow light and dark. */
export function partColors(t, c) {
  return {
    output: t.ansi5 ?? c.accent,
    cacheRead: t.ansi6 ?? c.mutedForeground,
    cacheWrite: t.ansi3 ?? c.dim,
    input: t.ansi4 ?? c.accent,
    other: c.dim,
  };
}

/** A horizontal bar of `value` out of `max`, drawn with flex ratios. */
function ratioBar(value, max, color, c, height = 6) {
  const filled = Math.max(0, Number(value) || 0);
  const rest = Math.max(0, (Number(max) || 0) - filled);
  return h_flex().flex_1().min_w(0).h(height).rounded(height / 2).bg(c.muted).overflow_hidden()
    .when(filled > 0, (el) => el.child(div().h_full().flex_grow(Math.max(0.0001, filled)).bg(color)))
    .when(rest > 0, (el) => el.child(div().h_full().flex_grow(rest)));
}

/**
 * Stacked parts in one bar; `max` leaves empty track for shorter rows. In a
 * row the bar takes the free width; `full` makes it span a column instead
 * (flex_1 there would grow its height from zero).
 */
function stackedBar(parts, colors, c, { height = 6, max = null, tooltip = null, full = false } = {}) {
  const total = PART_KEYS.reduce((sum, key) => sum + (parts[key] ?? 0), 0);
  const rest = max !== null ? Math.max(0, max - total) : 0;
  return h_flex().when(full, (el) => el.w_full()).when(!full, (el) => el.flex_1()).min_w(0).h(height).rounded(height / 2).bg(c.muted).overflow_hidden()
    .children(PART_KEYS.filter((key) => (parts[key] ?? 0) > 0).map((key) => {
      const bar = div().h_full().flex_grow(parts[key]).bg(colors[key]);
      return tooltip ? bar.tooltip(tooltip(key, parts[key])) : bar;
    }))
    .when(rest > 0, (el) => el.child(div().h_full().flex_grow(rest)));
}

function figure(label, value, note, c, { color = null, noteColor = null, tooltip = null } = {}) {
  return v_flex().flex_1().min_w(110).gap(2)
    .child(metaLabel(label, c).truncate())
    .child(div().text_size(18).font_semibold().text_color(color ?? c.text).truncate()
      .when(Boolean(tooltip), (el) => el.tooltip(tooltip)).child(value))
    .when(Boolean(note), (el) => el.child(div().text_size(T.small).text_color(noteColor ?? c.dim).truncate().child(note)));
}

function changeNote(now, before, s, c) {
  if (!(before > 0)) return { text: s("spendNoLastMonth"), color: c.dim };
  const change = (now - before) / before;
  const arrow = change >= 0 ? "↑" : "↓";
  // Spending more is the warning direction here.
  return {
    text: `${s("spendLastMonthSame")} ${formatCost(before)} · ${arrow}${Math.abs(Math.round(change * 100))}%`,
    color: change > 0.1 ? c.destructive : change < -0.1 ? c.done : c.dim,
  };
}

export function paceCard(pace, ctx) {
  const { c, lang } = ctx;
  const s = tr(lang);
  const today = pace.days.find((day) => day.today);
  const elapsed = pace.days.length - pace.remainingDays;
  const change = pace.hasLastMonth ? changeNote(pace.toDate, pace.lastToDate, s, c) : { text: s("spendNoLastMonth"), color: c.dim };
  const max = Math.max(pace.dailyAverage, ...pace.days.map((day) => day.cost));
  const barHeight = (value) => (max > 0 && value > 0 ? Math.max(2, Math.round((value / max) * PACE_HEIGHT)) : 0);

  const column = (day) => {
    const projected = day.future && pace.dailyAverage > 0;
    const value = projected ? pace.dailyAverage : day.cost;
    const label = dayLabel(day.day, { lang });
    const tip = projected
      ? `${label} · ${s("spendProjected")} ${formatCost(pace.dailyAverage)}`
      : `${label} · ${formatCost(day.cost)}`;
    const height = barHeight(value);
    return v_flex().flex_1().min_w(0).h(PACE_HEIGHT).justify_end().tooltip(tip)
      .when(height > 0, (el) => el.child(div().w_full().h(height).rounded_t(2)
        .when(projected, (bar) => bar.bg(c.muted).border_1().border_color(c.border))
        .when(!projected, (bar) => bar.bg(c.accent).opacity(day.today ? 1 : 0.55))));
  };
  const axis = pace.days.map((day, index) => div().flex_1().min_w(0).text_size(9).text_color(c.dim).whitespace_nowrap()
    .child(index % 7 === 0 ? String(index + 1) : ""));

  return card(c).gap(G.md)
    .child(cardHeader(s("spendPaceTitle"), `${pace.month} · ${s("spendDaysIn").replace("{n}", formatInt(elapsed))}`, c))
    .child(h_flex().w_full().flex_wrap().gap(G.lg).items_start()
      .child(figure(s("spendToDate"), formatCost(pace.toDate), change.text, c, { noteColor: change.color }))
      .child(figure(s("spendForecast"), pace.dailyAverage > 0 ? formatCost(pace.forecast) : "—",
        pace.averageDays > 0
          ? s("spendForecastNote").replace("{n}", formatInt(pace.averageDays)).replace("{avg}", formatCost(pace.dailyAverage))
          : s("spendForecastWaiting"), c))
      .child(figure(s("spendLastMonth"), pace.hasLastMonth ? formatCost(pace.lastTotal) : "—",
        pace.hasLastMonth && pace.lastTotal > 0 && pace.dailyAverage > 0
          ? `${s("spendForecastVs")} ${(pace.forecast / pace.lastTotal).toFixed(1)}×`
          : pace.lastMonth, c))
      .child(figure(s("spendToday"), formatCost(today?.cost ?? 0),
        pace.dailyAverage > 0 ? `${s("spendDailyAverage")} ${formatCost(pace.dailyAverage)}` : "", c)))
    .child(v_flex().w_full().gap(4)
      .child(h_flex().w_full().gap(2).items_end().children(pace.days.map(column)))
      .child(h_flex().w_full().gap(2).children(axis)));
}

export function compositionCard(composition, ctx) {
  const { c, lang, colors } = ctx;
  const s = tr(lang);
  const total = composition.cost;
  const partLabel = (key) => s(`spendPart_${key}`);
  const legend = PART_KEYS.filter((key) => composition.parts[key] > 0).map((key) => h_flex().items_center().gap(6)
    .child(div().size(8).flex_none().rounded_full().bg(colors[key]))
    .child(div().text_size(T.small).text_color(c.mutedForeground).child(partLabel(key)))
    .child(div().text_size(T.small).font_medium().text_color(c.text).child(formatCost(composition.parts[key])))
    .child(div().text_size(T.small).text_color(c.dim).child(pct(composition.parts[key] / total))));
  const maxModel = composition.models[0]?.cost ?? 0;
  const modelRow = (model) => {
    const name = modelDisplayName(model.name, lang);
    return h_flex().w_full().items_center().gap(G.sm)
      .child(div().w(132).flex_none().truncate().text_size(T.body).text_color(c.text).tooltip(name).child(name))
      .child(stackedBar(model.parts, colors, c, {
        max: maxModel,
        tooltip: (key, value) => `${name} · ${partLabel(key)} ${formatCost(value)} · ${pct(value / model.cost)}`,
      }))
      .child(div().w(64).flex_none().text_size(T.body).font_medium().text_color(c.text).text_right().child(formatCostCompact(model.cost, lang)));
  };

  return card(c).flex_basis(CARD_BASIS).flex_grow(1).gap(G.md)
    .child(cardHeader(s("spendCompositionTitle"), `${rangeLabel(ctx.period, lang)} · ${formatCost(total)}`, c))
    .when(total <= 0, (el) => el.child(mutedText(s("spendNothing"), c, T.body)))
    .when(total > 0, (el) => el
      .child(stackedBar(composition.parts, colors, c, {
        height: 10,
        full: true,
        tooltip: (key, value) => `${partLabel(key)} · ${formatCost(value)} · ${pct(value / total)}`,
      }))
      .child(h_flex().w_full().flex_wrap().gap_x(G.lg).gap_y(G.xs).children(legend))
      .when(composition.saved > 0, (inner) => inner.child(div().text_size(T.small).text_color(c.done)
        .tooltip(s("spendSavedTip"))
        .child(s("spendSaved").replace("{amount}", formatCost(composition.saved)))))
      .child(v_flex().w_full().gap(G.sm).pt(G.xs).border_t(1).border_color(c.border)
        .child(metaLabel(s("spendByModel"), c).pt(G.sm))
        .children(composition.models.map(modelRow))));
}

export function toolsCard(tools, ctx) {
  const { c, lang, t } = ctx;
  const s = tr(lang);
  const tone = (rate) => (rate === null ? c.dim : rate >= 0.9 ? c.done : rate >= 0.7 ? (t.ansi3 ?? c.accent) : c.destructive);
  const maxCost = Math.max(0, ...tools.map((tool) => tool.cost));
  const row = (tool) => {
    const rate = tool.hitRate;
    const tip = [
      `${toolName(tool.name)}`,
      `${s("spendPart_cacheRead")} ${formatCompact(tool.cacheRead, lang)}`,
      `${s("spendPart_input")} ${formatCompact(tool.input, lang)}`,
      `${s("spendPart_cacheWrite")} ${formatCompact(tool.cacheWrite, lang)}`,
      tool.saved > 0 ? s("spendSaved").replace("{amount}", formatCost(tool.saved)) : null,
    ].filter(Boolean).join(" · ");
    return h_flex().w_full().items_center().gap(G.sm).tooltip(tip)
      .child(div().w(96).flex_none().truncate().text_size(T.body).text_color(c.text).child(toolName(tool.name)))
      .child(ratioBar(rate ?? 0, 1, tone(rate), c))
      .child(div().w(48).flex_none().text_right().text_size(T.body).font_medium().text_color(tone(rate))
        .child(rate === null ? "—" : `${(rate * 100).toFixed(rate >= 0.995 ? 1 : 0)}%`))
      .child(div().w(56).flex_none().text_right().text_size(T.small).text_color(c.dim)
        .child(maxCost > 0 ? formatCostCompact(tool.cost, lang) : ""));
  };
  return card(c).flex_basis(CARD_BASIS).flex_grow(1).gap(G.md)
    .child(cardHeader(s("spendCacheTitle"), s("spendCacheSubtitle"), c))
    .when(tools.length === 0, (el) => el.child(mutedText(s("spendNothing"), c, T.body)))
    .children(tools.map(row));
}

function startLabel(session, lang) {
  if (!session.firstMs) return dayLabel(session.firstDay, { lang });
  const date = new Date(session.firstMs);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function sessionsCard(sessions, ctx) {
  const { c, lang } = ctx;
  const s = tr(lang);
  const entries = sessions.entries;
  const half = Math.ceil(entries.length / 2);
  const row = (session, index) => {
    const model = modelDisplayName(session.model, lang) + (session.otherModels > 0 ? ` +${session.otherModels}` : "");
    const details = [
      model,
      startLabel(session, lang),
      session.durationMs > 0 ? formatDuration(session.durationMs, lang) : null,
      `${formatInt(session.requests)} ${s("unitRequests")}`,
      session.hitRate === null ? null : `${s("spendHit")} ${pct(session.hitRate)}`,
    ].filter(Boolean).join(" · ");
    const tip = [session.project !== "unknown" ? session.project : null, session.machine, session.id].filter(Boolean).join("\n");
    return h_flex().w_full().items_center().gap(G.sm).py(6).border_b(1).border_color(c.border).tooltip(tip)
      .child(div().w(20).flex_none().text_size(T.body).text_color(c.dim).child(`${index + 1}.`))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().min_w(0).items_center().gap(6)
          .child(div().min_w(0).truncate().text_size(12).font_medium().text_color(c.text)
            .child(session.projectName ?? s("spendUnknownProject")))
          .child(div().flex_none().px(5).rounded(4).bg(c.secondary).text_size(9.5).text_color(c.mutedForeground)
            .child(toolName(session.harness))))
        .child(div().text_size(10).text_color(c.dim).truncate().child(details)))
      .child(v_flex().flex_none().items_end().gap(1)
        .child(div().text_size(12).font_semibold().text_color(c.text).child(formatCost(session.cost)))
        .child(div().text_size(T.small).text_color(c.dim).child(pct(session.share))));
  };
  const column = (items, offset) => v_flex().flex_basis(300).flex_grow(1).min_w(0)
    .children(items.map((session, index) => row(session, index + offset)));
  const subtitle = [
    rangeLabel(ctx.period, lang),
    `${formatInt(sessions.count)} ${s("unitSessions")}`,
    entries.length > 1 ? s("spendTopShare").replace("{n}", formatInt(entries.length)).replace("{share}", pct(sessions.topShare)) : null,
    sessions.count > 1 ? `${s("spendMedian")} ${formatCost(sessions.median)}` : null,
  ].filter(Boolean).join(" · ");
  return card(c).gap(G.md)
    .child(cardHeader(s("spendSessionsTitle"), subtitle, c))
    .when(entries.length === 0, (el) => el.child(mutedText(s("spendNoSessions"), c, T.body)))
    .when(entries.length > 0, (el) => el.child(h_flex().w_full().flex_wrap().items_start().gap_x(G.xl)
      .child(column(entries.slice(0, half), 0))
      .when(entries.length > half, (inner) => inner.child(column(entries.slice(half), half)))));
}

export function projectsCard(projects, ctx) {
  const { c, lang } = ctx;
  const s = tr(lang);
  const max = projects.entries[0]?.cost ?? 0;
  const row = (project) => h_flex().w_full().items_center().gap(G.sm).tooltip(project.paths.join("\n"))
    .child(v_flex().w(132).flex_none().min_w(0).gap(1)
      .child(div().truncate().text_size(T.body).font_medium().text_color(c.text).child(project.name))
      .child(div().truncate().text_size(9.5).text_color(c.dim)
        .child(`${formatInt(project.sessions)} ${s("unitSessions")} · ${s("spendDays").replace("{n}", formatInt(project.days))}`)))
    .child(ratioBar(project.cost, max, c.accent, c, 8))
    .child(v_flex().w(64).flex_none().items_end().gap(1)
      .child(div().text_size(T.body).font_medium().text_color(c.text).child(formatCostCompact(project.cost, lang)))
      .child(div().text_size(9.5).text_color(c.dim).child(pct(project.share))));
  const more = projects.count - projects.entries.length;
  const footer = [
    more > 0 ? s("spendMoreProjects").replace("{n}", formatInt(more)) : null,
    projects.unknown > 0 ? s("spendUnknownCost").replace("{amount}", formatCost(projects.unknown)) : null,
  ].filter(Boolean).join(" · ");
  return card(c).flex_basis(CARD_BASIS).flex_grow(1).gap(G.md)
    .child(cardHeader(s("spendProjectsTitle"), `${rangeLabel(ctx.period, lang)} · ${formatInt(projects.count)} ${s("spendProjectsUnit")}`, c))
    .when(projects.entries.length === 0, (el) => el.child(mutedText(s("spendNothing"), c, T.body)))
    .children(projects.entries.map(row))
    .when(Boolean(footer), (el) => el.child(mutedText(footer, c)));
}

export function hoursCard(hours, ctx) {
  const { c, lang, heatColor } = ctx;
  const s = tr(lang);
  const names = weekdayNames(hours.weekStartsOn, lang);
  const summary = hours.peak
    ? [
      s("spendPeak").replace("{day}", names[hours.peak.weekday]).replace("{hour}", pad(hours.peak.hour)),
      s("spendNight").replace("{share}", pct(hours.nightShare)),
    ].join(" · ")
    : s("spendNothing");
  const cell = (weekday, hour) => {
    const value = hours.cells[weekday][hour];
    const level = intensityLevel(value, hours.max);
    return div().flex_1().min_w(0).h(HOUR_CELL_H).rounded(3).bg(level > 0 ? heatColor(level) : c.muted)
      .tooltip(`${names[weekday]} ${pad(hour)}:00–${pad((hour + 1) % 24)}:00 · ${formatCost(value)}`);
  };
  const label = (text) => div().w(30).flex_none().text_size(9).text_color(c.dim).child(text);
  const axis = Array.from({ length: 24 }, (_, hour) => div().flex_1().min_w(0).text_size(9).text_color(c.dim)
    .whitespace_nowrap().child(hour % 6 === 0 ? String(hour) : ""));
  return card(c).flex_basis(CARD_BASIS).flex_grow(1).gap(G.md)
    .child(cardHeader(s("spendHoursTitle"), summary, c))
    .child(v_flex().w_full().gap(3)
      .children(names.map((name, weekday) => h_flex().w_full().items_center().gap(3)
        .child(label(name))
        .children(Array.from({ length: 24 }, (_, hour) => cell(weekday, hour)))))
      .child(h_flex().w_full().gap(3).child(label("")).children(axis)));
}

/** The section body below its header. */
export function spendBody(spend, ctx) {
  const { c, lang } = ctx;
  const s = tr(lang);
  // Imported daily rollups have no session, project or hour; say where the
  // detailed views start when the chosen period reaches past it.
  const partial = spend.hasRollups && spend.detailStart && (!spend.range.start || spend.range.start < spend.detailStart);
  return v_flex().w_full().gap(G.md)
    .child(paceCard(spend.pace, ctx))
    .child(h_flex().w_full().flex_wrap().items_start().gap(G.md)
      .child(compositionCard(spend.composition, ctx))
      .child(toolsCard(spend.tools, ctx)))
    .child(sessionsCard(spend.sessions, ctx))
    .child(h_flex().w_full().flex_wrap().items_start().gap(G.md)
      .child(projectsCard(spend.projects, ctx))
      .child(hoursCard(spend.hours, ctx)))
    .when(Boolean(partial), (el) => el.child(mutedText(
      s("spendDetailFrom").replace("{day}", dayLabel(spend.detailStart, { lang })), c)));
}
