#!/usr/bin/env bash
# Drives the Linux app under Xvfb with xdotool (the IME spike's approach, apps/linux/spikes/ime/ci) and takes a screenshot at each step.
# Usage: drive.sh <app dir containing Notivelo.dll> <output dir>     (DISPLAY set, inside dbus-run-session)
# Steps: 1 start in the offline sample (NOTIVELO_SOURCE=offline: sample notebooks + a page of editable boxes, no server; the Windows UI tests' mode)
#        and shoot the sidebar + page list; 2 the start page ("UI test") with its editable boxes; 3 click into a box, type, shoot;
#        4 open another page from the list and shoot it.
# Every check is a row in results.md; a FAIL row of a required step fails the job.
set -u
APPDIR=$(cd "$1" && pwd)
mkdir -p "$2"; OUT=$(cd "$2" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)
PROBE=$OUT/probe.jsonl
LOG=$OUT/events.log
RES=$OUT/results.md
FAILS=0
P() { python3 "$HERE/probe.py" "$@"; }
row() { echo "| $1 | $2 | $3 |" >> "$RES"; echo "$1 $2: $3"; [ "$1" = FAIL ] && FAILS=$((FAILS+1)); return 0; }
shot() { sleep 0.7; import -window root "$OUT/$1.png" 2>/dev/null && echo "screenshot $1" || echo "screenshot $1 failed"; P dump "$PROBE" > "$OUT/$1-probe.txt" 2>&1; }
waitprobe() { # field regex seconds
  for _ in $(seq 1 $(( ${3:-20} * 2 ))); do P has "$PROBE" "$1" "$2" && return 0; kill -0 "$APP_PID" 2>/dev/null || return 1; sleep 0.5; done; return 1; }
clickon() { # field regex [dx dy]: click the centre (plus an offset) of the first matching element
  local xy; xy=$(P find "$PROBE" "$1" "$2") || return 1
  set -- $xy "${3:-0}" "${4:-0}"
  xdotool mousemove --window "$WID" $(( $1 + $3 )) $(( $2 + $4 )) click 1; sleep 1
}

printf '| result | check | detail |\n|---|---|---|\n' > "$RES"

export NOTIVELO_SOURCE=offline NOTIVELO_PROBE=$PROBE NOTIVELO_LOG=$LOG NOTIVELO_TRACE=1
export XDG_DATA_HOME=$OUT/xdg/data XDG_CACHE_HOME=$OUT/xdg/cache
# the shared editor logs to $TMPDIR/notivelo-text.log (BoxTextView.Log/Trace): keep it with the artifacts
export TMPDIR=$OUT/tmp; mkdir -p "$TMPDIR"
dotnet "$APPDIR/Notivelo.dll" > "$OUT/console.log" 2>&1 &
APP_PID=$!
WID=""
for _ in $(seq 1 120); do
  WID=$(xdotool search --onlyvisible --name "^Notivelo$" 2>/dev/null | head -n1)
  [ -n "$WID" ] && [ -s "$PROBE" ] && break
  kill -0 "$APP_PID" 2>/dev/null || break
  sleep 0.5
done
if [ -z "$WID" ]; then
  row FAIL "app started" "no window (see console.log)"; tail -n 80 "$OUT/console.log"; cat "$LOG" 2>/dev/null | tail -n 40
  echo "$FAILS" > "$OUT/fails"; exit 1
fi
row PASS "app started" "window $WID, $(grep -m1 ' CORE ' "$LOG" 2>/dev/null | cut -d' ' -f3- || echo 'core line not logged')"
xwininfo -id "$WID" > "$OUT/xwininfo.txt" 2>&1
xdotool windowfocus --sync "$WID" 2>/dev/null || true
sleep 3

# Until the seams land the window is a placeholder (MainWindow.cs without NV_LINUX_SHELL logs "SHELL placeholder"): the shell steps are SKIP then.
if grep -q ' SHELL placeholder' "$LOG" 2>/dev/null; then
  row SKIP "shell" "placeholder window: the shell is not compiled on Linux yet (pending seams)"
  shot 1-placeholder
  kill "$APP_PID" 2>/dev/null; sleep 1; kill -9 "$APP_PID" 2>/dev/null
  echo "$FAILS" > "$OUT/fails"; [ "$FAILS" -eq 0 ]; exit
fi

# 1: sidebar + page list
if waitprobe type '^SidebarView$' 30; then row PASS "sidebar shown" "$(P find "$PROBE" type '^SidebarView$')"; else row FAIL "sidebar shown" "no SidebarView element"; fi
if waitprobe id '^page-row-' 10; then row PASS "page list shown" "$(grep -c '"id": *"page-row-' "$PROBE") page rows"; else row FAIL "page list shown" "no page-row-* element"; fi
shot 1-sidebar-and-list

# 2: the offline sample opens on its "UI test" page: two editable boxes (box-box-a empty, box-box-b "Second box"), as in the Windows UI tests
if waitprobe id '^box-box-' 15; then row PASS "page open with text boxes" "$(grep -o '"id": *"box-box-[^"]*"' "$PROBE" | head -3 | tr '\n' ' ')"; else row FAIL "page open with text boxes" "no box-box-* element"; fi
shot 2-page-open

# 3: click at the end of the second box's text and type
if clickon id '^box-box-b$' 40 0 || clickon id '^box-box-' 40 0; then row PASS "box clicked" ""; else row FAIL "box clicked" "no box"; fi
xdotool key --clearmodifiers End; sleep 0.3
xdotool type --delay 120 " typed on Linux"; sleep 1.5
P dump "$PROBE" > "$OUT/after-typing-probe.txt"
if waitprobe text 'typed on Linux' 5; then row PASS "typed text reached the page" "$(P find "$PROBE" text 'typed on Linux')"; else row FAIL "typed text reached the page" "not in the box readout (see 3-after-typing.png)"; fi
shot 3-after-typing

# 4: open another page from the list (Canvas: the sample's read-only canvas page)
if clickon id '^page-row-canvas$' || clickon id '^page-row-'; then row PASS "page row clicked" ""; else row FAIL "page row clicked" "no page row to click"; fi
if waitprobe text '^Canvas$' 10 && P has "$PROBE" id '^page-title$'; then row PASS "other page open" "title Canvas"; else row FAIL "other page open" "no Canvas title"; fi
shot 4-other-page

kill "$APP_PID" 2>/dev/null; sleep 1; kill -9 "$APP_PID" 2>/dev/null; wait "$APP_PID" 2>/dev/null
echo "$FAILS" > "$OUT/fails"
[ "$FAILS" -eq 0 ]
