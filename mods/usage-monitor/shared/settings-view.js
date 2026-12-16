// Unified, 4-section Settings screen rendered inside the single Usage Monitor tab.
// Combines Language, Bottom Bar & Limits, Popover & Stats preferences, Providers & Quotas,
// Current Session, WebDAV Token Ledger Sync, Sources, and JSON config.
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
import { activeAccountDot, modIcon, providerIcon } from "../limits/ui/kit.js";
import { apiOnBar, byOrder, inPanel, isOnBar, sectionOrder } from "../limits/lib/prefs.js";
import { NOT_INSTALLED, settingsRows } from "../limits/lib/settings.js";
import { API_QUOTA_GROUPS, isApiQuota } from "../limits/lib/quota-groups.js";
import { apiVendorOf, defaultApiAccounts } from "../limits/lib/api-accounts.js";
import { shared } from "herdr";
import { KEY_ZONE } from "./zone.js";
import { ago } from "../limits/lib/format.js";
import { LANGUAGES, localizeLimitStatus, localizeWindowLabel, tr } from "./i18n.js";
import "../stats/hint.js"; // adds .hint(text) to elements

function settingRow({ title, desc, control, divided = false }, c) {
  return h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.md).py(9)
    .when(divided, (el) => el.border_t(1).border_color(c.border))
    .child(v_flex().flex_1().min_w(200).gap(2)
      .child(div().text_size(12).font_medium().text_color(c.text).child(title))
      .when(Boolean(desc), (el) => el.child(div().text_size(T.small).text_color(c.dim).child(desc))))
    .child(control);
}

// Zones offered in the picker; any other zone set elsewhere (another
// machine, the CLI) is listed too while it is in use.
const TIME_ZONES = [
  ["America/Los_Angeles", "洛杉矶"],
  ["America/Denver", "丹佛"],
  ["America/Chicago", "芝加哥"],
  ["America/New_York", "纽约"],
  ["Europe/London", "伦敦"],
  ["Europe/Berlin", "柏林"],
  ["Asia/Shanghai", "上海"],
  ["Asia/Hong_Kong", "香港"],
  ["Asia/Tokyo", "东京"],
  ["Asia/Singapore", "新加坡"],
  ["Australia/Sydney", "悉尼"],
  ["UTC", "UTC"],
];

const zoneName = (id, lang) => {
  const known = TIME_ZONES.find(([zone]) => zone === id);
  return lang === "zh" && known && known[1] !== id ? `${known[1]} · ${id}` : id;
};

