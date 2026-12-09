# coosso-herdr

My Herdr layout, with the Space Sidebar and Usage Monitor (`Limits` + `Stats`) mods. See
[RECIPE.md](RECIPE.md) for the layout and mod behavior.

## Install on another Mac

Install and open Herdr once. This layout is verified with Herdr 0.1.20.
With `herdr-app` and Node.js 22.15 or later available in your terminal, run:

```sh
git clone https://github.com/coosso/coosso-herdr.git
cd coosso-herdr
./sync.sh --profile
herdr-app do layout.switch '{"name":"coosso-herdr"}'
```

## Install on Windows

Install [Herdr Desktop](https://herdr.dev/download/), Git for Windows, and
Node.js 22.15 or later. Open Herdr once, then run these commands from PowerShell:

```powershell
git clone https://github.com/coosso/coosso-herdr.git
cd coosso-herdr
node .\sync.mjs --profile
herdr-app do layout.switch --name coosso-herdr
```

The Windows profile maps the repository's custom `Shift+Cmd` shortcuts to
`Shift+Alt`. It is generated from `profile/keys.json` when you run
`node .\sync.mjs --profile` or `.\sync.ps1 -Profile`.

- Previous or next Tab: `Shift+Alt+Left` / `Shift+Alt+Right`
- Previous or next Space: `Shift+Alt+Up` / `Shift+Alt+Down`
- Close Space with confirmation: `Shift+Alt+Backspace`
- Mod Manager: `Shift+Alt+,`
- Fork conversation / fork and send draft: `Shift+Alt+F` / `Shift+Alt+G`

## What sync copies

`node sync.mjs --profile` works on both platforms and merges the saved
appearance, layout options, and shortcuts into Herdr's configuration. The
`./sync.sh --profile` and `.\sync.ps1 -Profile` wrappers call the same installer.
Leave the option off to install only the layout and mods. Local terminal
sessions, account data, and usage history stay on each machine.

The Usage Monitor mod needs Node.js 22.15 or later for all supported data
sources. Usage readings depend on the agents and data available on that machine.

### Update the layout and mods together

Herdr checks GitHub automatically. Hover over **This computer** and click the
check icon to check immediately. An install icon stays visible when a new
bundle is available. Click it to install the layout and mods from the
same GitHub main commit. The icon spins during installation and disappears after
the success notification. Replaced files are backed up to
`data/usage-monitor/github-update/previous`.
Disabled mods stay disabled, and personal settings, keys, and Usage Monitor data
stay on the machine. macOS and Windows use the same Node.js and Git updater.

### Tab titles from your latest message

Herdr reads local Codex sessions in read-only mode on macOS and Linux.
For Claude Code, Antigravity CLI, and Pi, run
`node ~/.config/herdr-app/mods/space-sidebar/install-prompt-titles.mjs` after syncing
to register local event handlers.
Unnamed tabs and their Agents rows show up to 48 characters of the latest submitted message.
The pane header shows a one-line preview beside the agent on the left. The
path and branch sit on the right, share a width limit, and appear in full on hover.
Double-click a tab to set a fixed name, or clear that name to use automatic titles again.

### Session Fork

Right-click a Tab and choose **Fork conversation** to branch the agent's saved
conversation in the background. The forked Tab appears immediately to the right
of the source Tab with its custom name and latest prompt title while the forked
agent finishes loading inside it, and the source Tab stays focused,
uninterrupted, and keeps its unsent draft without losing focus or dimming the
window. The macOS profile binds `Cmd+Shift+F` to fork the selected Tab and
`Cmd+Shift+G` to fork it and then send its draft once the fork has finished
loading the conversation. You can also use **Fork conversation** from Herdr's
command palette in any layout. An agent in the middle of a turn can't be forked.
When a Tab has multiple agents, Herdr uses its focused agent or the first agent
pane. The Space Sidebar uses Herdr's standard Tab menu when Session Fork is
disabled.

Session Fork supports local Claude Code and Pi sessions, and local Codex and
Antigravity CLI sessions on macOS and Linux. For Pi, run
`node ~/.config/herdr-app/mods/session-fork/install-pi-extension.mjs` after
syncing. Run `/reload` in Pi sessions that are already open.

To install only the Space Sidebar mod, copy `mods/space-sidebar/` into
`~/.config/herdr-app/mods/`. Set the Spaces block of your layout to use
`"mod": "space-sidebar"` with `"props": { "part": "spaces" }`.
