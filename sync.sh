#!/usr/bin/env bash
# Copies this repo's layouts and mods into Herdr's home, where Herdr loads them.
# Copies, never links: Herdr doesn't load a mod's own SVGs through a symlink.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"

mkdir -p "$home/layouts" "$home/mods"

for layout in "$root"/layouts/*.json; do
  [ -e "$layout" ] || continue
  cp "$layout" "$home/layouts/"
  echo "layout: $(basename "$layout" .json)"
done

for mod in "$root"/mods/*/; do
  [ -d "$mod" ] || continue
  name="$(basename "$mod")"
  mkdir -p "$home/mods/$name"
  # The app writes gpui-kit.d.ts and jsconfig.json into each mod; keep them out of the repo's copy.
  rsync -a --delete --exclude 'gpui-kit.d.ts' --exclude 'jsconfig.json' --exclude '.DS_Store' "$mod" "$home/mods/$name/"
  herdr-app check "$home/mods/$name"
done

for err in "$home"/*.error; do
  [ -e "$err" ] || continue
  echo "error: $(cat "$err")" >&2
  exit 1
done
echo "synced to $home"