function timeZonePicker(ctx) {
  const { c, s, lang, limitsAct } = ctx;
  const zone = shared(KEY_ZONE);
  const setting = zone?.setting ?? "";
  const system = zone?.system ?? zone?.id ?? "";
  const label = setting ? zoneName(setting, lang) : `${s("timeZoneSystem")}${system ? ` (${system})` : ""}`;
  const ids = TIME_ZONES.map(([id]) => id);
  if (setting && !ids.includes(setting)) ids.push(setting);
  const choices = [{ id: "", label: `${s("timeZoneSystem")}${system ? ` (${system})` : ""}` }, ...ids.map((id) => ({ id, label: zoneName(id, lang) }))];
  const content = () => v_flex().id("ui-zone-list").w(300).max_h(360).overflow_y_scroll().p(G.xs).gap(2)
    .rounded(R.card).bg(c.popover).border_1().border_color(c.border)
    .children(choices.map((choice) => {
      const on = choice.id === setting;
      return Button.new(`ui-zone-${choice.id || "system"}`)
        .w_full().h(30).px(8).items_center().justify_start().rounded(R.control).cursor_pointer()
        .accessibility_label(choice.label)
        .when(on, (el) => el.bg(c.subtle))
        .hover((st) => st.bg(c.subtle))
        .on_click((_e, cx) => {
          ctx.setApiPopover(null, cx);
          if (!on) limitsAct.setTimeZone(choice.id, cx);
        })
        .child(div().text_size(T.body).text_color(c.text).when(on, (el) => el.font_medium()).child(choice.label));
    }));
  return apiPopover("zone", popTrigger("ui-zone-pick", label, c), content, ctx);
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

// One line per subscription, accounts and API keys alike: who it is on a
// fixed-width column, its quota windows or reading in the middle, its own
// actions, then the same two switches in the same place on every row.
// Toggling only recolours; no row changes height.
function subscriptionRow({ id, icon, title, subtitle = null, tags = [], middle = null, actions = null,
  onBar, onToggleBar, panel, onTogglePanel, dim = false, divided = false, a11yName, sort }, s, c) {
  const color = dim ? c.dim : c.text;
  return sort.item(h_flex().id(`ui-sub-${id}`).w_full().min_h(44).items_center().gap(G.md).pl(4).pr(12).py(6)
    .when(divided, (el) => el.border_t(1).border_color(c.border)), id)
    .child(h_flex().flex_none().items_center().gap(6)
      .child(sort.grip(id, a11yName))
      .child(h_flex().w(260).flex_none().min_w(0).items_center().gap(10)
      .child(h_flex().size(26).flex_none().rounded(R.control).bg(c.card).border_1().border_color(c.border)
        .items_center().justify_center().child(icon(color)))
      .child(div().flex_none().text_size(12.5).font_semibold().text_color(color).child(title))
      .when(Boolean(subtitle), (el) => el.child(div().min_w(0).truncate().text_size(12.5).text_color(c.mutedForeground).child(subtitle)))
      .children(tags.filter(Boolean).map((tag) => div().flex_none().child(tag)))))
    .child(h_flex().flex_1().min_w(0).flex_wrap().items_center().gap(6).when(Boolean(middle), (el) => el.child(middle)))
    .when(Boolean(actions), (el) => el.child(h_flex().flex_none().items_center().gap(G.xs).child(actions)))
    .child(h_flex().flex_none().items_center().gap(14)
      .child(labeledToggle(`ui-sub-bar-${id}`, s("alwaysShow"), onBar, onToggleBar, c, `${s("alwaysShow")} ${a11yName}`))
      .child(labeledToggle(`ui-sub-panel-${id}`, s("panelLabel"), panel, onTogglePanel, c, `${s("panelLabel")} ${a11yName}`)));
}

const CLEAR = "#00000000";

// What the person sees of a list's order: the saved order, or the live one
// while one of its items is being dragged.
function displayOrder(items, list, ctx, idOf = (item) => item.id) {
  const live = ctx.subDrag?.list === list ? ctx.subDrag.ids : null;
  return byOrder(byOrder(items, ctx.prefs.order, idOf), live, idOf);
}

// Drag-to-reorder for one list: "agents", "api" or "sections". Every item
// keeps a handle slot, so showing the handle on hover moves nothing; the
// dragged item lifts (tint + shadow) and the others slide as it passes them.
function sortable(ctx, list, ids) {
  const { c, s, reorder, subHover, subDrag } = ctx;
  const dragging = subDrag?.list === list ? subDrag : null;
  const lifted = (id) => dragging?.id === id;
  return {
    lifted,
    grip: (id, name, hoverKey = `${list}:${id}`) => {
      const shown = lifted(id) || (!subDrag && subHover === hoverKey);
      return h_flex().id(`ui-grip-${list}-${id}`).w(14).h(24).flex_none().items_center().justify_center()
        .rounded(4).cursor_grab()
        .accessibility_label(`${s("dragToReorder")} ${name}`)
        .hover((el) => el.bg(c.subtle))
        .on_mouse_down("left", (_event, cx) => {
          cx.stop_propagation();
          reorder.start(list, id, ids, cx);
        })
        .child(svg(modIcon("grip")).size(12).text_color(lifted(id) ? c.text : shown ? c.mutedForeground : CLEAR));
    },
    // A row shows its handle when hovered; a block shows its own only on its
    // label line (hoverKey null here), not whenever a row inside is hovered.
    item: (el, id, hoverKey = `${list}:${id}`) => el
      .when(Boolean(hoverKey), (e) => e.on_hover((on, cx) => reorder.hover(hoverKey, on, cx)))
      .when(Boolean(dragging), (e) => e.on_window_mouse_move((event) => reorder.track(id, event.bounds)))
      .when(lifted(id), (e) => e.bg(c.selected).rounded(R.control).shadow_md()),
  };
}

function subscriptionList(rows, c) {
  return v_flex().w_full().rounded(R.control).bg(c.muted).border_1().border_color(c.border).children(rows);
}

function resolveAgyAccounts(ctx) {
  const report = ctx.providerStates?.agy?.report ?? ctx.providerStates?.agy?.lastGood ?? null;
  const listed = ctx.agyAccounts?.ok ? ctx.agyAccounts : null;
  const reportAccounts = Array.isArray(report?.accounts) ? report.accounts : [];
  const listedAccounts = Array.isArray(listed?.accounts) ? listed.accounts : [];
  const byId = new Map();
  for (const a of reportAccounts) byId.set(a.id, a);

  const source = listedAccounts.length > 0 ? listedAccounts : reportAccounts;
  const accounts = source.map((a) => {
    const live = byId.get(a.id);
    const windows = live?.windows ?? (Array.isArray(a.lastQuota?.buckets) ? a.lastQuota.buckets.map((b) => ({
      id: b.id,
      long: b.id === "gemini-5h" ? "5-hour" : b.id === "gemini-weekly" ? "Weekly" : b.id,
      percent: Math.round((1 - b.remaining_fraction) * 100),
      offBarByDefault: b.id.startsWith("3p-"),
    })) : []);
    return {
      id: a.id,
      label: a.label || a.email || a.name || a.id,
      active: Boolean(listed ? a.active : live?.active),
      windows,
    };
  });
  return {
    accounts,
    canSwitch: listed ? listed.canSwitch !== false : report?.canSwitch !== false,
    uncollectedLogin: listed?.uncollectedLogin ?? report?.uncollectedLogin ?? null,
  };
}

function agyQuotaSummary(acct, prefs, lang, s) {
  const remaining = prefs?.showRemaining === true;
  const visible = (acct.windows ?? []).filter((w) => !w.offBarByDefault).slice(0, 2);
  if (visible.length === 0) return null;
  return visible.map((w) => {
    const used = Math.min(100, Math.max(0, w.percent));
    const val = remaining ? 100 - used : used;
    const label = localizeWindowLabel(w.long, lang);
    return remaining ? `${label} ${s("optRemaining")} ${val}%` : `${label} ${val}%`;
  }).join(" · ");
}

function agyAccountsPopover(p, ctx) {
  const { c, lang, s, prefs, limitsAct, agyBusy, agyAccountError } = ctx;
  const info = resolveAgyAccounts(ctx);
  const busy = agyBusy ?? null;
  const adding = busy?.kind === "add";

  return v_flex().w(430).p(G.md).gap(G.sm).rounded(R.card).bg(c.popover).border_1().border_color(c.border)
    .child(h_flex().w_full().items_center().justify_between().gap(G.sm)
      .child(h_flex().items_center().gap(G.sm).min_w(0)
        .child(providerIcon(p.id, p.icon, c.text).size(18))
        .child(div().truncate().text_size(T.card).font_semibold().text_color(c.text).child(s("agyAccountsTitle"))))
      .child(button("ui-agy-add-account", adding ? s("addingAccount") : `+ ${s("addAccount")}`,
        (_e, cx) => limitsAct.addAgyAccount(cx), c, { variant: "outline", disabled: Boolean(busy) })))
    .when(Boolean(info.uncollectedLogin), (el) => el.child(
      h_flex().w_full().items_center().justify_between().gap(G.sm).px(10).py(7).rounded(R.control)
        .bg(c.muted).border_1().border_color(c.border)
        .child(div().flex_1().min_w(0).truncate().text_size(T.small).text_color(c.mutedForeground)
          .child(s("agyImportCurrentPrompt").replace("{account}", info.uncollectedLogin)))
        .child(button("ui-agy-import-current", s("agyImportCurrent"),
          (_e, cx) => limitsAct.importCurrentAgyAccount(cx), c, { variant: "outline", disabled: Boolean(busy) })),
    ))
    .child(info.accounts.length === 0
      ? div().w_full().px(12).py(12).rounded(R.control).bg(c.muted).border_1().border_color(c.border)
        .child(mutedText(s("agyNoAccounts"), c))
      : inset(c, 0, 0).children(info.accounts.map((acct, idx) => {
        const switchingThis = busy?.kind === "switch" && busy.accountId === acct.id;
        const summary = agyQuotaSummary(acct, prefs, lang, s);
        return h_flex().id(`ui-agy-acct-${acct.id}`).w_full().items_center().justify_between().gap(G.sm).px(10).py(8)
          .when(idx > 0, (rowEl) => rowEl.border_t(1).border_color(c.border))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(h_flex().items_center().gap(6).min_w(0)
              .child(acct.active
                ? activeAccountDot(c)
                : div().size(6).rounded(3).border_1().border_color(c.dim).flex_none())
              .child(div().min_w(0).truncate().text_size(12).font_medium()
                .text_color(acct.active ? c.text : c.mutedForeground).child(acct.label)))
            .when(Boolean(summary), (col) => col.child(
              div().pl(12).truncate().text_size(T.small).text_color(c.dim).child(summary),
            )))
          .child(h_flex().flex_none().items_center().gap(G.xs)
            .when(acct.active, (actions) => actions.child(
              div().px(7).py(2).rounded_full().bg(c.card).border_1().border_color(c.border)
                .text_size(10).font_medium().text_color(c.accent).child(s("activeAccount")),
            ))
            .when(!acct.active && info.canSwitch, (actions) => actions.child(
              button(`ui-agy-switch-${acct.id}`, switchingThis ? s("switchingAccount") : s("switchAccount"),
                (_e, cx) => limitsAct.switchAgyAccount(acct.id, acct.label, cx), c,
                { variant: "outline", disabled: Boolean(busy) }),
            ))
            .child(button(`ui-agy-remove-${acct.id}`,
              div().text_size(T.small).font_medium().text_color(c.destructive).child(s("apiKeyRemove")),
              (_e, cx) => limitsAct.removeAgyAccount(acct.id, cx), c,
              { variant: "ghost", disabled: Boolean(busy), tooltip: s("agyRemoveTip") })));
      })))
    .when(Boolean(agyAccountError), (el) => el.child(
      div().text_size(T.small).text_color(c.destructive).child(agyAccountError),
    ))
    .child(div().text_size(T.small).text_color(c.dim).child(s("agyAccountsNote")));
}

