#!/usr/bin/env bash
# prm — pull-request dashboard for every gh account, at http://localhost:4280
#
#   prm up              start it in the background (the default)
#   prm down            stop it (tracked repositories are kept)
#   prm restart         stop and start again, e.g. after changing its code
#   prm open            start it if needed, and open it in the browser
#   prm status          whether it is running, and the repositories it tracks
#   prm logs [-f]       show (or follow) its output
#
#   PRM_PORT=N          serve on another port (default 4280)
#   PRM_HOST=NAME       also serve it at https://NAME through `alm proxy` (default pr.git;
#                       empty turns it off)
#   PRM_DIR=PATH        the project (default: the checkout this script lives in)
#
# It runs through `serve` (it shows as "prm" in `serve ls`) and keeps running
# after the terminal closes. It reads GitHub as each account `gh auth status`
# lists; the tokens stay inside the server. Tracked repositories live in
# ~/.config/pr-dashboard/state.json.
#
# alm:complete: up[Start it in the background] down[Stop it] restart[Stop and start again] open[Open in the browser] status[Is it running] logs[Show its output] --help
# alm:complete logs: -f[Follow]
set -euo pipefail

# alm runs this through a symlink; the project is the folder above the real file.
DIR=${PRM_DIR:-$(cd "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/.." && pwd)}
PORT=${PRM_PORT:-4280}
NAME=prm
URL=http://localhost:$PORT
HOST=${PRM_HOST-pr.git}
STATE=${PRDASH_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/pr-dashboard}/state.json
INSTANCE=${XDG_CONFIG_HOME:-$HOME/.config}/alm/serve/instances/$NAME.env

usage() { awk 'NR > 1 { if (/^# alm:/) exit; sub(/^# ?/, ""); print }' "$0"; }
die() { echo "prm: $*" >&2; exit 1; }
serve() { alm run serve "$@"; }
answering() { curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/api/health" 2>/dev/null; }
known() { [ -f "$INSTANCE" ]; }
has_proxy() { [ -n "$HOST" ] && alm proxy --help >/dev/null 2>&1; }
# link: serve prm at https://$HOST too (alm proxy follows it across restarts).
link() {
  has_proxy || return 0
  # The dashboard only answers to local names; let it answer to this one too.
  mkdir -p "$(dirname "$STATE")"
  grep -qxF "$HOST" "$(dirname "$STATE")/hosts" 2>/dev/null || echo "$HOST" >>"$(dirname "$STATE")/hosts"
  alm proxy --source=serve -q -- "$NAME" "$HOST" && URL=$(alm proxy url "$NAME")
  return 0
}
if has_proxy; then u=$(alm proxy url "$NAME" 2>/dev/null) && URL=$u; fi

up() {
  if answering; then link; echo "prm is running → $URL"; return 0; fi
  [ -f "$DIR/src/server.ts" ] || die "no dashboard at $DIR (set PRM_DIR)"
  command -v bun >/dev/null || die "bun not found"
  command -v gh >/dev/null || die "gh not found"
  serve start "$DIR" --name "$NAME" --port "$PORT" --yes --wait 30
  link
}

case "${1:-up}" in
  -h|--help|help) usage ;;
  up|start) up ;;
  down|stop)
    if known; then serve stop "$NAME"; else echo "prm is not running"; fi ;;
  restart)
    if known; then serve restart "$NAME"; else up; fi ;;
  open)
    up
    open "$URL" 2>/dev/null || xdg-open "$URL" ;;
  status)
    if answering; then echo "prm is running → $URL"; else echo "prm is stopped (prm up)"; fi
    if [ -s "$STATE" ] && command -v jq >/dev/null; then
      echo "tracking $(jq '.tracked | length' "$STATE") repositories ($STATE):"
      jq -r '.tracked[] | "  \(.repo)  (as \(.account))"' "$STATE"
    fi ;;
  logs|log)
    shift
    known || die "prm has not been started yet (prm up)"
    serve logs "$NAME" "$@" ;;
  *) die "unknown command '$1' (see --help)" ;;
esac
