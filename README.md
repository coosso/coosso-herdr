# coosso-herdr

My Herdr layout, with the Space Sidebar and Usage & Insights mods. See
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

`--profile` merges the saved appearance, layout options, and Space/Tab
shortcuts into Herdr's configuration. Leave it off to install only the
layout and mods. Local terminal sessions, account data, and usage history
stay on each machine.

Install Node.js 22.15 or later on the other Mac to use all Usage & Insights
data sources.

To install only the Space Sidebar mod, copy `mods/space-sidebar/` into
`~/.config/herdr-app/mods/`. Set the Spaces block of your layout to use
`"mod": "space-sidebar"` with `"props": { "part": "spaces" }`.
