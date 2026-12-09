# Usage Monitor for Herdr

A Herdr Desktop mod for agent quotas, token and cost analytics, and usage trends across machines.

![Usage Monitor: Limits and Overview, Models, Agents and Projects, with fictional data](preview.png)

## Install

In Herdr, give your agent this instruction:

~~~text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/coosso/coosso-herdr/tree/main/mods/usage-monitor
~~~

You can also copy this folder into your Herdr configuration's `mods` folder
as `usage-monitor` (`RECIPE.md`, `README.md` and `preview.png` can stay out)
and run `herdr-app check ~/.config/herdr-app/mods/usage-monitor`. Open
**Usage Monitor** from the command palette. To add a status-bar widget, place
the `usage-monitor` mod in a 32 px block in your own layout.

Install Node.js 22.15 or later. Shell-based quota providers use `sh`; on
Windows, install Git for Windows and put Git on PATH. Available quota
readings depend on which agents and accounts are configured.

## Explore

- **Overview** shows lifetime KPIs and token history, with daily, weekly and cumulative views.
- **Models** compares token usage, requests and estimated cost by model.
- **Agents** breaks down usage by coding agent, with project and session drill-downs.
- **Projects** groups local project paths and shows activity by project, agent and session.
- **Limits** displays supported signed-in account quotas and configured API balances.
- **Export** saves an offline interactive HTML report. **Settings → Sync & Sources** configures optional WebDAV sync.

## Data and privacy

The mod reads supported local agent logs into a SQLite usage ledger under
`data/usage-monitor` in the Herdr configuration directory. Quota helpers use
supported agent commands and provider APIs. WebDAV uploads usage aggregates
to your configured destination when enabled. An exported report can include
project names, device names and usage totals, so review it before sharing.

The preview was taken in an isolated Herdr window with fictional data:
invented projects, machines and quota readings. No live usage ledger, personal configuration or API keys
are included.

See the [build recipe](RECIPE.md) and [license](LICENSE). This mod is part of the
[coosso-herdr](https://github.com/coosso/coosso-herdr) layout repository.
