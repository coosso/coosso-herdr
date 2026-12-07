// Unified, 4-section Settings screen rendered inside the single Usage & Insights tab.
// Combines Language, Bottom Bar & Limits, Popover & Insights preferences, Providers & Quotas,
// Current Session, WebDAV Token History Sync, Herdr Remote Machines, Sources, and JSON config.
import { div, svg } from "gpui-kit";
import { Editor, Input, h_flex, v_flex } from "gpui-base";
import {
  G,
  H,
  R,
  T,
  button,
  card,
  cardHeader,
  controlInput,
  inset,
  mutedText,
  segmented,
  toggleSwitch,
} from "../insights/ui.js";
import { modIcon, providerIcon } from "../limits/ui/kit.js";
import { inPanel, isOnBar } from "../limits/lib/prefs.js";
import { settingsRows } from "../limits/lib/settings.js";
import { formatHour } from "./chart.js";
import { LANGUAGES, localizeWindowLabel, tr } from "./i18n.js";

function settingRow({ title, desc, control, divided = false }, c) {
  return h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.md).py(9)
    .when(divided, (el) => el.border_t(1).border_color(c.border))
    .child(v_flex().flex_1().min_w(200).gap(2)
      .child(div().text_size(12).font_medium().text_color(c.text).child(title))
      .when(Boolean(desc), (el) => el.child(div().text_size(T.small).text_color(c.dim).child(desc))))
    .child(control);
}

function hourStepper({ id, value, onPick }, c) {
  const step = (delta, cx) => onPick((value + delta + 24) % 24, cx);
  return h_flex().id(id).flex_none().gap(2).items_center().p(2).rounded(R.card)
    .bg(c.secondary).border_1().border_color(c.border)
    .child(button(`${id}-dec`, "−", (_e, cx) => step(-1, cx), c, { variant: "ghost", square: true, padding: 0 }))
    .child(div().w(48).flex().justify_center().text_size(T.body).font_medium().text_color(c.text).child(formatHour(value)))
    .child(button(`${id}-inc`, "+", (_e, cx) => step(1, cx), c, { variant: "ghost", square: true, padding: 0 }));
}

function textField(label, state, c) {
  return v_flex().flex_1().min_w(0).gap(4)
    .child(div().text_size(T.small).font_medium().text_color(c.mutedForeground).child(label))
    .child(controlInput(Input.new(state).w_full(), c));
}

function statusPill(row, state, s, c) {
  if (row.reason) {
    return div().px(7).py(2).rounded_full().text_size(10).font_medium()
      .bg(c.card).border_1().border_color(c.border)
      .text_color(row.dim ? c.dim : c.destructive)
      .child(row.reason);
  }
  const plan = state?.report?.status === "ok" && state.report.plan
    ? state.report.plan.charAt(0).toUpperCase() + state.report.plan.slice(1)
    : null;
  if (plan) {
    return div().px(7).py(2).rounded_full().text_size(10).font_medium()
      .bg(c.card).border_1().border_color(c.border).text_color(c.mutedForeground)
      .child(plan);
  }
  if (state?.report?.status === "ok") {
    return h_flex().gap(4).items_center().px(7).py(2).rounded_full()
      .bg(c.card).border_1().border_color(c.border)
      .child(div().size(6).rounded_full().bg(c.done))
      .child(div().text_size(10).text_color(c.mutedForeground).child(s("statusActive")));
  }
  return null;
}

function windowChip(p, w, active, limitsAct, lang, c) {
  const on = w.on;
  return div().id(`ui-win-${p.id}-${w.id}`).px(9).py(4).rounded(R.control).cursor_pointer()
    .border_1().border_color(on ? c.accent : c.border)
    .bg(on ? c.card : c.secondary)
    .opacity(active ? 1 : 0.6)
    .hover((st) => st.bg(c.subtle))
    .on_click((_e, cx) => {
      limitsAct.toggleWindow(p.id, w.id, w.offBarByDefault);
      cx.notify();
    })
    .child(h_flex().gap(6).items_center()
      .child(div().size(12).rounded(3).border_1()
        .border_color(on ? c.accent : c.input)
        .bg(on ? c.accent : c.card)
        .flex().items_center().justify_center()
        .text_size(8.5).text_color(c.accentForeground).child(on ? "✓" : ""))
      .child(div().text_size(11).text_color(on ? c.text : c.mutedForeground).child(localizeWindowLabel(w.long, lang))));
}

