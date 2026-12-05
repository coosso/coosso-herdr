# oh-my-herdr

My own Herdr layout: Herdr's default window (the shipped `main` layout)
under its own name, with a usage-limits bar along the bottom. A sidebar with
Spaces and Agents on the left, the tab bar and the terminals on the right,
and below the terminals a thin bar for the current tab's agent: how much of
its 5-hour and weekly limits is used, and when each resets.

## What you see

Herdr's `main` layout: a 268px sidebar (top bar, Spaces, Agents, footer),
then the tab bar (46px) above the shown tab's panes, with the Files and
Changes panel on the right, hidden until opened. Below the panes, as the last
row of the right-hand column, a 32px bar from `usage-limits` (matching the
sidebar footer height so their top borders form one continuous line, with a
1×16px centered vertical divider on its left edge), left-aligned by default
(configurable to left, center, or right):
the agent's icon (20px, as tall as the two lines beside it), then a two-line
block in 10px text: the 5-hour window on top, the week below. A line is the
share used ("54%", right-aligned in 26px, in its level color), a 60×4px bar
with the time-passed tick (the hover panel's own `usageBar`), and the time to
reset ("3h 3m", "5d 13h", `muted`, right-aligned in 38px). Green below 70%,
amber from 70%, red from 90%. Antigravity gets two such blocks side by side,
14px apart: its own models', then the others' (Claude/GPT). With no agent in
the current tab, only one empty block, without icon or text. A window with no
live reading shows an empty bar and "–".

## How it behaves

- As Herdr's `main` layout, including its layout options in Settings › Look
  (pane gaps and the rest).
- The bar follows the current tab's agent: the focused agent when it is in
  that tab, else the tab's first (`agents()`, `focused()`); its provider comes
  from the agent's `app`, else its program's key or name (claude, codex,
  antigravity/agy, opencode, pi).
- Settings (⚙ in the hover panel) › "Quota shows", a two-part picker drawn like
  Herdr's own Settings' segmented picker (`layoutOptionPicker`) at 11.5px: a
  `border`-outlined track on `background`, the chosen value (`used`, the
  default, or `left`) on a `raised` pill with a `border` outline, the other
  `muted` (`showRemaining` in shared `usage-limits.prefs`). On `left`, both the
  bottom bar and the hover panel (rows, folded summary and pace tooltip) switch
  to the share left, the bars drain instead of filling, and the ticks mark the
  time left; the colors still follow the share used.
- Settings (⚙ in the panel) › "Bar align", a three-part segmented picker
  (`left`, the default, `center`, or `right`; `barAlign` in shared
  `usage-limits.prefs`) that aligns the bottom bar and anchors the popup to
  `bottom_left`, `bottom_center`, or `bottom_right` accordingly.
- Clicking the bar opens a panel with every provider's limits and when they
  reset; clicking the bar again (or clicking outside / pressing Escape) closes
  it. ⚙ there chooses which providers appear on the bar or in the panel, and
  per-window checkboxes (including Antigravity's `others` windows, off by
  default) sync to both the bottom bar and the panel.
  Claude is asked every 5 minutes through its own CLI (`claude -p --safe-mode
  --no-session-persistence` with a usage control request, no model time);
  Codex through `codex app-server`, else its latest session log.

## Built from

- `layouts/oh-my-herdr.json`: a copy of Herdr's `defaults/layouts/main.json`, with
  one block added at the end of the `work` column:
  `{ "id": "usage-limits", "type": "block", "size": { "px": 32 }, "content": { "mod": "usage-limits" } }`.
- Herdr's shipped mods: `sheet-side`, `sheet-tabs`, `files`, `changes`.
- `mods/insights/`: a fork of Insights from
  [GaganSD/coding-agent-toolkit](https://github.com/GaganSD/coding-agent-toolkit/tree/8940c3b7aca799ad1d0f3c0f371892d9364422ed/herdr-insights)
  at `8940c3b` (MIT, its `LICENSE` kept in the folder), with local changes:
  command palette entries in `mod.json` and a `runtime.mjs`; and every number
  it shows comes from CC Switch's database (`~/.cc-switch/cc-switch.db`, read
  with `sqlite3 -readonly`) instead of its own transcript scan:
  `core/ccswitch.mjs` turns CC Switch's per-call logs and its daily rollups
  (older history, kept after Claude Code deletes transcripts) into Insights'
  rows, taking Codex's cached tokens out of its input once and carrying
  CC Switch's `total_cost_usd` directly; `presenter.mjs` swaps them in before
  the dashboard is derived (`test/ccswitch.test.mjs`). The Model usage chart
  ("Top models") has a `Tokens` / `Requests` / `Cost` segmented switcher
  (`modelMetric` in `analytics.js` and `main.js`) that switches both the
  weekly stacked chart and the Model Usage leaderboard below it.
  Insights' own scan still runs, only to lend project folders and active time
  to sessions that still have transcripts; without a readable CC Switch
  database it shows its own rows with a warning. CC Switch records no
  reasoning tokens separately, so that count is 0. Not placed in the layout:
  it opens as a tab or a split from the palette.
- `mods/usage-limits/`: a fork of
  [nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits/tree/326dceb5f45c98e1215f990d90d9a16ef16832bd/mods/usage-limits)
  at `326dceb` (MIT, its `LICENSE` kept in the folder), with one local
  change: the bar shows only the current tab's agent instead of a group per
  provider. `lib/focus.js` picks the agent, its provider and, per row, its
  5-hour and plain weekly windows with their time-passed share
  (`test/focus.test.js`); `ui/focus.js`
  draws it with the mod's own `usageBar`; `main.js` renders `focusBar`
  instead of `statusBar` (`ui/bar.js` is left unused). A `showRemaining`
  preference (`lib/prefs.js`, `actions.js`, a `"Quota shows"` used/left picker
  in `ui/settings.js`, tested in `test/prefs.test.js`, `test/focus.test.js` and
  `test/view.test.js`) switches both the bar and the hover panel to the share
  left, and per-window toggles (`isWindowShown` in `lib/prefs.js`) filter both
  `focusModel` and `cardModel` together. The
  old bar's "Always show time to reset" and "Show bars" settings are gone
  (their checkboxes, `showResetTime` / `showBars` in `lib/prefs.js`, their
  actions, and their parameters in `lib/view.js`'s `segmentView` and
  `chooseDensity`), with their tests and the two view scenarios that existed
  only for them; the main test's scenarios press the used/left picker
  instead. The test stub
  (`test/stubs/host.mjs`) gained `agents()`, and
  `test/fixtures/main-snapshot.json` was re-recorded: only the drawn trees
  changed, not the commands run or the state saved.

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

- `./sync.sh` reports no errors and `herdr-app status` shows none.
- `herdr-app do layout.switch '{"name":"oh-my-herdr"}'` shows Herdr's `main`
  window with the usage bar under the panes, filled with Claude's and Codex's
  limits after a few seconds.
