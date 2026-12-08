# coosso-herdr

My own Herdr desktop app layout and mods, laid out the official way
(like `~/.config/herdr-app` and `herdrdev/herdr-layout-examples`).

## Language (overrides the global CLAUDE.md)

- Commit messages: **English**. Same format as the global rules otherwise:
  `type(scope): short description`, optional body after a blank line, no AI
  attribution of any kind (no `Co-Authored-By: Claude`, no "Generated with
  Claude Code"), in commits and in PR descriptions.
  Example: `feat(usage-monitor): add palette entries`.
- Code comments, `RECIPE.md`, `mod.json` titles and descriptions: **English**.
- Replies to me in chat stay in the language I write in.

All other global rules (when to commit, staging only related files, linear
history, asking before force-pushing) still apply.

## Layout of the repo

```
RECIPE.md                 the brief another agent can rebuild this from (official format)
layouts/coosso-herdr.json  the layout; started as a copy of Herdr's shipped main.json
mods/<name>/              mods I forked or wrote; each folder is the mod itself,
                          as it sits in ~/.config/herdr-app/mods/<name>/
sync.mjs                  Node.js installer for layouts, mods, and the optional profile
sync.sh                   macOS entry point for sync.mjs
sync.ps1                  Windows entry point for sync.mjs
```

`mods/<name>/` folders may become separate repos later; keep each one
self-contained (no imports from another mod's folder).

## Working on it

- Read `~/.config/herdr-app/AGENTS.md` before changing a layout or a mod:
  it is the reference for the layout format, the mod API and the rules.
  The full API is in `~/.config/herdr-app/herdr.d.ts` and `gpui-kit.d.ts`.
- Edit here, never in `~/.config/herdr-app`. Run `./sync.sh` on macOS or
  `.\sync.ps1` on Windows to update the installed copies. Herdr reloads on its
  own after a sync.
- The sync scripts copy files because Herdr doesn't load a mod's own SVGs
  through a symlink.
- Done means the platform's sync script passes (`herdr-app check` on every mod),
  `herdr-app status` shows `"errors": []`, and the change is seen in the app
  (`herdr-app shot <file.png>` to look at the window).
- Don't commit files Herdr writes into a mod folder: `gpui-kit.d.ts`,
  `jsconfig.json`.
- Never stop, restart or signal the running Herdr app or herdr-core.

## Forked mods

- Keep the upstream `LICENSE` in the mod's folder and record the source
  (repo, path, commit) and what was changed in `RECIPE.md` under "Built from".
- A mod synced from here must not stay linked in Mod Manager
  (`~/.config/herdr-app/mods-disabled/.mod-manager-sources.json`): its updater
  and the repository sync script would overwrite each other.

## Keep in step

When a change alters what the layout shows or which mods it uses, update
`RECIPE.md` in the same commit.
