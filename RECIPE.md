# oh-my-herdr

My own Herdr layout: Herdr's default window (the shipped `main` layout)
under its own name, with a usage-limits bar along the bottom. A sidebar with
Spaces and Agents on the left, the tab bar and the terminals on the right,
and below the terminals a thin bar with how much Claude Code and Codex are
left.

## What you see

Herdr's `main` layout: a 268px sidebar (top bar, Spaces, Agents, footer),
then the tab bar (46px) above the shown tab's panes, with the Files and
Changes panel on the right, hidden until opened. Below the panes, as the last
row of the right-hand column, a 28px bar from `usage-limits`: one group per
provider (Claude, Codex, ...) with its 5-hour and weekly limits as a bar and a
percent, amber from 70%, red from 90% with the time to reset.

## How it behaves

- As Herdr's `main` layout, including its layout options in Settings › Look
  (pane gaps and the rest).
- Resting the pointer on the usage bar opens a panel with every limit and when
  it resets; ⚙ there chooses what the bar shows. Claude is asked every 5
  minutes through its own CLI (`claude -p --safe-mode
  --no-session-persistence` with a usage control request, no model time);
  Codex through `codex app-server`, else its latest session log.

## Built from

- `layouts/oh-my-herdr.json`: a copy of Herdr's `defaults/layouts/main.json`, with
  one block added at the end of the `work` column:
  `{ "id": "usage-limits", "type": "block", "size": { "px": 28 }, "content": { "mod": "usage-limits" } }`.
- Herdr's shipped mods: `sheet-side`, `sheet-tabs`, `files`, `changes`.
- `mods/insights/`: a fork of Insights from
  [GaganSD/coding-agent-toolkit](https://github.com/GaganSD/coding-agent-toolkit/tree/8940c3b7aca799ad1d0f3c0f371892d9364422ed/herdr-insights)
  at `8940c3b` (MIT, its `LICENSE` kept in the folder), with local changes:
  command palette entries in `mod.json` and a `runtime.mjs`. Not placed in the
  layout: it opens as a tab or a split from the palette.
- `mods/usage-limits/`: a fork of
  [nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits/tree/326dceb5f45c98e1215f990d90d9a16ef16832bd/mods/usage-limits)
  at `326dceb` (MIT, its `LICENSE` kept in the folder), unchanged so far.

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