function providerCard(row, state, limitsAct, lang, s, c) {
  const p = row.provider;
  const color = row.dim ? c.dim : c.text;
  const pill = statusPill(row, state, s, c);
  const active = row.alwaysShow || row.on || row.inPanel;

  return inset(c, 12, 10)
    .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.md)
      .child(h_flex().flex_1().min_w(180).items_center().gap(10)
        .child(h_flex().size(28).flex_none().rounded(R.control).bg(c.card).border_1().border_color(c.border)
          .items_center().justify_center()
          .child(providerIcon(p.id, p.icon, color)))
        .child(h_flex().flex_1().min_w(0).items_center().gap(8)
          .child(div().text_size(12.5).font_semibold().text_color(color).truncate().child(p.name))
          .when(Boolean(pill), (el) => el.child(pill))))
      .child(h_flex().flex_none().items_center().gap(14)
        .child(h_flex().items_center().gap(6)
          .child(div().text_size(T.small).text_color(c.dim).child(s("alwaysShow")))
          .child(toggleSwitch(`ui-prov-always-${p.id}`, row.alwaysShow, () => limitsAct.toggleAlwaysShow(p.id), c, {
            label: `${s("alwaysShow")} ${p.name}`,
          })))
        .child(h_flex().items_center().gap(6)
          .child(div().text_size(T.small).text_color(c.dim).child(s("panelLabel")))
          .child(toggleSwitch(`ui-prov-panel-${p.id}`, row.inPanel, () => limitsAct.togglePanel(p.id), c, {
            label: `${s("panelLabel")} ${p.name}`,
          })))))
    .when(row.windows.length > 0, (el) => el.child(
      v_flex().w_full().pt(8).gap(6).border_t(1).border_color(c.border)
        .child(div().text_size(9.5).font_medium().text_color(c.dim).child(s("quotaWindows")))
        .child(h_flex().w_full().flex_wrap().gap(6)
          .children(row.windows.map((w) => windowChip(p, w, active, limitsAct, lang, c)))),
    ));
}

