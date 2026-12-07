// Unified, 4-section Settings screen rendered inside the single Usage Monitor tab.
// Combines Language, Bottom Bar & Limits, Popover & Stats preferences, Providers & Quotas,
// Current Session, WebDAV Token Ledger Sync, Herdr Remote Machines, Sources, and JSON config.
import { div, svg } from "gpui-kit";
import { Button, Editor, Input, Popover, h_flex, v_flex } from "gpui-base";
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
} from "../stats/ui.js";
import { modIcon, providerIcon } from "../limits/ui/kit.js";
import { inPanel, isOnBar, isShown } from "../limits/lib/prefs.js";
import { settingsRows } from "../limits/lib/settings.js";
import { API_QUOTA_GROUPS, isApiQuota } from "../limits/lib/quota-groups.js";
import { apiVendorOf, defaultApiAccounts } from "../limits/lib/api-accounts.js";
import { formatHour } from "./chart.js";
import { LANGUAGES, localizeLimitStatus, localizeWindowLabel, tr } from "./i18n.js";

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

function textField(label, state, c, action = null, readOnly = false) {
  const input = controlInput(Input.new(state).accessibility_label(label).disabled(readOnly).flex_1().min_w(0), c);
  return v_flex().flex_1().min_w(0).gap(4)
    .child(div().text_size(T.small).font_medium().text_color(c.mutedForeground).child(label))
    .child(h_flex().w_full().items_center().gap(G.xs).child(input)
      .when(action !== null, (el) => el.child(action)));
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
  return h_flex().id(`ui-win-${p.id}-${w.id}`).h(H.compact).px(8).gap(6).items_center().rounded(R.control).cursor_pointer()
    .border_1().border_color(on ? c.accent : c.border)
    .bg(on ? c.card : c.secondary)
    .opacity(active ? 1 : 0.6)
    .hover((st) => st.bg(c.subtle))
    .on_click((_e, cx) => {
      limitsAct.toggleWindow(p.id, w.id, w.offBarByDefault);
      cx.notify();
    })
    .child(div().size(12).flex_none().rounded(3).border_1()
      .border_color(on ? c.accent : c.input)
      .bg(on ? c.accent : c.card)
      .flex().items_center().justify_center()
      .text_size(8.5).text_color(c.accentForeground).child(on ? "✓" : ""))
    .child(div().text_size(11).text_color(on ? c.text : c.mutedForeground).child(localizeWindowLabel(w.long, lang)));
}

function labeledToggle(id, label, checked, onChange, c, a11y) {
  return h_flex().flex_none().items_center().gap(6)
    .child(div().text_size(T.small).text_color(c.dim).child(label))
    .child(toggleSwitch(id, checked, onChange, c, { label: a11y }));
}

