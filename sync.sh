#!/usr/bin/env bash
# Install this repo's layouts, mods, and optional profile.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 "$root/sync.py" "$@"
