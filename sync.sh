#!/usr/bin/env bash
# Copies this repo's layouts and mods into Herdr's home, where Herdr loads them.
# Pass --profile to also apply the saved appearance and navigation shortcuts.
# Copies, never links: Herdr doesn't load a mod's own SVGs through a symlink.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"

if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--profile" ]; }; then
  echo "usage: $0 [--profile]" >&2
  exit 2
fi

mkdir -p "$home/layouts" "$home/mods"

for mod in "$root"/mods/*/; do
  [ -d "$mod" ] || continue
  name="$(basename "$mod")"
  mkdir -p "$home/mods/$name"
  # The app writes gpui-kit.d.ts and jsconfig.json into each mod; keep them out of the repo's copy.
  rsync -a --delete --exclude 'gpui-kit.d.ts' --exclude 'jsconfig.json' --exclude '.DS_Store' "$mod" "$home/mods/$name/"
  herdr-app check "$home/mods/$name"
done

for layout in "$root"/layouts/*.json; do
  [ -e "$layout" ] || continue
  cp "$layout" "$home/layouts/"
  echo "layout: $(basename "$layout" .json)"
done

if [ "$#" -eq 1 ]; then
  python3 - "$root/profile" "$home" <<'PY'
import json
from pathlib import Path
import stat
import sys
import tempfile

profile, home = map(Path, sys.argv[1:])
if not (home / "keys.json").is_file():
    sys.exit("Open Herdr once so it can create its default key bindings.")


def merge(existing, values):
    for key, value in values.items():
        if isinstance(value, dict) and isinstance(existing.get(key), dict):
            merge(existing[key], value)
        else:
            existing[key] = value


def chord(key):
    *modifiers, final = key.split("-")
    return frozenset(modifiers), final


updates = {}
for name in ("settings.json", "keys.json"):
    path = home / name
    current = json.loads(path.read_text()) if path.exists() else {}
    values = json.loads((profile / name).read_text())
    if name == "keys.json":
        wanted = {chord(key) for key in values["global"]}
        for section in ("global", "terminal", "layout:coosso-herdr"):
            bindings = current.get(section, {})
            for key in list(bindings):
                if chord(key) in wanted:
                    del bindings[key]
    merge(current, values)
    updates[path] = json.dumps(current, indent=2, ensure_ascii=False) + "\n"

for path, contents in updates.items():
    if path.exists() and path.read_text() == contents:
        continue
    with tempfile.NamedTemporaryFile(mode="w", dir=home, prefix=f".{path.stem}-", delete=False) as handle:
        handle.write(contents)
        temporary = Path(handle.name)
    try:
        if path.exists():
            temporary.chmod(stat.S_IMODE(path.stat().st_mode))
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
print("profile: appearance, layout options, and navigation shortcuts")
PY
fi

for err in "$home"/*.error; do
  [ -e "$err" ] || continue
  echo "error: $(cat "$err")" >&2
  exit 1
done
echo "synced to $home"