// One line per account: identity on a fixed-width column so the window chips
// line up across rows, chips in the middle, and the two switches on the right.
// Toggling anything only recolours; no row changes height.
function accountRow(row, state, limitsAct, lang, s, c, divided) {
  const p = row.provider;
  const color = row.dim ? c.dim : c.text;
  const pill = statusPill(row, state, s, c);
  const active = row.alwaysShow || row.on || row.inPanel;

  return h_flex().w_full().items_center().gap(G.md).py(10)
    .when(divided, (el) => el.border_t(1).border_color(c.border))
    .child(h_flex().w(200).flex_none().min_w(0).items_center().gap(10)
      .child(h_flex().size(26).flex_none().rounded(R.control).bg(c.card).border_1().border_color(c.border)
        .items_center().justify_center()
        .child(providerIcon(p.id, p.icon, color)))
      .child(div().min_w(0).text_size(12.5).font_semibold().text_color(color).truncate().child(p.name))
      .when(Boolean(pill), (el) => el.child(div().flex_none().child(pill))))
    .child(h_flex().flex_1().min_w(0).flex_wrap().gap(6)
      .children(row.windows.map((w) => windowChip(p, w, active, limitsAct, lang, c))))
    .child(h_flex().flex_none().items_center().gap(14)
      .child(labeledToggle(`ui-prov-always-${p.id}`, s("alwaysShow"), row.alwaysShow,
        () => limitsAct.toggleAlwaysShow(p.id), c, `${s("alwaysShow")} ${p.name}`))
      .child(labeledToggle(`ui-prov-panel-${p.id}`, s("panelLabel"), row.inPanel,
        () => limitsAct.togglePanel(p.id), c, `${s("panelLabel")} ${p.name}`)));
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

function generalTab({ c, s, prefs, limitsAct, config, refreshInput, statsAct }) {
  const dayStart = prefs.dayStartHour ?? config.dayStartHour ?? 0;

  const barCard = card(c).gap(4)
    .child(cardHeader(s("cardBarTitle"), s("cardBarDesc"), c))
    .child(v_flex().w_full().pt(4)
      .child(settingRow({
        title: s("cardLanguageTitle"),
        desc: s("cardLanguageDesc"),
        control: segmented("ui-set-language", LANGUAGES, prefs.language ?? "en", (k, cx) => {
          limitsAct.setLanguage(k, cx);
        }, c),
      }, c))
      .child(settingRow({
        title: s("quotaDisplay"),
        desc: s("quotaDisplayDesc"),
        divided: true,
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

  const statsCard = card(c).gap(4)
    .child(cardHeader(s("cardStatsTitle"), s("cardStatsDesc"), c))
    .child(v_flex().w_full().pt(4)
      .child(settingRow({
        title: s("heatmapPalette"),
        desc: s("heatmapPaletteDesc"),
        control: segmented("ui-set-palette", [
          { key: "blue", label: s("optBlue") },
          { key: "green", label: s("optGreen") },
          { key: "purple", label: s("optPurple") },
        ], config.palette, (k, cx) => statsAct.setPref((draft) => { draft.palette = k; }, cx), c),
      }, c))
      .child(settingRow({
        title: s("weekStartsOn"),
        desc: s("weekStartsOnDesc"),
        divided: true,
        control: segmented("ui-set-week-start", [
          { key: "0", label: s("optSunday") },
          { key: "1", label: s("optMonday") },
        ], String(config.weekStartsOn), (k, cx) => statsAct.setPref((draft) => { draft.weekStartsOn = Number(k); }, cx), c),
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
            statsAct.setPref((draft) => { draft.dayStartHour = h; }, cx);
          },
        }, c),
      }, c))
      .child(settingRow({
        title: s("includeCache"),
        desc: s("includeCacheDesc"),
        divided: true,
        control: toggleSwitch("ui-set-include-cache", config.includeCache, (checked, cx) => {
          statsAct.setPref((draft) => { draft.includeCache = checked; }, cx);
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
        ], prefs.statsPeriod, (k, cx) => limitsAct.setStatsPeriod(k, cx), c),
      }, c))
      .child(settingRow({
        title: s("popoverMetric"),
        desc: s("popoverMetricDesc"),
        divided: true,
        control: segmented("ui-set-pop-metric", [
          { key: "tokens", label: s("metricTokens") },
          { key: "requests", label: s("metricRequests") },
          { key: "cost", label: s("metricCost") },
        ], prefs.statsMetric, (k, cx) => limitsAct.setStatsMetric(k, cx), c),
      }, c))
      .when(Boolean(refreshInput), (el) => el.child(settingRow({
        title: s("autoRefresh"),
        desc: s("autoRefreshDesc"),
        divided: true,
        control: h_flex().gap(G.xs).items_center()
          .child(controlInput(Input.new(refreshInput).w(96), c))
          .child(mutedText(s("unitSec"), c)),
      }, c))));

  return v_flex().w_full().gap(G.lg).children([barCard, statsCard]);
}

// A Popover trigger: no on_click of its own, so the popover alone owns the press.
function popTrigger(id, label, c, variant = "outline") {
  const ghost = variant === "ghost";
  return Button.new(id).h(H.compact + 4).px(10).items_center().justify_center().rounded(R.control).cursor_pointer()
    .accessibility_label(label)
    .when(ghost, (el) => el.border_0())
    .when(!ghost, (el) => el.bg(c.card).border_1().border_color(c.border))
    .hover((st) => st.bg(c.subtle))
    .focus((st) => st.border_color(c.ring))
    .child(div().text_size(T.body).font_medium().text_color(ghost ? c.mutedForeground : c.text).child(label));
}

function apiConfigured(p, providerKeys, providerStates) {
  const saved = providerKeys.get(p.id)?.saved;
  const source = providerStates[p.id]?.report?.keySource;
  return Boolean(saved ?? (source === "saved")) || source === "environment";
}

// The reading on the right of a key's row: balance, remaining windows, the
// error, or "not configured". Always one line, truncated.
function apiReading(p, ctx, configured) {
  const { c, lang, s, providerStates } = ctx;
  const report = providerStates[p.id]?.report;
  if (!configured) return mutedText(s("apiKeyNotSet"), c);
  if (report?.keySource && report.status !== "ok") {
    const text = localizeLimitStatus(report.message, lang);
    return div().max_w(320).truncate().text_size(T.small).text_color(c.destructive).tooltip(text).child(text);
  }
  if (report?.balance) {
    return h_flex().items_center().gap(G.xs).child(mutedText(s(report.valueLabel ?? "accountBalance"), c))
      .child(div().text_size(12.5).font_semibold().text_color(c.text).child(report.balance));
  }
  const text = (report?.windows ?? []).map((w) =>
    `${localizeWindowLabel(w.long, lang)} ${s("optRemaining")} ${Math.max(0, 100 - w.percent)}%`).join(" · ");
  return div().max_w(320).truncate().text_size(T.small).text_color(c.mutedForeground).child(text || "…");
}

// The edit / add form, shown inside a popover so nothing on the page moves.
function apiKeyForm(id, vendor, ctx, { adding = false, isDefault = false } = {}) {
  const { c, s, prefs, providerKeys, limitsAct } = ctx;
  const field = providerKeys.get(id);
  if (!field) return div();
  const busy = Boolean(field.busy);
  const visibilityLabel = s(field.revealed ? "providerKeyHide" : "providerKeyShow");
  const eye = button(`ui-provider-key-visibility-${id}`,
    svg(modIcon(field.revealed ? "eye-off" : "eye")).size(16).text_color(c.mutedForeground),
    (_e, cx) => ctx.toggleProviderKey(id, cx), c, { square: true, tooltip: visibilityLabel, variant: "ghost" });
  const error = field.message === "providerKeyRequired" || field.message === "saveFailed";

  return v_flex().w(400).p(G.md).gap(G.md).rounded(R.card).bg(c.popover).border_1().border_color(c.border)
    .child(h_flex().w_full().items_center().gap(G.sm)
      .when(adding, (el) => el.child(button("ui-api-back", "←", (_e, cx) => ctx.cancelApiProvider(id, cx), c,
        { variant: "ghost", square: true, disabled: busy, tooltip: s("apiKeyChooseVendor") })))
      .child(providerIcon(vendor.id, vendor.icon, c.text).size(18))
      .child(div().flex_1().min_w(0).truncate().text_size(T.card).font_semibold().text_color(c.text).child(vendor.name)))
    .child(textField(s("apiKeyName"), field.nameInput, c, null, busy))
    .child(textField(s("providerKey"), field.input, c, eye, busy))
    .when(!adding, (el) => el.child(h_flex().w_full().items_center().gap(G.lg)
      .when(isDefault, (row) => row.child(labeledToggle(`ui-api-provider-bar-${id}`, s("barLabel"), isShown(prefs, id),
        () => limitsAct.toggleProvider(id), c, `${s("barLabel")} ${vendor.name}`)))
      .child(labeledToggle(`ui-api-provider-panel-${id}`, s("panelLabel"), inPanel(prefs, id),
        () => limitsAct.togglePanel(id), c, `${s("panelLabel")} ${vendor.name}`))))
    .when(error, (el) => el.child(div().text_size(T.small).text_color(c.destructive).child(s(field.message))))
    .child(h_flex().w_full().items_center().justify_between().gap(G.sm).pt(G.xs)
      .child(h_flex().when(!adding && field.saved === true, (el) => el.child(button(`ui-api-remove-${id}`,
        div().text_size(T.body).font_medium().text_color(c.destructive).child(s("apiKeyRemove")),
        (_e, cx) => ctx.saveProviderKey(id, true, cx), c, { variant: "ghost", disabled: busy }))))
      .child(h_flex().items_center().gap(G.xs)
        .child(button(`ui-api-cancel-${id}`, s("cancel"), (_e, cx) => ctx.setApiPopover(null, cx), c,
          { variant: "outline", disabled: busy }))
        .child(button(`ui-api-save-${id}`, busy ? s("saving") : s("save"),
          (_e, cx) => ctx.saveProviderKey(id, false, cx), c, { variant: "primary", disabled: busy }))));
}

function apiVendorPicker(ctx) {
  const { c, s, apiCatalog } = ctx;
  return v_flex().w(280).p(G.xs).gap(2).rounded(R.card).bg(c.popover).border_1().border_color(c.border)
    .child(div().px(8).pt(6).pb(2).text_size(T.small).font_medium().text_color(c.mutedForeground).child(s("apiKeyChooseVendor")))
    .children(API_QUOTA_GROUPS.map(({ id, label }) => v_flex().gap(2)
      .child(div().px(8).pt(6).text_size(T.label).font_medium().text_color(c.dim).child(s(label)))
      .children(apiCatalog.filter((p) => p.quotaGroup === id).map((p) => Button.new(`ui-api-choose-${p.id}`)
        .w_full().h(30).px(8).gap(G.sm).items_center().justify_start().rounded(R.control).cursor_pointer()
        .accessibility_label(p.name)
        .hover((st) => st.bg(c.subtle))
        .on_click((_e, cx) => ctx.chooseApiProvider(p.id, cx))
        .child(providerIcon(p.id, p.icon, c.text).size(16))
        .child(div().text_size(T.body).text_color(c.text).child(p.name))))));
}

function apiPopover(id, trigger, content, ctx, anchor = "top_right") {
  const open = ctx.apiPopover === id;
  return Popover.new(`ui-api-pop-${id}`).anchor(anchor).trigger(trigger)
    .open(open)
    .on_open_change((next, cx) => ctx.setApiPopover(next ? id : null, cx))
    .when(open, (el) => el.content(content()));
}

// One fixed-height line per key. Editing happens in a popover anchored to
// the row's Edit button, so the list never grows, shrinks or scrolls.
function apiAccountRow(p, vendor, ctx, isDefault, divided) {
  const { c, s, providerKeys, providerStates } = ctx;
  const report = providerStates[p.id]?.report;
  const configured = apiConfigured(p, providerKeys, providerStates);
  const env = report?.keySource === "environment" && providerKeys.get(p.id)?.saved !== true;
  const name = p.accountName || (env ? s("providerKeyEnvName") : s("apiKeyUnnamed"));
  const tag = (text) => div().flex_none().px(6).py(1).rounded_full().bg(c.card).border_1().border_color(c.border)
    .text_size(T.small).text_color(c.mutedForeground).child(text);

  return h_flex().w_full().h(44).items_center().gap(G.md).px(12)
    .when(divided, (el) => el.border_t(1).border_color(c.border))
    .child(h_flex().flex_1().min_w(0).items_center().gap(G.sm)
      .child(providerIcon(vendor.id, vendor.icon, c.text).size(18))
      .child(div().flex_none().text_size(12.5).font_semibold().text_color(c.text).child(vendor.name))
      .child(div().min_w(0).truncate().text_size(12.5).text_color(c.mutedForeground).child(name))
      .when(isDefault && configured, (el) => el.child(tag(s("apiKeyDefault"))))
      .when(env, (el) => el.child(tag(s("apiKeyEnvTag")))))
    .child(div().flex_none().child(apiReading(p, ctx, configured)))
    .child(h_flex().flex_none().items_center().gap(G.xs)
      .when(configured && !isDefault, (el) => el.child(button(`ui-api-default-${p.id}`, s("apiKeySetDefault"),
        (_e, cx) => ctx.defaultApiProvider(p.id, cx), c, { variant: "ghost" })))
      .child(apiPopover(p.id, popTrigger(`ui-api-edit-${p.id}`, s("apiKeyEdit"), c),
        () => apiKeyForm(p.id, vendor, ctx, { isDefault }), ctx)));
}

function apiProvidersTab(ctx) {
  const { c, s, providers, apiCatalog, providerKeys, providerStates, apiDraft } = ctx;
  const configured = (p) => apiConfigured(p, providerKeys, providerStates);
  const defaults = defaultApiAccounts(providers, configured);
  const visible = providers.filter((p) => isApiQuota(p) && (p.id !== apiVendorOf(p) || configured(p)));
  const draftVendor = apiDraft && apiCatalog.find((p) => p.id === apiDraft.vendor);
  const addContent = () => (draftVendor
    ? apiKeyForm(apiDraft.id, draftVendor, ctx, { adding: true })
    : apiVendorPicker(ctx));

  return card(c).gap(G.md)
    .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.sm)
      .child(cardHeader(s("quotaApi"), s("cardApiProvidersDesc"), c))
      .child(apiPopover("add", popTrigger("ui-add-api-key", `+ ${s("addApiKey")}`, c), addContent, ctx)))
    .when(visible.length === 0, (el) => el.child(mutedText(s("quotaApiEmpty"), c)))
    .children(API_QUOTA_GROUPS.map(({ id, label }) => {
      const accounts = apiCatalog.filter((vendor) => vendor.quotaGroup === id)
        .flatMap((vendor) => visible.filter((p) => apiVendorOf(p) === vendor.id).map((p) => [p, vendor]));
      if (accounts.length === 0) return null;
      return v_flex().w_full().gap(G.xs)
        .child(div().text_size(T.small).font_medium().text_color(c.dim).child(s(label)))
        .child(v_flex().w_full().rounded(R.control).bg(c.muted).border_1().border_color(c.border)
          .children(accounts.map(([p, vendor], index) =>
            apiAccountRow(p, vendor, ctx, defaults.get(vendor.id) === p.id, index > 0))));
    }).filter(Boolean));
}