function formatSyncStatus(status, busy, savedNote, lang, s, c) {
  if (busy) return { text: s("syncingWebdav"), color: c.mutedForeground };
  if (savedNote) return { text: savedNote, color: c.done };
  if (!status) return { text: s("notSyncedYet"), color: c.dim };
  if (!status.ok) return { text: status.error || s("syncFailed"), color: c.destructive };
  const machines = Array.isArray(status.machines) ? status.machines.length : 1;
  const time = status.at ? new Date(status.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const pushed = status.pushedShards > 0 ? status.pushedShards : 0;
  const pulled = status.pulledShards > 0 ? status.pulledShards : 0;
  if (lang === "zh") {
    const parts = [`${s("syncedAt")}${time ? ` ${time}` : ""}`, `共 ${machines} 台设备`];
    if (pushed > 0) parts.push(`上传 ${pushed} 分片`);
    if (pulled > 0) parts.push(`拉取 ${pulled} 分片`);
    if (status.insertedCalls > 0) parts.push(`新增 ${status.insertedCalls} 条`);
    if (pushed === 0 && pulled === 0 && !status.insertedCalls) parts.push("已是最新");
    return { text: parts.join(" · "), color: c.done };
  }
  const parts = [`${s("syncedAt")}${time ? ` at ${time}` : ""}`, `${machines} machine${machines === 1 ? "" : "s"}`];
  if (pushed > 0) parts.push(`↑${pushed} shard${pushed === 1 ? "" : "s"}`);
  if (pulled > 0) parts.push(`↓${pulled} shard${pulled === 1 ? "" : "s"}`);
  if (status.insertedCalls > 0) parts.push(`+${status.insertedCalls} events`);
  if (pushed === 0 && pulled === 0 && !status.insertedCalls) parts.push("up to date");
  return { text: parts.join(" · "), color: c.done };
}

function generalTab({ c, s, prefs, limitsAct, config, refreshInput, insightsAct }) {
  const dayStart = prefs.dayStartHour ?? config.dayStartHour ?? 0;

  const langCard = card(c).gap(4)
    .child(settingRow({
      title: s("cardLanguageTitle"),
      desc: s("cardLanguageDesc"),
      control: segmented("ui-set-language", LANGUAGES, prefs.language ?? "en", (k, cx) => {
        limitsAct.setLanguage(k, cx);
      }, c),
    }, c));

  const barCard = card(c).gap(4)
    .child(cardHeader(s("cardBarTitle"), s("cardBarDesc"), c))
    .child(v_flex().w_full().pt(4)
      .child(settingRow({
        title: s("quotaDisplay"),
        desc: s("quotaDisplayDesc"),
        control: segmented("ui-set-remaining", [
          { key: "used", label: s("optUsed") },
          { key: "remaining", label: s("optRemaining") },
        ], prefs.showRemaining ? "remaining" : "used", (k) => {
          const want = k === "remaining";
          if (want !== prefs.showRemaining) limitsAct.toggleRemaining();
        }, c),
      }, c))
      .child(settingRow({
        title: s("barAlignment"),
        desc: s("barAlignmentDesc"),
        divided: true,
        control: segmented("ui-set-align", [
          { key: "left", label: s("optLeft") },
          { key: "center", label: s("optCenter") },
          { key: "right", label: s("optRight") },
        ], prefs.barAlign, (k) => {
          if (k !== prefs.barAlign) limitsAct.setBarAlign(k);
        }, c),
      }, c)));

  const insightsCard = card(c).gap(4)
    .child(cardHeader(s("cardInsightsTitle"), s("cardInsightsDesc"), c))
    .child(v_flex().w_full().pt(4)
      .child(settingRow({
        title: s("heatmapPalette"),
        desc: s("heatmapPaletteDesc"),
        control: segmented("ui-set-palette", [
          { key: "blue", label: s("optBlue") },
          { key: "green", label: s("optGreen") },
          { key: "purple", label: s("optPurple") },
        ], config.palette, (k, cx) => insightsAct.setPref((draft) => { draft.palette = k; }, cx), c),
      }, c))
      .child(settingRow({
        title: s("weekStartsOn"),
        desc: s("weekStartsOnDesc"),
        divided: true,
        control: segmented("ui-set-week-start", [
          { key: "0", label: s("optSunday") },
          { key: "1", label: s("optMonday") },
        ], String(config.weekStartsOn), (k, cx) => insightsAct.setPref((draft) => { draft.weekStartsOn = Number(k); }, cx), c),
      }, c))
      .child(settingRow({
        title: s("todayStartsAt"),
        desc: s("todayStartsAtDesc"),
        divided: true,
        control: hourStepper({
          id: "ui-set-day-start",
          value: dayStart,
          onPick: (h, cx) => {
            limitsAct.setDayStartHour(h, cx);
            insightsAct.setPref((draft) => { draft.dayStartHour = h; }, cx);
          },
        }, c),
      }, c))
      .child(settingRow({
        title: s("includeCache"),
        desc: s("includeCacheDesc"),
        divided: true,
        control: toggleSwitch("ui-set-include-cache", config.includeCache, (checked, cx) => {
          insightsAct.setPref((draft) => { draft.includeCache = checked; }, cx);
        }, c, { label: s("includeCache") }),
      }, c))
      .child(settingRow({
        title: s("popoverRange"),
        desc: s("popoverRangeDesc"),
        divided: true,
        control: segmented("ui-set-pop-period", [
          { key: "day", label: s("periodToday") },
          { key: "week", label: s("periodWeek") },
          { key: "month", label: s("periodMonth") },
          { key: "all", label: s("periodAll") },
        ], prefs.insightsPeriod, (k, cx) => limitsAct.setInsightsPeriod(k, cx), c),
      }, c))
      .child(settingRow({
        title: s("popoverMetric"),
        desc: s("popoverMetricDesc"),
        divided: true,
        control: segmented("ui-set-pop-metric", [
          { key: "tokens", label: s("metricTokens") },
          { key: "requests", label: s("metricRequests") },
          { key: "cost", label: s("metricCost") },
        ], prefs.insightsMetric, (k, cx) => limitsAct.setInsightsMetric(k, cx), c),
      }, c))
      .when(Boolean(refreshInput), (el) => el.child(settingRow({
        title: s("autoRefresh"),
        desc: s("autoRefreshDesc"),
        divided: true,
        control: h_flex().gap(G.xs).items_center()
          .child(controlInput(Input.new(refreshInput).w(96), c))
          .child(mutedText(s("unitSec"), c)),
      }, c))));

  return v_flex().w_full().gap(G.lg).children([langCard, barCard, insightsCard]);
}

function providersTab({ c, lang, s, prefs, providerStates, providers, limitsAct }) {
  const rows = settingsRows(prefs, providerStates, providers);
  const showSessionPanel = inPanel(prefs, "session");
  const sessionItems = [
    { id: "context", label: s("sessionContext"), icon: "gauge", desc: s("sessionContextDesc") },
    { id: "calls", label: s("sessionCalls"), icon: "calls", desc: s("sessionCallsDesc") },
    { id: "compactions", label: s("sessionCompactions"), icon: "compactions", desc: s("sessionCompactionsDesc") },
  ];

  const providersCard = card(c).gap(G.md)
    .child(cardHeader(s("cardProvidersTitle"), s("cardProvidersDesc"), c))
    .child(v_flex().w_full().gap(G.sm)
      .children(rows.map((row) => providerCard(row, providerStates[row.provider.id], limitsAct, lang, s, c))));

  const sessionCard = card(c).gap(G.md)
    .child(h_flex().w_full().items_center().justify_between().gap(G.md)
      .child(cardHeader(s("cardSessionTitle"), s("cardSessionDesc"), c))
      .child(h_flex().items_center().gap(G.sm)
        .child(div().text_size(T.small).text_color(c.mutedForeground).child(s("showInPanel")))
        .child(toggleSwitch("ui-set-session-panel", showSessionPanel, () => limitsAct.togglePanel("session"), c, {
          label: s("showInPanel"),
        }))))
    .child(inset(c, 12, 0).py(2)
      .children(sessionItems.map((item, idx) => h_flex().w_full().items_center().justify_between().gap(G.md).py(9)
        .when(idx > 0, (el) => el.border_t(1).border_color(c.border))
        .child(h_flex().flex_1().min_w(0).items_center().gap(10)
          .child(h_flex().size(24).flex_none().rounded(5).bg(c.card).border_1().border_color(c.border)
            .items_center().justify_center()
            .child(svg(modIcon(item.icon)).size(12).text_color(c.mutedForeground)))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().text_size(12).font_medium().text_color(c.text).child(item.label))
            .child(div().text_size(T.small).text_color(c.dim).child(item.desc))))
        .child(h_flex().flex_none().items_center().gap(6)
          .child(div().text_size(T.small).text_color(c.dim).child(s("barLabel")))
          .child(toggleSwitch(`ui-set-session-${item.id}`, isOnBar(prefs, item.id), () => limitsAct.toggleOnBar(item.id), c, {
            label: `${item.label} ${s("barLabel")}`,
          }))))));

  return v_flex().w_full().gap(G.lg).children([providersCard, sessionCard]);
}

