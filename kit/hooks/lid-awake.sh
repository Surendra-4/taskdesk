#!/bin/bash
# Keeps the Mac awake, lid closed too, while any Claude Code session is working.
# Hooks call it with the hook JSON (session_id) on stdin:
#   busy  UserPromptSubmit and PreToolUse (every tool call, subagents included)
#   idle  Stop or StopFailure: the turn ended. The session still counts for GRACE_MIN minutes, so
#         background agents and commands that act again in that time keep it awake.
#   end   SessionEnd
# With at least one counted session sleep is disabled (pmset disablesleep 1),
# otherwise allowed again (disablesleep 0).
# Needs the sudoers rule /etc/sudoers.d/pmset-awake for exactly these two pmset calls
# (taskdesk setup --awake prints it). StopFailure (a turn that ended in an error, e.g. the
# usage limit) counts as idle too, else sleep would stay off until STALE_MIN.
# Each marker holds the PID and start time of the session's claude process. A marker whose
# process is gone (crash, force quit, app restart) is dropped at the next check; the taskdesk
# sync job runs `recompute` every 10 minutes, so this also happens when no session is active.
# A turn interrupted with Esc fires no Stop hook; its marker goes after STALE_MIN without activity.
set -u

STATE_DIR="$HOME/.claude/awake"
GRACE_MIN=15   # minutes a session still counts after its turn ended
STALE_MIN=45   # busy markers without any activity for 45 min (interrupted turns) are dropped
LOCK="$STATE_DIR/.lock"
STATE="$STATE_DIR/.state" # last value set: 1 = sleep disabled
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"

current_state() {
  pmset -g | awk '/SleepDisabled/ {print $2}'
}

# Start time of a process, whitespace normalized ("" when it is gone). Always in English (LC_ALL=C): ps prints it in
# the caller's language, and a marker is written and checked by processes with different ones (a Terminal's hooks,
# the service with en_US.UTF-8, the sync job with none), which would drop a marker whose session still runs.
started() {
  LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null | awk '{$1 = $1; print}'
}

# "PID start-time" of the nearest claude (or node) ancestor, the process that runs this hook.
owner() {
  local p=$PPID _ comm
  for _ in 1 2 3 4 5 6; do
    [ -z "$p" ] || [ "$p" -le 1 ] && return 0
    comm="$(ps -o comm= -p "$p" 2>/dev/null)"
    case "${comm##*/}" in
      claude | node)
        echo "$p $(started "$p")"
        return 0
        ;;
    esac
    p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')"
  done
}

# True while the process recorded in the marker still runs (or nothing was recorded).
alive() {
  local pid start
  read -r pid start <"$1" 2>/dev/null || return 0
  [ -z "$pid" ] && return 0
  [ "$(started "$pid")" = "$start" ]
}

recompute() {
  local f
  for f in "$STATE_DIR"/*.busy "$STATE_DIR"/*.idle; do
    [ -e "$f" ] && ! alive "$f" && rm -f "$f"
  done
  find "$STATE_DIR" -name '*.busy' -mmin +"$STALE_MIN" -delete
  find "$STATE_DIR" -name '*.idle' -mmin +"$GRACE_MIN" -delete
  local want=0
  [ -n "$(find "$STATE_DIR" \( -name '*.busy' -o -name '*.idle' \) -print -quit)" ] && want=1
  if [ "$(current_state)" = "$want" ]; then
    echo "$want" >"$STATE"
    return 0
  fi
  if sudo -n /usr/bin/pmset -a disablesleep "$want" 2>/dev/null; then
    echo "$want" >"$STATE"
  else
    echo "lid-awake: sudoers rule for pmset disablesleep is missing" >&2
  fi
}

locked_recompute() {
  /usr/bin/lockf -k -t 10 "$LOCK" "$SELF" recompute </dev/null
}

session_id() {
  grep -oE '"session_id"[[:space:]]*:[[:space:]]*"[A-Za-z0-9_-]+"' | head -1 |
    sed -E 's/.*"([A-Za-z0-9_-]+)"$/\1/'
}

mode="${1:-}"
mkdir -p "$STATE_DIR"
if [ "$mode" = recompute ]; then
  recompute
  exit 0
fi

id="$(session_id)"
[ -z "$id" ] && id=unknown
busy="$STATE_DIR/$id.busy"
idle="$STATE_DIR/$id.idle"

case "$mode" in
  busy)
    rm -f "$idle"
    me="$(owner)"
    if [ -e "$busy" ] && [ "$(cat "$busy")" = "$me" ] && [ "$(cat "$STATE" 2>/dev/null)" = 1 ]; then
      touch "$busy" # fast path: sleep is already disabled
      exit 0
    fi
    echo "$me" >"$busy"
    ;;
  idle)
    rm -f "$busy"
    owner >"$idle"
    # Look again once the grace period is over.
    nohup /bin/bash -c "sleep $(((GRACE_MIN + 1) * 60)); /usr/bin/lockf -k -t 10 '$LOCK' '$SELF' recompute" \
      >/dev/null 2>&1 </dev/null &
    ;;
  end)
    rm -f "$busy" "$idle"
    ;;
  *)
    echo "usage: $0 busy|idle|end" >&2
    exit 1
    ;;
esac

locked_recompute
exit 0
