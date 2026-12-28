#!/usr/bin/env bash
# prm — pull-request dashboard for every gh account, at http://localhost:4280
#
#   prm up              start the newest release in the background (the default)
#   prm update          move to the newest release and restart
#   prm down            stop it (tracked repositories and groups are kept)
#   prm restart         stop and start again
#   prm open            start it if needed, and open it in the browser
#   prm status          whether it is running, which version, and what it tracks
#   prm version         the version that is running
#   prm logs [-f]       show (or follow) its output
#
#   PRM_SOURCE=WHAT     what to run (default github.com/shivamdevs/pr-dashboard@release:latest).
#                       A folder runs that checkout instead, e.g. PRM_SOURCE=. prm up while
#                       working on it; another alm serve address pins a tag, branch or PR.
#   PRM_PORT=N          serve on another port (default 4280)
#   PRM_HOST=NAME       also serve it at https://NAME through `alm proxy` (default pr.git;
#                       empty turns it off)
#
# It runs through `alm serve` (it shows as "prm" in `alm serve ls`), which clones the repo,
# checks out the release's tag and keeps it running after the terminal closes. It reads
# GitHub as each account `gh auth status` lists; the tokens stay inside the server.
# Tracked repositories and groups live in ~/.config/pr-dashboard/state.json.
#
# alm:complete: up[Start the newest release] update[Move to the newest release] down[Stop it] restart[Stop and start again] open[Open in the browser] status[Is it running] version[The running version] logs[Show its output] --help
# alm:complete logs: -f[Follow]
set -euo pipefail

REPO=github.com/shivamdevs/pr-dashboard
SOURCE=${PRM_SOURCE:-$REPO@release:latest}
PORT=${PRM_PORT:-4280}
NAME=prm
URL=http://localhost:$PORT
HOST=${PRM_HOST-pr.git}
CONFIG=${PRDASH_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/pr-dashboard}
STATE=$CONFIG/state.json
INSTANCE=${XDG_CONFIG_HOME:-$HOME/.config}/alm/serve/instances/$NAME.env

usage() { awk 'NR > 1 { if (/^# alm:/) exit; sub(/^# ?/, ""); print }' "$0"; }
die() { echo "prm: $*" >&2; exit 1; }
serve() { alm serve "$@"; }
health() { curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" 2>/dev/null; }
answering() { health >/dev/null; }
known() { [ -f "$INSTANCE" ]; }
has_proxy() { [ -n "$HOST" ] && alm proxy --help >/dev/null 2>&1; }
local_source() { [ -d "$SOURCE" ]; }
if has_proxy; then u=$(alm proxy url "$NAME" 2>/dev/null) && URL=$u; fi

# The dashboard only answers to local names; let it answer to $HOST too.
allow_host() {
  [ -n "$HOST" ] || return 0
  mkdir -p "$CONFIG"
  grep -qxF "$HOST" "$CONFIG/hosts" 2>/dev/null || echo "$HOST" >>"$CONFIG/hosts"
}

# Is the known instance running what $SOURCE asks for? A folder must be the same
# folder; a repo address must be one of alm's checkouts.
same_source() {
  local dir
  dir=$(alm serve ls -a --json | jq -r --arg n "$NAME" '.[] | select(.name == $n) | .dir')
  [ -n "$dir" ] || return 1
  if local_source; then [ "$dir" = "$(cd "$SOURCE" && pwd -P)" ]
  else case "$dir" in "$HOME/.local/share/alm/serve/"*) return 0 ;; *) return 1 ;; esac
  fi
}

up() {
  command -v bun >/dev/null || die "bun not found"
  command -v gh >/dev/null || die "gh not found"
  command -v jq >/dev/null || die "jq not found"
  allow_host
  if known && ! same_source; then
    echo "prm: switching to $SOURCE"
    serve rm "$NAME" >/dev/null
  fi
  if answering; then echo "prm $(version) is running → $URL"; return 0; fi
  local args=(start "$SOURCE" --name "$NAME" --port "$PORT" --yes --wait 60)
  has_proxy && args+=(--proxy "$HOST")
  serve "${args[@]}"
  if has_proxy; then u=$(alm proxy url "$NAME" 2>/dev/null) && URL=$u; fi
  answering && echo "prm $(version) → $URL"
}

version() { health | jq -r '.version // "unknown"' 2>/dev/null || echo "not running"; }

case "${1:-up}" in
  -h|--help|help) usage ;;
  up|start) up ;;
  update|pull)
    if known && same_source && ! local_source; then
      before=$(version)
      serve pull "$NAME"
      after=$(version)
      [ "$before" = "$after" ] && echo "prm is on the newest release, $after" || echo "prm $before → $after"
    else up; fi ;;
  down|stop)
    if known; then serve stop "$NAME"; else echo "prm is not running"; fi ;;
  restart)
    if known && same_source; then serve restart "$NAME"; else up; fi ;;
  open)
    up
    open "$URL" 2>/dev/null || xdg-open "$URL" ;;
  version) version ;;
  status)
    if answering; then echo "prm $(version) is running → $URL"; else echo "prm is stopped (prm up)"; fi
    echo "runs $SOURCE"
    if [ -s "$STATE" ] && command -v jq >/dev/null; then
      echo "tracking $(jq '.tracked | length' "$STATE") repositories and $(jq '.groups // [] | length' "$STATE") groups ($STATE):"
      jq -r '.tracked[] | "  \(.repo)  (as \(.account))"' "$STATE"
    fi ;;
  logs|log)
    shift
    known || die "prm has not been started yet (prm up)"
    serve logs "$NAME" "$@" ;;
  *) die "unknown command '$1' (see --help)" ;;
esac