function syncSourcesTab({ c, lang, s, sync, syncAct, remoteMachinesCard, sourcesCard, scanCard }) {
  const enabled = sync?.config?.enabled === true;
  const inputs = sync?.inputs;
  const busy = sync?.busy === true;
  const statusLine = formatSyncStatus(sync?.status, busy, sync?.savedNote, lang, s, c);

  const webdavCard = card(c).gap(G.md)
    .child(h_flex().w_full().items_center().justify_between().gap(G.md)
      .child(cardHeader(s("cardWebdavTitle"), s("cardWebdavDesc"), c))
      .child(h_flex().flex_none().items_center().gap(G.sm)
        .child(div().text_size(T.small).text_color(c.mutedForeground).child(s("autoSync")))
        .child(toggleSwitch("ui-set-webdav-on", enabled, (_next, cx) => syncAct.toggleEnabled(cx), c, {
          label: s("autoSync"),
        }))))
    .when(!inputs, (el) => el.child(mutedText(s("loadingSync"), c)))
    .when(Boolean(inputs), (el) => el.child(v_flex().w_full().gap(G.sm)
      .child(textField(s("webdavUrl"), inputs.url, c))
      .child(h_flex().w_full().gap(G.sm)
        .child(textField(s("username"), inputs.username, c))
        .child(textField(s("password"), inputs.password, c)))
      .child(h_flex().w_full().gap(G.sm).items_end()
        .child(textField(s("machineName"), inputs.machine, c))
        .when(Boolean(sync?.config?.machineId), (el) => el.child(
          v_flex().flex_none().gap(4)
            .child(div().text_size(T.small).font_medium().text_color(c.mutedForeground).child(s("deviceId")))
            .child(div().h(H.control).px(10).flex().items_center().rounded(R.control)
              .bg(c.secondary).border_1().border_color(c.border)
              .text_size(T.small).text_color(c.dim).child(sync.config.machineId)),
        )))
      .child(h_flex().w_full().pt(4).flex_wrap().items_center().justify_between().gap(G.md)
        .child(div().flex_1().min_w(180).text_size(T.small).text_color(statusLine.color).truncate().child(statusLine.text))
        .child(h_flex().flex_none().gap(G.xs).items_center()
          .child(button("ui-set-webdav-save", s("save"), (_e, cx) => syncAct.save(cx), c, { variant: "outline", disabled: busy }))
          .child(button("ui-set-webdav-now", busy ? s("syncing") : s("syncNow"), (_e, cx) => syncAct.syncNow(cx), c, { variant: "primary", disabled: busy }))))));

  const children = [webdavCard];
  if (remoteMachinesCard) children.push(remoteMachinesCard);
  if (sourcesCard) children.push(sourcesCard);
  if (scanCard) children.push(scanCard);
  return v_flex().w_full().gap(G.lg).children(children);
}

