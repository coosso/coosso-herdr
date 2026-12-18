# coosso-herdr

My own Herdr layout: Herdr's default window (the shipped `main` layout)
under its own name, with a unified **Usage Monitor** (`usage-monitor`) bottom
bar combining live provider **Limits** and standalone SQLite **Stats**
(tokens, requests, costs, and immutable monthly shard WebDAV sync).

![coosso-herdr](preview.png)

## What you see

Herdr's `main` layout: a 268px sidebar (top bar, Spaces, Agents, footer;
the footer row starts with a hidden 36px `usage-monitor` block, `part: "update"`,
that holds the one-click update button and is shown only while GitHub has a
newer Usage Monitor),
then the tab bar (46px) above the shown tab's panes, with the Files and
Changes panel on the right, hidden until opened. Below the panes, as the last
row of the right-hand column, a 32px bar from `usage-monitor` (matching the
sidebar footer height so their top borders form one continuous line, with a
1×16px centered vertical divider on its left edge), left-aligned by default
(configurable to left, center, or right):

- **Limits** (left side): the active tab's agent icon (20px) and pinned
  providers, each with a two-line block (5-hour window on top, weekly below):
  percentage, 60×4px progress bar with time-passed tick, and time to reset.
  Codex Pro has only a weekly quota, so its block is the weekly line alone.
  Green below 70%, amber from 70%, red from 90%. On tabs without an agent, the
  bar keeps showing the last active agent's limits.
- **Stats** (right of a subtle vertical divider): 20px Stats chart icon with
  two compact lines showing today's tokens above and all-time tokens below.

## How it behaves

- As Herdr's `main` layout, including its layout options in Settings › Look
  (pane gaps and the rest).
- Hover over a Space to reveal its three-dot button. Clicking it or
  right-clicking the row opens the same Space menu.
- Spaces in the same current directory on the same machine use the same
  mark color. Choosing a color for one applies it to that directory group.
  A new directory uses an unused palette color when available. Otherwise,
  it uses the least-used color that differs from the adjacent Space marks.
  Changing the first terminal's directory picks up the destination's color
  or assigns a fresh one if the destination has no Space.
- Duplicate default Space names get a numeric suffix starting at 2.
- **Account quota refresh follows agent activity.** Activity is the newest
  write to an agent's conversation logs (`<config>/projects` for each Claude
  account, `~/.codex/sessions`, Antigravity's `conversations`), so a new
  message in an existing conversation counts. Every 5 minutes, an account is
  read again only if its agent was active in the last 5 minutes or since the
  last reading. An agent idle for over an hour is read hourly while another
  agent is active. When no agent was active for an hour, no account is read.
  Startup and the Refresh button always read. A skipped account whose agent
  wasn't used since its reading counts as confirmed, so it isn't dimmed as
  stale. API keys keep the plain 5-minute interval, and their cards show no
  update age unless the reading is stale or failed.
- **Hover card (`Limits | Stats`)**: hovering the bottom bar opens a fast
  `HoverCard` (60ms open, 180ms close delay). Hovering the agent limits section
  shows **Limits**; moving onto the token stats section switches live to
  **Stats**. A centered `Limits | Stats` segmented control in the footer also
  switches views manually, alongside quick buttons to open the full Usage
  Monitor tab, refresh readings, or open the unified Settings view.
- **Popover Stats**: from the top, a combined / per-machine switch (when
  multiple machines are synced), a stacked `Top models` bar chart with built-in
  `Tokens` / `Requests` / `Cost` switcher and an inset model legend pinned in
  the plot's top-left corner (at most 5 rows: the top 4 models plus `Other`),
  one row of summary tiles (Total tokens, Requests, Total cost, Cache hit
  rate), and a `Today` / `Week` / `Month` / `All` period bar.
- **Menu-bar / system-tray window** (macOS & Windows): the same panel read from
  the top down, the reverse of the bottom-bar popover: the `Limits | Stats`
  switcher at the top center with a Quit button on its left and the refresh /
  open / settings buttons on its right, the quota sections in the reverse of
  their Settings order, and Stats as period bar, summary tiles, chart, then
  machine switch.