function providersTab(ctx) {
  const { c, lang, s, prefs, providerStates, providers, limitsAct } = ctx;
  const rows = settingsRows(prefs, providerStates, providers.filter((p) => !isApiQuota(p)));
  const showSessionPanel = inPanel(prefs, "session");
  const sessionItems = [
    { id: "context", label: s("sessionContext"), icon: "gauge", desc: s("sessionContextDesc") },
    { id: "calls", label: s("sessionCalls"), icon: "calls", desc: s("sessionCallsDesc") },
    { id: "compactions", label: s("sessionCompactions"), icon: "compactions", desc: s("sessionCompactionsDesc") },
  ];

  const providersCard = card(c).gap(G.md)
    .child(cardHeader(s("quotaAgentSubscriptions"), s("cardProvidersDesc"), c))
    .child(inset(c, 12, 0).py(2)
      .children(rows.map((row, index) => accountRow(row, providerStates[row.provider.id], limitsAct, lang, s, c, index > 0))));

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
        .child(textField(s("password"), inputs.password, c, button("ui-set-webdav-reveal",
          svg(modIcon(inputs.passwordRevealed ? "eye-off" : "eye")).size(16).text_color(c.mutedForeground),
          (_e, cx) => syncAct.togglePassword(cx), c,
          { square: true, variant: "ghost", tooltip: s(inputs.passwordRevealed ? "passwordHide" : "passwordShow") }))))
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

