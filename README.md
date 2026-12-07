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
Python 3.8 or later. Open Herdr once, then run in PowerShell:

```powershell
git clone https://github.com/coosso/coosso-herdr.git
cd coosso-herdr
py -3 .\sync.py --profile
herdr-app do layout.switch --name coosso-herdr
```

Use `python .\sync.py --profile` if Python is on PATH without the `py`
launcher. The Windows profile keeps Herdr's standard navigation:

- Previous or next Tab: `Ctrl+Page Up` / `Ctrl+Page Down`
- Previous or next Space: `Ctrl+Shift+Page Up` / `Ctrl+Shift+Page Down`
- Close Space with confirmation: `Ctrl+Shift+Backspace`

## What sync copies

`--profile` merges the saved appearance, layout options, and shortcuts for
your platform into Herdr's configuration. Leave it off to install only the
layout and mods. Local terminal sessions, account data, and usage history
stay on each machine.

The Usage Monitor mod needs Node.js 22.15 or later for all supported data
sources. Usage readings depend on the agents and data available on that machine.

To install only the Space Sidebar mod, copy `mods/space-sidebar/` into
`~/.config/herdr-app/mods/`. Set the Spaces block of your layout to use
`"mod": "space-sidebar"` with `"props": { "part": "spaces" }`.