- **Unified Usage Monitor tab**: opened from the popover (`Open Usage Monitor`
  / gear button) or command palette (`usage-monitor` with
  `props: { mode: "tab", view: "dashboard" | "settings" }`). One single tab
  houses both views — clicking `Settings` or `← Back` flips in place. Opening
  it from the bottom bar (gear / open-tab buttons) always makes a fresh tab
  at the right end of the shown space and closes the earlier one, wherever
  it was (only its pane, when it shares a tab with others):
  - **Single-page foldable Dashboard sections** (`Limits` · `Plan Analysis` · `Overview` · `Models`
    · `Agents` · `Projects`): each analytical angle is its own independently
    foldable section (persisted in prefs) with its own right-aligned machine
    switcher when multiple machines are present, keeping every angle cleanly
    separated on one scrollable page:
    - **Limits** (`section:subscriptions`): foldable live quota cards.
    - **Plans** (`section:plans`): account-wide (all machines combined, no
      per-machine switcher) 2-band native GPU vector visual analytics studio
      for Claude Code, Codex, and Antigravity subscriptions (`Claude`, `Codex`,
      and individual Antigravity accounts).
      Band 1 spans full width with a direct-labeled 7-day cycle timeline
      (unified actual-token pills, diagonal-hatched full-capacity headroom,
      inline Y-axis dashed 7d calibration baseline, recorded `%` crowns, and
      click-to-select cycle switching). Under each bar: how many 5-hour windows
      the cycle had, or its requests when its plan has none (Codex Pro), and the
      cache hit rate. A quota belongs to a plan, so each plan calibrates on its own
      cycles (30% used or more) and its baseline crosses only those. After a plan
      change, until a cycle gets that far, the new plan's cycles show a rough
      estimate from their percentage so far (`≈16亿`). The scale suits the plan most
      cycles are on; a far larger plan's estimate runs off the top with a torn edge.
      Band 2 (`Usage breakdown`) pairs a left
      3-card stat-tab stack (`Peak full`, `Avg full`, `Avg usage` — each
      highlighting its 7d tokens plus top model, thinking effort, and observed
      usage share `%`) with a full-height synchronized GPU
      cubic-Bezier Sankey flow (`Model → Thinking Effort`), while the
      historical 7d cycle selector aligns flush to the top-left of the right
      panel and daily pace, `1×` baseline reference, and mix-rate badge sit on
      the far right (synced bidirectionally with Band 1 bars). Only each
      subscription's native models (Anthropic
      Claude, OpenAI Codex, Google Gemini) are counted; third-party or proxy
      models such as DeepSeek run through Claude Code or Codex are strictly
      excluded.
    - **Overview** (`section:stats`): Lifetime KPIs, Tokens History heatmap
      (`Daily` / `Weekly` / `Cumulative`, Sunday-aligned; the breakdown under
      it follows the day under the pointer and shows today otherwise, read
      from per-day figures the helper ships with the dashboard, with no popup
      over the grid), and a 3-column aligned summary band (`Model Distribution` ·
      `Agent Distribution` · `Active Projects`) with jump-arrow links (`Explore →`)
      and clickable rows that auto-unfold and scroll straight to the matching
      section below.
    - **Models** (`section:models`): `All` / `Last 30 days` /
      `Last 7 days` / `Today` period switch, Agent / Provider / Model filters,
      `Tokens` / `Requests` / `Cost` metric switcher, `Top models` stacked
      chart, and a paginated Model Leaderboard (10 models/page), one row per
      model: rank and logo, an own-scale sparkline over the chart's buckets,
      then the metric, share, cost, cost per million tokens, cache hit rate,
      the agents that used it, and the change from the previous period.
    - **Agents** (`section:agents`): `All` / `Last 30 days` / `Last 7 days` /
      `Today` period switch, Project filter dropdown, and `Tokens` / `Cost` /
      `Requests` / `Active` metric switcher; covers 100% of ledger usage (both
      session events and historical daily rollups, annotated cleanly via inline
      badge); **Agent Usage Trend** as one stacked area chart (native paths,
      each agent in its signature color, per-bucket hover listing every
      agent's part), with a legend written straight onto the plot's top-left
      corner, no box and no bar: color dot, agent, amount and share, ranked
      top-down by each agent's tokens over the last 30 days whatever the
      period, "Other" last; then the ranking and detail described under
      Projects, mirrored.
    - **Projects** (`section:projects`): `All` / `Last 30 days` / `Last 7 days`
      / `Today` period switch, Agent filter dropdown, and `Tokens` / `Cost` /
      `Turns` / `Active` metric switcher; adaptive **Project Activity Trend**
      as a heat matrix (one row per top project, one cell per bucket, five
      steps of the project's own color on a square-root scale, row total and
      share at the end, click a row to select it, the rest folded into one
      "Other" line), then the ranking and detail.
    - **Agents and Projects mirror each other** below their trend card, each
      showing its link to the other: a ranking (7/page, filling the detail height, rows of the same
      height: mark, name, amount and share; a bar; its links — project count,
      or the agents' icons — with sessions and last activity on the left, and
      cost · cache hit on the right) beside a detail with the same header
      (mark tile, name, subtitle of counts and last activity; a project adds
      its path and merged-path badge), the same five KPIs (Tokens, Cost,
      Requests/Turns, Active time, Cache hit with tokens per request) and
      one view at a fixed height, so switching rows or pages never moves the
      page: the counterpart (an agent's projects, a project's agents) as a
      ranked list three rows high (bar, amount, share, sessions, cost, last
      active in days; paged, a row opens it), a divider, then the sessions,
      5/page, filterable by the counterpart (an agent's top 3 projects, a
      project's agents). Projects are grouped canonically (collapsing git
      worktrees, `.venv`, `src`, `packages`, `mods`, and home/scratch
      directories across OSes).
  - **Self-contained interactive HTML export**: the `Export` button writes a
    single offline `.html` snapshot (`usage-monitor-<timestamp>.html`) bundling
    the static ledger data, frozen Limits cards, inline SVG brand/agent icons,
    and the same analytics/chart/i18n modules—supporting all interactive filters,
    time ranges, metrics, heatmap modes/day selection, pagination, drill-downs,
    cache toggle, language switch, and dark/light theme in any browser.
  - **Unified 4-section Settings view** (`General` · `Providers & Session` ·
    `Sync & Sources` · `Advanced`): manages language, Quota display (`Used` /
    `Remaining`), Bar alignment (`Left` / `Center` / `Right`), Heatmap palette,
    Week start, Statistics time zone (shared over WebDAV), Cache toggle, Popover defaults,
    Refresh interval, Providers & Quotas (with `Always show` pins and window
    chips), Current Session metrics, **Token Ledger Sync (WebDAV v2)** (syncs
    Usage Monitor's standalone `ledger.db` across machines every 5 minutes via
    immutable monthly shards and per-machine quota cycle snapshots under
    `v2/machines/<machine_id>/`, plus shared manual exhausted cycle marks,
    non-builtin model pricing, and shared analytics settings — time zone, week
    start, cache inclusion, and heatmap palette — with monotonic anti-wipe
    protection and read-only legacy v1 peer support), Local Sources,
    and Configuration JSON.
- **Mod Manager dialog**: opened via `Cmd+Shift+,` on macOS or `Alt+Shift+,` on
  Windows (`mod.open:mod-manager`) to enable/disable installed mods, browse
  herdr.dev/mods, and manage updates.
- **Vendor-anchored colors & calendar X-axis**: both the full tab and popover
  share `shared/chart.js` (vendor color families for Anthropic, OpenAI, Google,
  DeepSeek, Zhipu, Qwen, Moonshot, MiniMax, xAI, Meta, Mistral with per-model
  shades; Sunday-aligned `Month` labels and first-Sunday-of-month `All` labels).

## Built from

- `layouts/coosso-herdr.json`: a copy of Herdr's `defaults/layouts/main.json`,
  with one block added at the end of the `work` column:
  `{ "id": "usage-monitor", "type": "block", "size": { "px": 32 }, "content": { "mod": "usage-monitor" } }`.
- Herdr's shipped mods: `sheet-side`, `files`, `changes`.
- The Space Sidebar's tab strip is forked from Herdr Desktop `sheet-tabs`
  at `4db83ff8e282aa4fb2fbfb35b7b3b9b302dd525e` (v0.1.20). Unnamed tabs
  and their Agents rows use the latest submitted prompt title from their
  terminals, when available. Codex titles are read from the local session and do not
  require changing Codex settings. Other supported agents publish display
  text as a Herdr core terminal label. The pane header, forked from
  `sheet-pane` at the same release, shows the agent, attention badges
  (`Needs you` and `done`), and the message preview on the left, without a
  working spinner. On the right, one slot shows the path and branch (capped
  in width) and, while the pointer is over the header, swaps them for the
  split, zoom and close buttons. Running tabs and the Agents list carry the
  working spinner.
- The independent Session Fork mod provides a Tab context menu for Space
  Sidebar and a command palette action for the selected Tab in any layout.
  The profile binds the same action to `Cmd+Shift+F` on macOS or
  `Alt+Shift+F` on Windows. `Cmd+Shift+G` on macOS and `Alt+Shift+G` on
  Windows invoke the `session-fork-send` entry, which also submits the
  draft. Both run silently in a focusless `window` overlay (`frame: "none"`)
  so the active Tab never dims, blocks input, or loses keyboard focus. It uses
  the focused or first agent pane, opens the forked Tab immediately to the
  right of the source (copying any custom Tab name, `coosso.latest-prompt`,
  and `coosso.fork-app` labels so Space Sidebar shows the title immediately
  before the agent finishes starting), and keeps the source focused. Antigravity
  runs its ACP `session/fork` inside the new Tab before `exec`ing `agy`. For
  fork-and-send, it waits in the background until the fork has loaded the
  conversation and only presses Enter if the source agent is still idle. Its
  separate Pi extension publishes the saved session reference. Codex and
  Antigravity use local process lookups on macOS and Linux. Space Sidebar uses
  the standard Herdr Tab menu when Session Fork is disabled.
- `mods/mod-manager/`: fork of [werlang/herdr-mod-manager](https://github.com/werlang/herdr-mod-manager/tree/a3ae6ef04068fe5418fcc31e7e7ea0cd3c329855/mods/mod-manager)
  at `a3ae6ef` (MIT, `mods/mod-manager/LICENSE` kept intact), bundled in this
  repo with its unit tests (`mods/mod-manager/test/`) and bound to `Cmd+Shift+,`
  (macOS) / `Alt+Shift+,` (Windows), derived from `profile/keys.json`.
- `mods/space-sidebar/`: fork of Herdr's [`defaults/mods/sheet-side`](https://github.com/herdrdev/herdr-app/tree/4db83ff8e282aa4fb2fbfb35b7b3b9b302dd525e/defaults/mods/sheet-side)
  at v0.1.20 (`4db83ff`, Apache-2.0), used for the Spaces block.
- `mods/usage-monitor/`: unified self-contained **Usage Monitor** mod combining
  two MIT-licensed upstream forks (both copyright notices kept in
  `mods/usage-monitor/LICENSE`) with a standalone SQLite usage ledger:
  - **Stats** (`stats/` subsystem, forked from [GaganSD/coding-agent-toolkit](https://github.com/GaganSD/coding-agent-toolkit/tree/8940c3b7aca799ad1d0f3c0f371892d9364422ed/herdr-insights)
    at `8940c3b`): unified `stats/analytics.js` powering both the full dashboard
    and `stats/presenter.mjs popover`, adaptive stacked trend builder in
    `stats/series.js`, canonical project analytics (`stats/projects.js` +
    `stats/projects-view.js`), dedicated agent analytics (`stats/agents.js` +
    `stats/agents-view.js`), shared visualization primitives (`stats/viz.js`),
    midnight-to-midnight days in one statistics time zone on every machine
    (`ledger/time-zone.mjs`: Node helpers run with `TZ` set; the QuickJS views
    and HTML exports use its offset table, `shared/zone.js`),
    `Tokens` / `Requests` / `Cost` / `Active` switching, rolling 7d/30d
    periods, and tuned heatmap palettes.
  - **Standalone Ledger & Sync v2** (`ledger/` subsystem): Usage Monitor's
    `node:sqlite` `ledger.db` in `ledger/schema.mjs`, built-in + read-only CC
    Switch synced rate card in `ledger/pricing.mjs`, incremental native log
    ingestors for Claude Code, Codex, Antigravity, Pi, DSH, Copilot, and
    OpenCode in `ledger/native-ingest.mjs`, strict read-only CC Switch
    historical rollup migration + proxy backfill in `ledger/ccswitch-bridge.mjs`
    (all auto-detected and shown in Local Sources when present on disk),
    pluggable transports with automatic 5xx retry in `ledger/transport.mjs`, and
    immutable monthly shard sync v2 with monotonic anti-wipe guard in
    `ledger/sync.mjs`.
  - **Limits** (`limits/` subsystem, forked from [nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits/tree/326dceb5f45c98e1215f990d90d9a16ef16832bd/mods/usage-limits)
    at `326dceb`): active-tab + pinned-provider focus bar, `HoverCard` with
    `Limits | Stats` switcher, `showRemaining` used/left mode, and full-page
    Settings view. The dashboard and popover group readings by quota source.
    The Usage Monitor tab pins its title, actions and settings tabs while the
    content scrolls; the hover popover keeps one height across Limits and
    Stats, with the machine switch at its top, one row of KPI tiles under
    the chart, and the period switch at its bottom; the menu-bar window shows
    it in reverse. The dashboard header and limit cards show the time since the last
    update. Balances sit on the card's header line. The token history card holds the hovered day's
    breakdown (today by default); the model metric switch sits with the model filters. Stats and
    Model usage each have their own machine switch (All, This computer, each
    remote). Each dashboard section (Limits, Stats, Model usage) folds
    from its header line; the choice is saved in prefs and survives restarts. Local data
    sources are one row each with their scan status dot. A click anywhere on
    the bar opens the Usage Monitor tab.
    **Accounts** follow the signed-in agent and show its quota windows and its
    plan, named as the agent itself names it (Codex `prolite` is `Pro 100`).
    Each account's flyout card adds a 2×2 figure block: subscription length
    in weeks (real time since its first recorded cycle, not the cycle count),
    all-time total, this cycle's tokens and the peak cycle. The three token
    figures are layered by color: now in the text color, peak in the theme's
    magenta, total in its cyan; the length stays muted.
    Settings → **Subscriptions** holds two lists, Accounts and API keys, built
    from the same row: identity, quota windows or reading, then the same
    **Always show** and **Panel** switches. Any key can be pinned to the bar
    like an account; a vendor's default key is on it unless switched off.
    **+ Add API Key** and each key's **Edit** open anchored popovers, so the
    page never shifts. Hovering a row shows a grip in its left slot (the slot is
    always there, so nothing moves); dragging it lifts the row and the others
    slide past as it crosses their middles. The two lists drag the same way by
    a grip in the card's gutter beside their label. The saved order sets the
    order of the bar, the popover and the Limits dashboard too; new accounts
    and keys go at the end of their list. Credentials apply across tabs. A vendor can have multiple named keys. Its default key is
    eligible for the bottom bar, and other keys can show their own readings in
    the Limits dashboard and popover. Existing single-key configurations carry
    over. **Pay as you go** includes DeepSeek and OpenRouter.
    OpenRouter uses an account management key for account credits and shows
    key-level budget or spend with a regular key. **Subscription** includes
    MiniMax M Plan, Zhipu GLM Coding Plan, and Kimi Coding Plan. The Plan
    integrations use the Mainland China service endpoints and show the quota
    windows each service returns. Saved keys stay outside the ledger and
    sync payloads. Pi and OpenCode usage is available in Stats.
  - OpenRouter, MiniMax, Zhipu, and Kimi marks come from [Lobe Icons](https://github.com/lobehub/lobe-icons/tree/5034719d101444e1e5931831bdc1a858c9111f8a)
    under the MIT license in `mods/usage-monitor/logos/LICENSE.lobe-icons`.
  - Shared layer (`shared/mod.js`, `shared/nav.js`, `shared/chart.js`,
    `shared/i18n.js`, `shared/settings-view.js`) and top-level `main.js` mode
    router (`bar` | `tab` | `stats` | `settings`).

## Watch out

- The Usage Monitor dashboard never uses the window's tooltips: that layer
  takes wheel and trackpad scrolling while a label is up, so the page stopped
  scrolling under a resting pointer. Its labels go through `.hint(text)`
  (`stats/hint.js`), drawn by the page beside the pointer with no handlers, so
  the wheel passes through; they hide while the page scrolls. A test fails on
  any `.tooltip(` in the dashboard's files (the bottom bar, which doesn't
  scroll, and the account hover card, a window layer itself, keep theirs).
- Codex replies with two window slots, `primary` and `secondary`. The week is
  `secondary` on plans with a 5-hour window and `primary` on Pro, so go by the
  window's length, never by its slot. Window ids (which saved choices and the
  ledger's quota history are kept under) name the week `codex:secondary` on
  every plan.
- Switching a period, metric or mode re-runs `presenter.mjs prepare`. It keeps
  the ledger rows and plan usage in `data/usage-monitor/prepare-cache.v8`
  (rows keyed on the ledger's event count and last update, plan usage also on
  the live limits and the minute), so a switch only re-derives the dashboard
  (~0.14 s instead of ~0.6 s). The view also keeps its last six prepared
  dashboards by presentation key, so switching back is immediate; a refresh
  changes the key and retires them.

The independent Layout Updater checks this repository’s main branch every
15 minutes. Hovering over the Space Sidebar footer reveals a check icon
next to **This computer** for an immediate check. An install icon stays visible
when a newer bundle is available or while installing it. Clicking that icon
installs the matching layouts and mods from the same revision on macOS and
Windows. The icon spins while installing, disappears after success, and stays
available for retry if installation fails. The installer saves replaced
files in `data/usage-monitor/github-update/previous`. It checks each staged
mod with `herdr-app check`, validates layout structure before installing, and
preserves disabled mods, unrelated mods, local settings, and usage data. The
repository sync script uses the same installer and records the installed revision.

- Herdr reads layouts and mods from its configuration directory. Run
  `node sync.mjs` after a change. The `./sync.sh` and `.\sync.ps1` wrappers
  call the same installer, which copies mod files and checks them with Herdr.
- Herdr's `main` changes with Herdr releases; this copy doesn't follow it.
- Mods synced from here must not stay linked in Mod Manager: its updater and
  the repository sync script would overwrite each other.
- The usage bar sits in a column, so it takes no `min`: upstream's
  `"min": 130` is a width for a row and would be a 130px height here.

## Done when

- `node --test test/*.test.mjs mods/mod-manager/test/*.test.js mods/usage-monitor/test/*.test.*` passes.
- The platform's sync script reports no errors and `herdr-app status` shows `"errors": []`.
- `herdr-app do layout.switch '{"name":"coosso-herdr"}'` shows the bottom
  `usage-monitor` bar with live Limits and compact Stats, and both the full
  Usage Monitor dashboard and Settings view open cleanly.