function advancedTab({ c, s, configEditor, saveError, saveMessage, saving, busy, statsAct }) {
  return card(c).gap(G.sm)
    .child(h_flex().w_full().flex_wrap().gap(G.sm).items_center().justify_between()
      .child(cardHeader(s("cardJsonTitle"), s("cardJsonDesc"), c))
      .child(h_flex().flex_wrap().gap(G.xs)
        .child(button("ui-config-format", s("format"), (_e, cx) => statsAct.format(cx), c, { variant: "outline" }))
        .child(button("ui-config-reset", s("reset"), (_e, cx) => statsAct.reset(cx), c, { variant: "ghost" }))))
    .when(Boolean(configEditor), (el) => el.child(
      Editor.new(configEditor).w_full().h(340).rounded(R.control).border_1().border_color(c.input),
    ))
    .child(h_flex().w_full().flex_wrap().gap(G.md).items_center().justify_between()
      .child(v_flex().flex_1().min_w(0).gap(2)
        .when(Boolean(saveError), (el) => el.child(div().text_size(T.body).text_color(c.destructive).child(saveError)))
        .when(Boolean(saveMessage), (el) => el.child(div().text_size(T.body).text_color(c.done).child(saveMessage))))
      .child(button("ui-config-save", saving ? s("saving") : s("saveConfig"), (_e, cx) => statsAct.save(cx), c, {
        disabled: busy,
        variant: "primary",
      })));
}