function accountRows(ctx) {
  const { c, lang, s, prefs, providerStates, providers, limitsAct } = ctx;
  const ordered = displayOrder(providers.filter((p) => !isApiQuota(p)), "agents", ctx);
  const sort = sortable(ctx, "agents", ordered.map((p) => p.id));
  const agyInfo = resolveAgyAccounts(ctx);
  return settingsRows(prefs, providerStates, ordered).map((row, index) => {
    const p = row.provider;
    const active = row.alwaysShow || row.on || row.inPanel;
    const isAgy = p.id === "agy";
    const agyCount = isAgy ? agyInfo.accounts.length : 0;
    const pill = isAgy && agyCount >= 2 && !row.reason
      ? h_flex().gap(4).items_center().px(7).py(2).rounded_full()
        .bg(c.card).border_1().border_color(c.border)
        .child(div().size(6).rounded_full().bg(providerStates[p.id]?.report?.status === "ok" ? c.done : c.dim))
        .child(div().text_size(10).text_color(c.mutedForeground).child(s("agyAccountsCount").replace("{n}", String(agyCount))))
      : statusPill(row, providerStates[p.id], s, c);
    const agyActions = isAgy && row.reason !== NOT_INSTALLED
      ? apiPopover("agy-accounts", popTrigger("ui-agy-accounts", s("manageAccounts"), c),
        () => agyAccountsPopover(p, ctx), ctx)
      : null;
    return subscriptionRow({
      id: p.id,
      icon: (color) => providerIcon(p.id, p.icon, color),
      title: p.name,
      tags: [pill],
      middle: row.windows.length > 0 ? h_flex().flex_wrap().gap(6).children(row.windows.map((w) => windowChip(p, w, active, limitsAct, lang, c))) : null,
      actions: agyActions,
      onBar: row.alwaysShow,
      onToggleBar: () => limitsAct.toggleAlwaysShow(p.id),
      panel: row.inPanel,
      onTogglePanel: () => limitsAct.togglePanel(p.id),
      dim: row.dim,
      divided: index > 0,
      a11yName: p.name,
      sort,
    }, s, c);
  });
}

