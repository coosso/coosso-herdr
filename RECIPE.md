# coosso-herdr

My own Herdr layout: Herdr's default window (the shipped `main` layout)
under its own name, with a unified `usage-insights` bottom bar combining live
provider rate limits and a standalone SQLite token/request/cost ledger with
immutable monthly shard WebDAV sync.

![coosso-herdr](preview.png)

## What you see

Herdr's `main` layout: a 268px sidebar (top bar, Spaces, Agents, footer),
then the tab bar (46px) above the shown tab's panes, with the Files and
Changes panel on the right, hidden until opened. Below the panes, as the last
row of the right-hand column, a 32px bar from `usage-insights` (matching the
sidebar footer height so their top borders form one continuous line, with a
1×16px centered vertical divider on its left edge), left-aligned by default
(configurable to left, center, or right):

- **Live provider limits** (left side): the active tab's agent icon (20px) and
  pinned providers, each with a two-line block (5-hour window on top, weekly
  below): percentage, 60×4px progress bar with time-passed tick, and time to
  reset. Green below 70%, amber from 70%, red from 90%. On tabs without an
  agent, the bar keeps showing the last active agent's limits.
- **Compact token usage** (right of a subtle vertical divider): 20px Insights
  chart icon with two compact lines showing today's tokens above and all-time
  tokens below.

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
- **Hover card (`Limits | Insights`)**: hovering the bottom bar opens a fast
  `HoverCard` (60ms open, 180ms close delay). Hovering the agent limits section
  shows **Limits**; moving onto the token usage section switches live to
  **Insights**. A centered `Limits | Insights` segmented control in the footer
  also switches views manually, alongside quick buttons to open the full
  Insights tab, refresh readings, or open the dedicated **Limits & Insights**
  Settings tab.
- **Popover Insights**: shows a 2×2 summary grid (Total tokens, Requests, Total
  cost, Cache hit rate), a stacked `Top models` bar chart with built-in
  `Tokens` / `Requests` / `Cost` switcher, and a `Today` / `Week` / `Month` /
  `All` period bar below.
- **Unified Usage & Insights tab**: opened from the popover (`Open Insights` /
  gear button) or command palette (`usage-insights` with
  `props: { mode: "tab", view: "dashboard" | "settings" }`). One single tab
  houses both views — clicking `Settings` or `← Dashboard` (or the gear /
  open-tab buttons from the bottom bar) flips in place without spawning a
  second tab:
  - **Dashboard view**: Lifetime KPIs, Tokens History heatmap (`Daily` /
    `Weekly` / `Cumulative`, Sunday-aligned, 2-line hover tooltips), `Today` /
    `Week` / `Month` / `All` model usage filters, summary band, `Top models`
    stacked chart (`Tokens` / `Requests` / `Cost`), and Model Usage leaderboard.
  - **Unified 4-section Settings view** (`General` · `Providers & Session` ·
    `Sync & Sources` · `Advanced`): manages Quota display (`Used` /
    `Remaining`), Bar alignment (`Left` / `Center` / `Right`), Heatmap palette,
    Week start, shared `Today starts at` hour, Cache toggle, Popover defaults,
    Refresh interval, Providers & Quotas (with `Always show` pins and window
    chips), Current Session metrics, **Token Ledger Sync (WebDAV v2)** (syncs
    Herdr's standalone `ledger.db` across machines every 5 minutes via immutable
    monthly shards under `v2/machines/<machine_id>/`, with monotonic anti-wipe
    protection and read-only legacy v1 peer support), Herdr Remote Machines,
    Local Sources, and Configuration JSON.
- **Mod Manager dialog**: opened via `Cmd+Shift+,` on macOS or `Ctrl+Shift+,` on
  Windows (`mod.open:mod-manager`) to enable/disable installed mods, browse
  herdr.dev/mods, and manage updates.
- **Vendor-anchored colors & calendar X-axis**: both the full tab and popover
  share `shared/chart.js` (vendor color families for Anthropic, OpenAI, Google,
  DeepSeek, Zhipu, Qwen, Moonshot, MiniMax, xAI, Meta, Mistral with per-model
  shades; Sunday-aligned `Month` labels and first-Sunday-of-month `All` labels).

## Built from

