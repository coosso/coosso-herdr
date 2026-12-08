#!/usr/bin/env python3
"""Install the layout, mods, and optional profile on this machine."""

import argparse
import filecmp
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parent
GENERATED = {"gpui-kit.d.ts", "jsconfig.json", ".DS_Store"}
KEY_PROFILES = {"darwin": "keys.json", "win32": "keys.windows.json"}
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "mods" / "usage-monitor" / "helpers"))
import github_update


def app_home():
    if os.environ.get("HERDR_APP_HOME"):
        return Path(os.environ["HERDR_APP_HOME"]).expanduser().resolve()
    config = os.environ.get("XDG_CONFIG_HOME")
    return (Path(config).expanduser() if config else Path.home() / ".config") / "herdr-app"


def copy_if_changed(source, destination):
    if not Path(destination).is_file() or not filecmp.cmp(source, destination, shallow=False):
        shutil.copy2(source, destination)
    return destination


def sync_mod(source, destination, ignored=GENERATED):
    shutil.copytree(source, destination, dirs_exist_ok=True, symlinks=True,
        ignore=shutil.ignore_patterns(*ignored), copy_function=copy_if_changed)
    for path in sorted(destination.rglob("*"), reverse=True):
        relative = path.relative_to(destination)
        if ignored.intersection(relative.parts) or (source / relative).exists():
            continue
        if path.is_symlink() or path.is_file():
            path.unlink()
        elif not any(path.iterdir()):
            path.rmdir()


def merge(existing, values):
    for key, value in values.items():
        if isinstance(value, dict) and isinstance(existing.get(key), dict):
            merge(existing[key], value)
        else:
            existing[key] = value


def chord(key):
    *modifiers, final = key.split("-")
    return frozenset(modifiers), final


def write_config(path, contents):
    if path.exists() and path.read_text(encoding="utf-8-sig") == contents:
        return
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent,
        prefix=f".{path.stem}-", encoding="utf-8", newline="\n", delete=False) as handle:
        temporary = Path(handle.name)
        handle.write(contents)
    try:
        if path.exists():
            temporary.chmod(stat.S_IMODE(path.stat().st_mode))
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def apply_profile(home, platform):
    files = {"settings.json": "settings.json"}
    if platform in KEY_PROFILES:
        if not (home / "keys.json").is_file():
            sys.exit("Open Herdr once so it can create its default key bindings.")
        files["keys.json"] = KEY_PROFILES[platform]

    updates = {}
    for name, profile in files.items():
        path = home / name
        current = json.loads(path.read_text(encoding="utf-8-sig")) if path.exists() else {}
        values = json.loads((ROOT / "profile" / profile).read_text(encoding="utf-8"))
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
        write_config(path, contents)
    print("profile: appearance, layout options, and platform shortcuts")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", action="store_true", help="also apply the saved UI profile")
    args = parser.parse_args()
    herdr = shutil.which("herdr-app")
    if herdr is None:
        sys.exit("Install Herdr Desktop and open a terminal with herdr-app on PATH.")
    home = app_home()
    layouts = home / "layouts"
    mods = home / "mods"
    layouts.mkdir(parents=True, exist_ok=True)
    mods.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "HERDR_APP_HOME": str(home)}

    for source in sorted((ROOT / "mods").iterdir()):
        if source.is_dir():
            destination = mods / source.name
            if source.name == "usage-monitor":
                with github_update.update_lock(home) as acquired:
                    if not acquired:
                        sys.exit("Usage Monitor is updating. Run sync again when it finishes.")
                    sync_mod(source, destination, github_update.IGNORED)
                    subprocess.run([herdr, "check", str(destination)], env=env, check=True)
                    github_update.record_checkout(home, ROOT)
            else:
                sync_mod(source, destination)
                subprocess.run([herdr, "check", str(destination)], env=env, check=True)

    for source in sorted((ROOT / "layouts").glob("*.json")):
        copy_if_changed(source, layouts / source.name)
        print(f"layout: {source.stem}")

    if args.profile:
        apply_profile(home, sys.platform)

    for path in home.glob("*.error"):
        sys.exit(f"error: {path.read_text(encoding='utf-8').rstrip()}")
    print(f"synced to {home}")


if __name__ == "__main__":
    main()
