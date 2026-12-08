# coosso-herdr

My Herdr layout, with the Space Sidebar and Usage Monitor (`Limits` + `Stats`) mods. See
[RECIPE.md](RECIPE.md) for the layout and mod behavior.

## Install on another Mac

Install and open Herdr once. This layout is verified with Herdr 0.1.20.
With `herdr-app` and `python3` available in your terminal, run:

```sh
git clone https://github.com/coosso/coosso-herdr.git
cd coosso-herdr
./sync.sh --profile
herdr-app do layout.switch '{"name":"coosso-herdr"}'
```

## Install on Windows

Install [Herdr Desktop](https://herdr.dev/download/), Git for Windows, and
PowerShell 7.5 or later (`pwsh`). Open Herdr once, then run these commands
from PowerShell:

```powershell
git clone https://github.com/coosso/coosso-herdr.git
cd coosso-herdr
pwsh -NoProfile -ExecutionPolicy Bypass -File .\sync.ps1 -Profile
herdr-app do layout.switch --name coosso-herdr
```

`-ExecutionPolicy Bypass` applies only to the PowerShell process that runs
`sync.ps1`. The Windows profile keeps Herdr's standard navigation:

- Previous or next Tab: `Ctrl+Page Up` / `Ctrl+Page Down`
- Previous or next Space: `Ctrl+Shift+Page Up` / `Ctrl+Shift+Page Down`
- Close Space with confirmation: `Ctrl+Shift+Backspace`

## What sync copies

`-Profile` on Windows and `--profile` on macOS merge the saved appearance,
layout options, and shortcuts into Herdr's configuration. Leave the option
off to install only the layout and mods. Local terminal sessions, account
data, and usage history stay on each machine.

The Usage Monitor mod needs Node.js 22.15 or later for all supported data
sources. Usage readings depend on the agents and data available on that machine.

To install only the Space Sidebar mod, copy `mods/space-sidebar/` into
`~/.config/herdr-app/mods/`. Set the Spaces block of your layout to use
`"mod": "space-sidebar"` with `"props": { "part": "spaces" }`.