- `layouts/coosso-herdr.json`: a copy of Herdr's `defaults/layouts/main.json`,
  with one block added at the end of the `work` column:
  `{ "id": "usage-insights", "type": "block", "size": { "px": 32 }, "content": { "mod": "usage-insights" } }`.
- Herdr's shipped mods: `sheet-side`, `sheet-tabs`, `files`, `changes`.
- `mods/mod-manager/`: fork of [werlang/herdr-mod-manager](https://github.com/werlang/herdr-mod-manager/tree/a3ae6ef04068fe5418fcc31e7e7ea0cd3c329855/mods/mod-manager)
  at `a3ae6ef` (MIT, `mods/mod-manager/LICENSE` kept intact), bundled in this
  repo with its unit tests (`mods/mod-manager/test/`) and bound to `Cmd+Shift+,`
  (macOS) / `Ctrl+Shift+,` (Windows) in `profile/keys*.json`.
- `mods/space-sidebar/`: fork of Herdr's [`defaults/mods/sheet-side`](https://github.com/herdrdev/herdr-app/tree/4db83ff8e282aa4fb2fbfb35b7b3b9b302dd525e/defaults/mods/sheet-side)
  at v0.1.20 (`4db83ff`, Apache-2.0), used for the Spaces block.
- `mods/usage-insights/`: unified self-contained mod combining two MIT-licensed
  upstream forks (both copyright notices kept in `mods/usage-insights/LICENSE`):
  - Insights from [GaganSD/coding-agent-toolkit](https://github.com/GaganSD/coding-agent-toolkit/tree/8940c3b7aca799ad1d0f3c0f371892d9364422ed/herdr-insights)
    at `8940c3b` (`insights/` subsystem: unified `insights/analytics.js`
    powering both the full dashboard and `insights/presenter.mjs popover`,
    `Today` 24-hour bucketing with configurable `dayStartHour`, `Tokens` /
    `Requests` / `Cost` switching, rolling 7d/30d periods, and tuned heatmap
    palettes).
  - Standalone Ledger & Sync v2 (`ledger/` subsystem: Herdr-owned `node:sqlite`
    `ledger.db` in `ledger/schema.mjs`, built-in + read-only CC Switch synced
    rate card in `ledger/pricing.mjs`, incremental native log ingestors for
    Claude Code, Codex, Antigravity, Pi, and OpenCode in
    `ledger/native-ingest.mjs`, strict read-only CC Switch historical rollup
    migration + proxy backfill in `ledger/ccswitch-bridge.mjs`, pluggable
    transports in `ledger/transport.mjs`, and immutable monthly shard sync v2
    with monotonic anti-wipe guard in `ledger/sync.mjs`).
  - Usage Limits from [nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits/tree/326dceb5f45c98e1215f990d90d9a16ef16832bd/mods/usage-limits)
    at `326dceb` (`limits/` subsystem: active-tab + pinned-provider focus bar,
    `HoverCard` with `Limits | Insights` switcher, `showRemaining` used/left
    mode, and full-page Settings tab).
  - Shared layer (`shared/mod.js`, `shared/chart.js`) and top-level `main.js`
    mode router (`bar` | `settings` | `insights`) eliminate duplicate analytics,
    SQLite readers, Node runtime detectors, and chart color/axis logic.

## Watch out

- Herdr reads layouts and mods only from `~/.config/herdr-app`. Run
  `./sync.sh` after a change: it copies, never links, since Herdr doesn't
  load a mod's own SVGs through a symlink.
- Herdr's `main` changes with Herdr releases; this copy doesn't follow it.
- Mods synced from here must not stay linked in Mod Manager: its updater and
  `./sync.sh` would overwrite each other.
- The usage bar sits in a column, so it takes no `min`: upstream's
  `"min": 130` is a width for a row and would be a 130px height here.

## Done when

- `node --test mods/mod-manager/test/*.test.js mods/usage-insights/test/*.test.*` passes.
- `./sync.sh` reports no errors and `herdr-app status` shows `"errors": []`.
- `herdr-app do layout.switch '{"name":"coosso-herdr"}'` shows the bottom
  `usage-insights` bar with live limits and compact token counts, and both the
  full Insights tab and Settings tab open cleanly.
