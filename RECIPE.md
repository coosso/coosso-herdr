# myherdr

My own Herdr layout. For now it is Herdr's default window (the shipped `main`
layout) unchanged, under its own name, so it can grow without touching
Herdr's: a sidebar with Spaces and Agents on the left, the tab bar and the
terminals on the right.

## What you see

The same as Herdr's `main` layout: a 268px sidebar (top bar, Spaces, Agents,
footer), then the tab bar (46px) above the shown tab's panes, with the Files
and Changes panel on the right, hidden until opened.

## How it behaves

As Herdr's `main` layout, including its layout options in Settings › Look
(pane gaps and the rest).

## Built from

- `layouts/myherdr.json`: a copy of Herdr's `defaults/layouts/main.json`.
- Only Herdr's shipped mods (`sheet-side`, `sheet-tabs`, `files`, `changes`).
- `mods/insights/`: a fork of Insights from
  [GaganSD/coding-agent-toolkit](https://github.com/GaganSD/coding-agent-toolkit/tree/8940c3b7aca799ad1d0f3c0f371892d9364422ed/herdr-insights)
  at `8940c3b` (MIT, its `LICENSE` kept in the folder), with local changes:
  command palette entries in `mod.json` and a `runtime.mjs`. Not placed in the
  layout: it opens as a tab or a split from the palette.

## Watch out

- Herdr reads layouts and mods only from `~/.config/herdr-app`. Run
  `./sync.sh` after a change: it copies, never links, since Herdr doesn't
  load a mod's own SVGs through a symlink.
- Herdr's `main` changes with Herdr releases; this copy doesn't follow it.
- Mods synced from here must not stay linked in Mod Manager: its updater and
  `./sync.sh` would overwrite each other.

## Done when

- `./sync.sh` reports no errors and `herdr-app status` shows none.
- `herdr-app do layout.switch '{"name":"myherdr"}'` shows the same window
  as `main`.
