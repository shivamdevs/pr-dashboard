#!/usr/bin/env bash
# prm — pull-request dashboard for every gh account, at http://localhost:4280
#
#   prm up [WHAT]       run it in the background (the default). Running something else already
#                       (main, a folder)? It switches; tracked repositories and groups stay.
#   prm update          move to the newest release, from whatever is running, and restart
#   prm down            stop it (tracked repositories and groups are kept)
#   prm restart         stop and start again
#   prm open            start it if needed, and open it in the browser
#   prm status          whether it is running, which version, and what it tracks
#   prm version         the version that is running
#   prm logs [-f]       show (or follow) its output
#
#   WHAT is a branch, tag or pull request (prm up main, prm up v0.6.0, prm up pr:12), a
#   folder (prm up .), release for the newest release (the default), or any alm serve address.
#
#   PRM_SOURCE=WHAT     the same, for every command (default: the newest release)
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

die() { echo "prm: $*" >&2; exit 1; }
REPO=github.com/shivamdevs/pr-dashboard
# What to run, as alm serve takes it: a folder, or a repo address with a ref.
source_for() {
  case "$1" in
    ''|release|latest) echo "$REPO@release:latest" ;;
    .|..|/*|./*|../*) [ -d "$1" ] || die "no such folder: $1"; (cd "$1" && pwd -P) ;;
    *://*|*@*|*.*/*/*) echo "$1" ;;
    *) echo "$REPO@$1" ;;
  esac
}
SOURCE=$(source_for "${PRM_SOURCE:-}")
PORT=${PRM_PORT:-4280}
NAME=prm
URL=http://localhost:$PORT
HOST=${PRM_HOST-pr.git}
CONFIG=${PRDASH_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/pr-dashboard}
STATE=$CONFIG/state.json
INSTANCE=${XDG_CONFIG_HOME:-$HOME/.config}/alm/serve/instances/$NAME.env

usage() { awk 'NR > 1 { if (/^# alm:/) exit; sub(/^# ?/, ""); print }' "$0"; }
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

# What alm has for prm: a folder's path, or a repo address with its ref.
current_source() {
  alm serve ls -a --json | jq -r --arg n "$NAME" --arg repos "$HOME/.local/share/alm/serve/" \
    '.[] | select(.name == $n) | if (.dir | startswith($repos)) then .source else .dir end'
}
same_source() { [ "$(current_source)" = "$SOURCE" ]; }
# Unless told what to run, stay on what prm runs now.
keep_source() { if [ -z "${PRM_SOURCE:-}" ] && known; then SOURCE=$(current_source); fi; }

launch() {
  local args=(start "$1" --name "$NAME" --port "$PORT" --yes --wait 60)
  if has_proxy; then args+=(--proxy "$HOST"); fi
  serve "${args[@]}"
}

up() {
  command -v bun >/dev/null || die "bun not found"
  command -v gh >/dev/null || die "gh not found"
  command -v jq >/dev/null || die "jq not found"
  allow_host
  local before=
  if known && ! same_source; then
    before=$(current_source)
    echo "prm: switching from $before to $SOURCE"
    # Not rm: after that, alm starts the next version from the old one's checkout.
    serve stop "$NAME" >/dev/null || true
  fi
  if answering; then echo "prm $(version) is running → $URL"; return 0; fi
  if ! launch "$SOURCE"; then
    [ -n "$before" ] || die "couldn't start $SOURCE"
    echo "prm: couldn't start $SOURCE; going back to $before" >&2
    launch "$before" || die "couldn't start $before either (prm logs)"
    exit 1
  fi
  if has_proxy; then u=$(alm proxy url "$NAME" 2>/dev/null) && URL=$u; fi
  answering && echo "prm $(version) → $URL"
}

version() { health | jq -r '.version // "unknown"' 2>/dev/null || echo "not running"; }

case "${1:-up}" in
  -h|--help|help) usage ;;
  up|start)
    if [ -n "${2:-}" ]; then SOURCE=$(source_for "$2"); fi
    up ;;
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
    keep_source
    if known && same_source; then serve restart "$NAME"; else up; fi ;;
  open)
    keep_source
    up
    open "$URL" 2>/dev/null || xdg-open "$URL" ;;
  version) version ;;
  status)
    if answering; then echo "prm $(version) is running → $URL"; else echo "prm is stopped (prm up)"; fi
    if known; then echo "runs $(current_source)"; fi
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