function advancedTab({ c, s, configEditor, saveError, saveMessage, saving, busy, insightsAct }) {
  return card(c).gap(G.sm)
    .child(h_flex().w_full().flex_wrap().gap(G.sm).items_center().justify_between()
      .child(cardHeader(s("cardJsonTitle"), s("cardJsonDesc"), c))
      .child(h_flex().flex_wrap().gap(G.xs)
        .child(button("ui-config-format", s("format"), (_e, cx) => insightsAct.format(cx), c, { variant: "outline" }))
        .child(button("ui-config-reset", s("reset"), (_e, cx) => insightsAct.reset(cx), c, { variant: "ghost" }))))
    .when(Boolean(configEditor), (el) => el.child(
      Editor.new(configEditor).w_full().h(340).rounded(R.control).border_1().border_color(c.input),
    ))
    .child(h_flex().w_full().flex_wrap().gap(G.md).items_center().justify_between()
      .child(v_flex().flex_1().min_w(0).gap(2)
        .when(Boolean(saveError), (el) => el.child(div().text_size(T.body).text_color(c.destructive).child(saveError)))
        .when(Boolean(saveMessage), (el) => el.child(div().text_size(T.body).text_color(c.done).child(saveMessage))))
      .child(button("ui-config-save", saving ? s("saving") : s("saveConfig"), (_e, cx) => insightsAct.save(cx), c, {
        disabled: busy,
        variant: "primary",
      })));
}

export function renderUnifiedSettings(ctx) {
  const { c, prefs, section, onSelectSection, configDirty, saving, busy, saveError, saveMessage, insightsAct } = ctx;
  const lang = prefs?.language ?? "en";
  const s = tr(lang);
  const fullCtx = { ...ctx, lang, s };
  const sections = [
    { key: "general", label: s("secGeneral") },
    { key: "providers", label: s("secProviders") },
    { key: "sync", label: s("secSync") },
    { key: "advanced", label: s("secAdvanced") },
  ];

  let body;
  if (section === "providers") body = providersTab(fullCtx);
  else if (section === "sync") body = syncSourcesTab(fullCtx);
  else if (section === "advanced") body = advancedTab(fullCtx);
  else body = generalTab(fullCtx);

  return v_flex().w_full().gap(G.lg)
    .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.sm)
      .child(segmented("ui-settings-section", sections, section, (key, cx) => onSelectSection(key, cx), c))
      .when(configDirty || Boolean(saveError) || Boolean(saveMessage), (el) => el.child(
        h_flex().items_center().gap(G.sm)
          .when(Boolean(saveError), (e) => e.child(div().text_size(T.small).text_color(c.destructive).child(saveError)))
          .when(!saveError && Boolean(saveMessage), (e) => e.child(div().text_size(T.small).text_color(c.done).child(saveMessage)))
          .when(configDirty, (e) => e.child(
            button("ui-settings-save-top", saving ? s("saving") : s("saveChanges"), (_ev, cx) => insightsAct.save(cx), c, {
              disabled: busy,
              variant: "primary",
            }),
          )),
      )))
    .child(body)
    .child(div().px(2).pb(G.sm).text_size(T.small).text_color(c.dim).child(s("dataNote")));
}