export function renderUnifiedSettings(ctx) {
  const { c, prefs, section, onSelectSection, configDirty, saving, busy, saveError, saveMessage, statsAct } = ctx;
  const lang = prefs?.language ?? "en";
  const s = tr(lang);
  const fullCtx = { ...ctx, lang, s };
  const sections = [
    { key: "general", label: s("secGeneral") },
    { key: "providers", label: s("quotaAgentSubscriptions") },
    { key: "api", label: s("quotaApi") },
    { key: "sync", label: s("secSync") },
    { key: "advanced", label: s("secAdvanced") },
  ];

  let body;
  if (section === "providers") body = providersTab(fullCtx);
  else if (section === "api") body = apiProvidersTab(fullCtx);
  else if (section === "sync") body = syncSourcesTab(fullCtx);
  else if (section === "advanced") body = advancedTab(fullCtx);
  else body = generalTab(fullCtx);

  const bar = h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.sm)
      .child(segmented("ui-settings-section", sections, section, (key, cx) => onSelectSection(key, cx), c))
      .when(configDirty || Boolean(saveError) || Boolean(saveMessage), (el) => el.child(
        h_flex().items_center().gap(G.sm)
          .when(Boolean(saveError), (e) => e.child(div().text_size(T.small).text_color(c.destructive).child(saveError)))
          .when(!saveError && Boolean(saveMessage), (e) => e.child(div().text_size(T.small).text_color(c.done).child(saveMessage)))
          .when(configDirty, (e) => e.child(
            button("ui-settings-save-top", saving ? s("saving") : s("saveChanges"), (_ev, cx) => statsAct.save(cx), c, {
              disabled: busy,
              variant: "primary",
            }),
          )),
      ));
  return {
    bar,
    body: v_flex().w_full().gap(G.lg)
      .child(body)
      .child(div().px(2).pb(G.sm).text_size(T.small).text_color(c.dim).child(s("dataNote"))),
  };
}