function formatSyncStatus(status, busy, savedNote, lang, s, c) {
  if (busy) return { text: s("syncingWebdav"), color: c.mutedForeground };
  if (savedNote) return { text: savedNote, color: c.done };
  if (!status) return { text: s("notSyncedYet"), color: c.dim };
  if (!status.ok) return { text: status.error || s("syncFailed"), color: c.destructive };
  const machines = Array.isArray(status.machines) ? status.machines.length : 1;
  // Relative age ("5 min ago") reads faster than a clock time and stays
  // meaningful across days.
  const atMs = status.at ? new Date(status.at).getTime() : NaN;
  const syncedLabel = Number.isFinite(atMs)
    ? localizeLimitStatus(`synced ${ago(atMs / 1000, Date.now() / 1000)}`, lang)
    : s("syncedAt");
  const label = lang === "zh" ? syncedLabel : syncedLabel.charAt(0).toUpperCase() + syncedLabel.slice(1);
  const pushed = status.pushedShards > 0 ? status.pushedShards : 0;
  const pulled = status.pulledShards > 0 ? status.pulledShards : 0;
  const quotasPulled = (status.mergedQuotas > 0 ? status.mergedQuotas : 0) + (status.rehydratedQuotas > 0 ? status.rehydratedQuotas : 0);
  const quotasPushed = status.pushedQuotas > 0 ? status.pushedQuotas : 0;
  const metaChanged = Boolean(
    status.manualMarksChanged || status.manualMarksPushed
    || status.pricingUpdated > 0 || status.pricingPushed
    || status.settingsChanged || status.timeZoneChanged,
  );
  if (lang === "zh") {
    const parts = [label, `共 ${machines} 台设备`];
    if (pushed > 0) parts.push(`上传 ${pushed} 分片`);
    if (pulled > 0) parts.push(`拉取 ${pulled} 分片`);
    if (status.insertedCalls > 0) parts.push(`新增 ${status.insertedCalls} 条`);
    if (quotasPulled > 0) parts.push(`同步 ${quotasPulled} 条配额`);
    else if (quotasPushed > 0) parts.push(`上传 ${quotasPushed} 条配额`);
    if (pushed === 0 && pulled === 0 && !status.insertedCalls && quotasPulled === 0 && quotasPushed === 0 && !metaChanged) parts.push("已是最新");
    return { text: parts.join(" · "), color: c.done };
  }
  const parts = [label, `${machines} machine${machines === 1 ? "" : "s"}`];
  if (pushed > 0) parts.push(`↑${pushed} shard${pushed === 1 ? "" : "s"}`);
  if (pulled > 0) parts.push(`↓${pulled} shard${pulled === 1 ? "" : "s"}`);
  if (status.insertedCalls > 0) parts.push(`+${status.insertedCalls} events`);
  if (quotasPulled > 0) parts.push(`↓${quotasPulled} quotas`);
  else if (quotasPushed > 0) parts.push(`↑${quotasPushed} quotas`);
  if (pushed === 0 && pulled === 0 && !status.insertedCalls && quotasPulled === 0 && quotasPushed === 0 && !metaChanged) parts.push("up to date");
  return { text: parts.join(" · "), color: c.done };
}

