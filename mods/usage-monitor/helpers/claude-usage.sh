#!/bin/sh
NOT_INSTALLED=127
NO_REPLY=1
# Count awake poll steps instead of wall-clock seconds so sleep/DarkWake does
# not immediately trigger a kill on resume while Claude is refreshing OAuth.
POLL_S=${HERDR_USAGE_CLAUDE_POLL_S:-0.2}
MAX_TICKS=${HERDR_USAGE_CLAUDE_MAX_TICKS:-100}
GRACE_TICKS=${HERDR_USAGE_CLAUDE_GRACE_TICKS:-25}
REQUEST='{"type":"control_request","request_id":"herdr-usage-limits","request":{"subtype":"get_usage","skip_behaviors":true}}'

expanded_home() {
  case $1 in
    \~) printf '%s' "$HOME" ;;
    \~/*) printf '%s/%s' "$HOME" "${1#\~/}" ;;
    *) printf '%s' "$1" ;;
  esac
}

ask_as_account() {
  case $1 in -*) exit "$NO_REPLY" ;; esac
  cfg=$(expanded_home "$1")
  while [ "${cfg%/}" != "$cfg" ]; do cfg=${cfg%/}; done
  if [ "$cfg" = "$HOME/.claude" ]; then
    unset CLAUDE_CONFIG_DIR
  else
    CLAUDE_CONFIG_DIR=$cfg
    export CLAUDE_CONFIG_DIR
  fi
}

[ -n "${1:-}" ] && ask_as_account "$1"

CLAUDE=$(command -v "${HERDR_USAGE_CLAUDE_BIN:-claude}" 2>/dev/null) || exit "$NOT_INSTALLED"

dir=$(mktemp -d "${TMPDIR:-/tmp}/herdr-claude-usage.XXXXXX") || exit "$NO_REPLY"
out="$dir/out"

ask_with_the_request_in_a_regular_file() {
  printf '%s\n' "$REQUEST" >"$dir/in"
  "$CLAUDE" -p --safe-mode --no-session-persistence \
    --input-format stream-json --output-format stream-json --verbose \
    <"$dir/in" >"$out" 2>/dev/null &
}

ask_with_the_request_in_a_regular_file
pid=$!

ticks=0
grace=-1
while kill -0 "$pid" 2>/dev/null; do
  if [ "$grace" -lt 0 ] && grep -q '"control_response"' "$out" 2>/dev/null; then
    # Give Claude time to finish any OAuth token save and exit naturally on EOF.
    grace=$GRACE_TICKS
  fi
  if [ "$grace" -ge 0 ]; then
    [ "$grace" -le 0 ] && break
    grace=$((grace - 1))
  else
    [ "$ticks" -ge "$MAX_TICKS" ] && break
    ticks=$((ticks + 1))
  fi
  sleep "$POLL_S"
done
if kill -0 "$pid" 2>/dev/null; then
  kill "$pid" 2>/dev/null
fi
wait "$pid" 2>/dev/null

status=$NO_REPLY
if grep -m1 '"control_response"' "$out"; then status=0; fi
rm -rf "$dir"
exit "$status"
