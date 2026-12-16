#!/usr/bin/env bash
# Look-parity shots: the same offline sample screens the Windows UI tests photograph (apps/windows/Notivelo.Windows.UiTests/LookShots.cs, files
# <screen>-hybrid.png, client 1180x820), taken on Linux at the same client size and theme. Usage: parity.sh <app dir> <out dir>.
# Files: <screen>-hybrid.png in <out dir>. The comparison (side by side + difference) is made by parity-compare.py.
set -u
APPDIR=$(cd "$1" && pwd); mkdir -p "$2"; OUT=$(cd "$2" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)
PROBE=$OUT/probe.jsonl
P() { python3 "$HERE/probe.py" "$@"; }
export NOTIVELO_SOURCE=offline NOTIVELO_THEME=hybrid NOTIVELO_PROBE=$PROBE NOTIVELO_LOG=$OUT/events.log
export XDG_DATA_HOME=$OUT/xdg/data XDG_CACHE_HOME=$OUT/xdg/cache TMPDIR=$OUT/tmp; mkdir -p "$TMPDIR"
dotnet "$APPDIR/Notivelo.dll" > "$OUT/console.log" 2>&1 &
APP_PID=$!
WID=""
for _ in $(seq 1 120); do
  WID=$(xdotool search --onlyvisible --name "^Notivelo$" 2>/dev/null | head -n1)
  [ -n "$WID" ] && [ -s "$PROBE" ] && break
  sleep 0.5
done
[ -z "$WID" ] && { echo "no window"; tail -n 40 "$OUT/console.log"; exit 1; }
xdotool windowfocus --sync "$WID" 2>/dev/null || true
sleep 4
shoot() { sleep 1; import -window "$WID" "$OUT/$1-hybrid.png" && echo "shot $1 $(identify -format '%wx%h' "$OUT/$1-hybrid.png")"; P dump "$PROBE" > "$OUT/$1-probe.txt" 2>&1; }
click() { # id regex
  for _ in $(seq 1 20); do
    if xy=$(P find "$PROBE" id "$1"); then set -- $xy; xdotool mousemove --window "$WID" "$1" "$2" click 1; sleep 1.2; return 0; fi
    sleep 0.5
  done
  echo "no element $1"; return 1
}
# the order of LookShots: the start page ("UI test": box a, box b) first, then the pages
shoot canvas-unfocused
click '^page-row-canvas$' && shoot page-canvas
click '^page-row-settings-ink$' && shoot page-ink
click '^rail-tasks$' && shoot tasks
kill "$APP_PID" 2>/dev/null; sleep 1; kill -9 "$APP_PID" 2>/dev/null
ls -l "$OUT"/*.png
