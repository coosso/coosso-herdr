# Usage Monitor

Usage Monitor places agent limits and coding activity in one Herdr Desktop
dashboard. A compact status bar can show quota windows and a usage summary;
the full tab explores token history, models, agents and projects.

![Usage Monitor Limits and Overview, Models, Agents and Projects, with fictional data](preview.png)

## What you see

- A 32 px layout block can display pinned quota indicators and today's and
  lifetime token totals. Its hover card switches between **Limits** and **Stats**.
- **Usage Monitor** in the command palette opens a full tab. The top toolbar
  has Export, Refresh and Settings. The dashboard is scrollable.
- **Overview** shows lifetime tokens, cost, requests, peak day, task duration
  and streaks, then a calendar heatmap or weekly/cumulative trend with a
  selected-day breakdown and distribution summaries.
- **Models** shows a stacked trend and paginated ranking. **Agents** groups
  trends and project/session detail by harness. **Projects** shows a project
  activity matrix and agent/session drill-downs.
- Tabs and cards use Herdr's current theme. Statistics use restrained card
  borders and color marks to tie model, agent and project rows to charts.

## How it behaves

- Open the command palette and choose **Usage Monitor** to open the dashboard.
  **Usage Monitor: Settings** opens the configuration view. The dashboard's
  header also switches between the two views.
- Analytical sections fold from their headings. Use a machine, time range
  or metric control to change the applied data. Hover over chart buckets
  for exact counts, or choose a ranking row to open its detail.
- Quota indicators are refreshed for the available accounts and providers.
  Quota panels hide failed readings until a query succeeds. Preferences include used/remaining display,
  language, refresh interval, local data sources and optional WebDAV sync.
- **Export** creates a single interactive offline HTML report that contains a
  snapshot of the current ledger data and frozen limit readings.

## Built from

- `mod.json` declares the command palette entries. The
  default view is the optional bar. `{ "mode": "tab", "view": "dashboard" }`
  opens the full dashboard; use `"settings"` for the settings view.
- `limits/` renders quota indicators and account settings. `stats/` renders
  the dashboard and export using shared analytics, series and chart modules.
  `ledger/` stores usage in SQLite, reads supported agent histories and handles
  optional WebDAV synchronization.
- Uses Herdr's `herdr`, `gpui-kit` and `gpui-base` modules, standard Herdr
  assets, and bundled SVGs. There are no required community mods or preset
  key bindings.
- Includes code derived from [herdr-insights](https://github.com/GaganSD/coding-agent-toolkit/tree/8940c3b7aca799ad1d0f3c0f371892d9364422ed/herdr-insights)
  and [herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits/tree/326dceb5f45c98e1215f990d90d9a16ef16832bd/mods/usage-limits).
  Original notices remain in `LICENSE`. Provider logo
  notices remain next to the logos.

## Watch out

- Node.js 22.15+ supplies the SQLite runtime. Some quota methods use `sh`,
  Git for Windows' shell, or a locally installed agent CLI. Availability
  depends on the provider, account and platform.
- The mod reads files outside its folder, including supported agent log
  directories, and persists a ledger in Herdr's data directory. Quota
  lookups can call provider endpoints. Optional sync sends usage aggregates
  to the configured WebDAV server.
- An HTML export can contain project or device names. Every gallery image
  here was created from synthetic data.
- Install only the mod folder. An existing Usage Monitor installation can
  be updated in place after checking its current source and local changes.

## Done when

- `herdr-app check mods/usage-monitor` succeeds.
- **Usage Monitor** is available in the command palette. The dashboard
  shows local usage as soon as the scanner has records, and the limits
  view renders available providers.
- Filters, drill-downs, and the offline HTML export work with a synthetic
  data set, without access to an account or a private ledger.