function generalTab(ctx) {
  const { c, s, prefs, limitsAct, config, refreshInput, statsAct } = ctx;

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
        title: s("timeZone"),
        desc: s("timeZoneDesc"),
        divided: true,
        control: timeZonePicker(ctx),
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
          { key: "all", label: s("periodAll") },
          { key: "month", label: s("periodMonth") },
          { key: "week", label: s("periodWeek") },
          { key: "day", label: s("periodToday") },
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
    return div().max_w(320).truncate().text_size(T.small).text_color(c.destructive).hint(text).child(text);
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
function apiKeyForm(id, vendor, ctx, { adding = false } = {}) {
  const { c, s, providerKeys } = ctx;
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

function apiRows(ctx) {
  const { c, s, prefs, providers, apiCatalog, providerKeys, providerStates, limitsAct, lang } = ctx;
  const configured = (p) => apiConfigured(p, providerKeys, providerStates);
  const defaults = defaultApiAccounts(providers, configured);
  const visible = providers.filter((p) => isApiQuota(p) && (p.id !== apiVendorOf(p) || configured(p)));
  const ordered = displayOrder(API_QUOTA_GROUPS.flatMap(({ id }) => apiCatalog.filter((vendor) => vendor.quotaGroup === id)
    .flatMap((vendor) => visible.filter((p) => apiVendorOf(p) === vendor.id).map((p) => [p, vendor]))), "api", ctx, ([p]) => p.id);
  const sort = sortable(ctx, "api", ordered.map(([p]) => p.id));
  const tag = (text) => div().px(6).py(1).rounded_full().bg(c.card).border_1().border_color(c.border)
    .text_size(T.small).text_color(c.mutedForeground).child(text);
  return ordered.map(([p, vendor], index) => {
    const report = providerStates[p.id]?.report;
    const isDefault = defaults.get(vendor.id) === p.id;
    const isConfigured = configured(p);
    const env = report?.keySource === "environment" && providerKeys.get(p.id)?.saved !== true;
    const name = p.accountName || (env ? s("providerKeyEnvName") : s("apiKeyUnnamed"));
    const windows = settingsRows(prefs, providerStates, [p])[0]?.windows ?? [];
    const onBar = apiOnBar(prefs, p.id, isDefault);
    const panel = inPanel(prefs, p.id);
    return subscriptionRow({
      id: p.id,
      icon: () => providerIcon(vendor.id, vendor.icon, c.text),
      title: vendor.name,
      subtitle: name,
      tags: [isDefault && isConfigured ? tag(s("apiKeyDefault")) : null, env ? tag(s("apiKeyEnvTag")) : null],
      middle: windows.length > 0 && !(report?.keySource && report.status !== "ok")
        ? h_flex().flex_wrap().gap(6).children(windows.map((w) => windowChip(p, w, onBar || panel, limitsAct, lang, c)))
        : apiReading(p, ctx, isConfigured),
      actions: h_flex().items_center().gap(G.xs)
        .when(isConfigured && !isDefault, (el) => el.child(button(`ui-api-default-${p.id}`, s("apiKeySetDefault"),
          (_e, cx) => ctx.defaultApiProvider(p.id, cx), c, { variant: "ghost" })))
        .child(apiPopover(p.id, popTrigger(`ui-api-edit-${p.id}`, s("apiKeyEdit"), c),
          () => apiKeyForm(p.id, vendor, ctx), ctx)),
      onBar,
      onToggleBar: () => limitsAct.toggleApiOnBar(p.id, isDefault),
      panel,
      onTogglePanel: () => limitsAct.togglePanel(p.id),
      divided: index > 0,
      a11yName: `${vendor.name} ${name}`,
      sort,
    }, s, c);
  });
}

function subscriptionsTab(ctx) {
  const { c, s, prefs, limitsAct, apiCatalog, apiDraft } = ctx;
  const draftVendor = apiDraft && apiCatalog.find((p) => p.id === apiDraft.vendor);
  const addContent = () => (draftVendor
    ? apiKeyForm(apiDraft.id, draftVendor, ctx, { adding: true })
    : apiVendorPicker(ctx));
  const accounts = accountRows(ctx);
  const keys = apiRows(ctx);
  // The two blocks reorder like rows do. Each block reaches into the card's
  // padding (mx -14, px 14) so its handle sits in the gutter, the label stays
  // aligned with the card title, and a lifted block's tint takes in the handle.
  const sectionIds = ctx.subDrag?.list === "sections" ? ctx.subDrag.ids : sectionOrder(prefs);
  const sections = sortable(ctx, "sections", sectionIds);
  const block = (id, label, trailing, body) => sections.item(v_flex().id(`ui-sub-block-${id}`).w_full().gap(G.xs)
    .mx(-14).px(14).my(-6).py(6), id, null)
    .child(h_flex().id(`ui-sub-head-${id}`).w_full().h(H.control).items_center().justify_between().gap(G.sm)
      .on_hover((on, cx) => ctx.reorder.hover(`sections:${id}`, on, cx))
      .child(h_flex().ml(-14).items_center().gap(0)
        .child(sections.grip(id, label))
        .child(div().text_size(T.small).font_medium().text_color(c.mutedForeground).child(label)))
      .when(Boolean(trailing), (el) => el.child(trailing)))
    .child(body);
  const blocks = {
    agents: block("agents", s("quotaAgentSubscriptions"), null, subscriptionList(accounts, c)),
    api: block("api", s("quotaApi"), apiPopover("add", popTrigger("ui-add-api-key", `+ ${s("addApiKey")}`, c), addContent, ctx),
      keys.length === 0
        ? div().w_full().px(12).py(10).rounded(R.control).border_1().border_color(c.border).child(mutedText(s("quotaApiEmpty"), c))
        : subscriptionList(keys, c)),
  };

  const subscriptionsCard = card(c).id("ui-subs-card").gap(G.md)
    .when(Boolean(ctx.subDrag), (el) => el.cursor_grabbing()
      .on_window_mouse_move((event, cx) => ctx.reorder.move(event, cx))
      .on_window_mouse_up("left", (_event, cx) => ctx.reorder.end(cx)))
    .child(cardHeader(s("secSubscriptions"), s("cardSubscriptionsDesc"), c))
    .children(sectionIds.map((id) => blocks[id]));

  const showSessionPanel = inPanel(prefs, "session");
  const sessionItems = [
    { id: "context", label: s("sessionContext"), icon: "gauge", desc: s("sessionContextDesc") },
    { id: "calls", label: s("sessionCalls"), icon: "calls", desc: s("sessionCallsDesc") },
    { id: "compactions", label: s("sessionCompactions"), icon: "compactions", desc: s("sessionCompactionsDesc") },
  ];
  const sessionCard = card(c).gap(G.md)
    .child(h_flex().w_full().items_center().justify_between().gap(G.md)
      .child(cardHeader(s("cardSessionTitle"), s("cardSessionDesc"), c))
      .child(labeledToggle("ui-set-session-panel", s("showInPanel"), showSessionPanel, () => limitsAct.togglePanel("session"), c, s("showInPanel"))))
    .child(inset(c, 12, 0).py(2)
      .children(sessionItems.map((item, idx) => h_flex().w_full().items_center().justify_between().gap(G.md).py(8)
        .when(idx > 0, (el) => el.border_t(1).border_color(c.border))
        .child(h_flex().flex_1().min_w(0).items_center().gap(10)
          .child(h_flex().size(24).flex_none().rounded(5).bg(c.card).border_1().border_color(c.border)
            .items_center().justify_center()
            .child(svg(modIcon(item.icon)).size(12).text_color(c.mutedForeground)))
          .child(div().flex_none().text_size(12).font_medium().text_color(c.text).child(item.label))
          .child(div().flex_1().min_w(0).truncate().text_size(T.small).text_color(c.dim).child(item.desc)))
        .child(labeledToggle(`ui-set-session-${item.id}`, s("barLabel"), isOnBar(prefs, item.id),
          () => limitsAct.toggleOnBar(item.id), c, `${item.label} ${s("barLabel")}`)))));

  return v_flex().w_full().gap(G.lg).children([subscriptionsCard, sessionCard]);
}

// "user@host" for the summary line, or null while nothing is set up.
function webdavAccount(config) {
  const host = String(config?.url ?? "").trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split("/")[0];
  if (!host) return null;
  const user = String(config?.username ?? "").trim();
  return user ? `${user}@${host}` : host;
}

// The connection form, kept in a popover so the card stays a short summary.
function webdavForm({ c, s, sync, syncAct, setApiPopover }) {
  const inputs = sync.inputs;
  const busy = sync.busy === true;
  const note = sync.savedNote;
  const hint = (text) => div().text_size(T.label).text_color(c.dim).child(text);
  return v_flex().w(440).p(G.md).gap(G.md).rounded(R.card).bg(c.popover).border_1().border_color(c.border)
    .child(div().text_size(T.card).font_semibold().text_color(c.text).child(s("webdavAccount")))
    .child(v_flex().w_full().gap(4).child(textField(s("webdavUrl"), inputs.url, c)).child(hint(s("webdavUrlHint"))))
    .child(h_flex().w_full().gap(G.sm)
      .child(textField(s("username"), inputs.username, c))
      .child(textField(s("password"), inputs.password, c, button("ui-set-webdav-reveal",
        svg(modIcon(inputs.passwordRevealed ? "eye-off" : "eye")).size(16).text_color(c.mutedForeground),
        (_e, cx) => syncAct.togglePassword(cx), c,
        { square: true, variant: "ghost", tooltip: s(inputs.passwordRevealed ? "passwordHide" : "passwordShow") }))))
    .child(v_flex().w_full().gap(4).child(textField(s("machineName"), inputs.machine, c))
      .child(hint(sync.config?.machineId ? `${s("machineNameHint")} · ${s("deviceId")} ${sync.config.machineId}` : s("machineNameHint"))))
    .child(h_flex().w_full().items_center().justify_between().gap(G.sm).pt(G.xs)
      .child(div().flex_1().min_w(0).truncate().text_size(T.small).text_color(note === s("saveFailed") ? c.destructive : c.mutedForeground)
        .child(note && note !== s("saved") ? note : ""))
      .child(h_flex().flex_none().items_center().gap(G.xs)
        .child(button("ui-set-webdav-cancel", s("cancel"), (_e, cx) => setApiPopover(null, cx), c, { variant: "outline", disabled: busy }))
        .child(button("ui-set-webdav-save", s("save"), (_e, cx) => syncAct.save(cx), c, { variant: "primary", disabled: busy }))));
}

function syncSourcesTab(ctx) {
  const { c, lang, s, sync, syncAct, sourcesCard, scanCard } = ctx;
  const enabled = sync?.config?.enabled === true;
  const busy = sync?.busy === true;
  const account = webdavAccount(sync?.config);
  const statusLine = formatSyncStatus(sync?.status, busy, sync?.savedNote, lang, s, c);
  const statusText = (text, color) => div().text_size(T.small).text_color(color).truncate().child(text);

  const edit = sync?.inputs
    ? apiPopover("webdav", popTrigger("ui-set-webdav-edit", s(account ? "apiKeyEdit" : "webdavSetUp"), c),
      () => webdavForm(ctx), ctx)
    : null;

  // One header line (title, auto-sync switch) and one summary line
  // (account and last sync, with its two actions); the form lives in a popover.
  const webdavCard = card(c, G.md, G.sm)
    .child(h_flex().w_full().items_center().justify_between().gap(G.md)
      .child(v_flex().flex_1().min_w(0).child(cardHeader(s("cardWebdavTitle"), s("cardWebdavDesc"), c)))
      .child(h_flex().flex_none().items_center().gap(6).hint(s("autoSyncDesc"))
        .child(div().text_size(T.small).text_color(c.mutedForeground).child(s("autoSync")))
        .child(toggleSwitch("ui-set-webdav-on", enabled, (_next, cx) => syncAct.toggleEnabled(cx), c, { label: s("autoSync") }))))
    .child(h_flex().w_full().flex_wrap().items_center().justify_between().gap(G.md).pt(G.sm).border_t(1).border_color(c.border)
      .child(v_flex().flex_1().min_w(200).gap(2)
        .child(div().text_size(12).font_medium().text_color(account ? c.text : c.dim).child(account ?? s("webdavNotConfigured")))
        .when(Boolean(account), (el) => el.child(statusText(statusLine.text, statusLine.color)))
        .when(!sync?.inputs, (el) => el.child(statusText(s("loadingSync"), c.dim))))
      .child(h_flex().flex_none().items_center().gap(G.xs)
        .when(Boolean(account), (el) => el.child(button("ui-set-webdav-now", busy ? s("syncing") : s("syncNow"),
          (_e, cx) => syncAct.syncNow(cx), c, { variant: "outline", disabled: busy })))
        .when(Boolean(edit), (el) => el.child(edit))));

  const children = [webdavCard];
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
    { key: "subscriptions", label: s("secSubscriptions") },
    { key: "sync", label: s("secSync") },
    { key: "advanced", label: s("secAdvanced") },
  ];

  let body;
  if (section === "subscriptions") body = subscriptionsTab(fullCtx);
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
