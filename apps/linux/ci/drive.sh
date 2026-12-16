#!/usr/bin/env bash
# Drives the Linux app under Xvfb with xdotool (the IME spike's approach, apps/linux/spikes/ime/ci) and takes a screenshot at each step.
# Usage: drive.sh <app dir containing Notivelo.dll> <output dir>     (DISPLAY set, inside dbus-run-session)
# Steps: 1 start in the offline sample (NOTIVELO_SOURCE=offline: sample notebooks + a page of editable boxes, no server; the Windows UI tests' mode)
#        and shoot the sidebar + page list; 2 the start page ("UI test") with its editable boxes; 3 click into a box, type, shoot;
#        4 open another page from the list and shoot it.
# Then the input method phases (the IME spike's driver, apps/linux/spikes/ime/ci, on a real page box; the app restarted per phase):
#        I IBus anthy (Japanese): preedit drawn inline in the box, candidate window at the caret, Enter commits once;
#        K IBus xkb:us::eng: a dead key (dead_acute e) composes é; P IBus libpinyin: nihao + Space commits 你好 once;
#        F Fcitx5 pinyin commit (informational).
# Every check is a row in results.md; a FAIL row fails the job (INFO rows never do).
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
# the text came through the input sink (the hidden Uno TextBox the IME talks to), not the box's key-character fallback, and only once
TXT=$TMPDIR/notivelo-text.log
n=$(P count "$LOG" ' IME_FOCUS (sink got focus|sink focus .* ok=True)'); if [ "$n" -gt 0 ]; then row PASS "input sink has the keyboard" "$(grep -m1 ' IME_FOCUS sink' "$LOG" | cut -d' ' -f2-)"; else row FAIL "input sink has the keyboard" "no IME_FOCUS sink line in events.log: $(grep ' IME_FOCUS' "$LOG" | head -3 | cut -d' ' -f2- | tr '\n' ';')"; fi
n=$(P count "$TXT" 'TextUpdating'); if [ "$n" -gt 0 ]; then row PASS "typing goes through the text input seam" "$n TextUpdating lines in notivelo-text.log"; else row FAIL "typing goes through the text input seam" "no TextUpdating line in notivelo-text.log"; fi
n=$(P count "$TXT" 'chars typed by the fallback'); if [ "$n" -eq 0 ]; then row PASS "no key-character fallback" "0 'chars typed by the fallback' lines"; else row FAIL "no key-character fallback" "$n lines: $(grep -m2 'chars typed by the fallback' "$TXT" | tr '\n' ';')"; fi
P box "$PROBE" "$RES" "typed text once (not doubled)" '^box-box-b$' once-re '( typed on Linux)' || FAILS=$((FAILS+1))
xdotool key --clearmodifiers --delay 150 BackSpace BackSpace; sleep 2
P box "$PROBE" "$RES" "BackSpace x2 reaches the editor" '^box-box-b$' text-re 'typed on Lin\s*$' || FAILS=$((FAILS+1))
xdotool type --delay 120 "ux"; sleep 2
P box "$PROBE" "$RES" "typing after BackSpace" '^box-box-b$' text-re 'typed on Linux\s*$' || FAILS=$((FAILS+1))

# 4: open another page from the list (Canvas: the sample's read-only canvas page)
if clickon id '^page-row-canvas$' || clickon id '^page-row-'; then row PASS "page row clicked" ""; else row FAIL "page row clicked" "no page row to click"; fi
if waitprobe text '^Canvas$' 10 && P has "$PROBE" id '^page-title$'; then row PASS "other page open" "title Canvas"; else row FAIL "other page open" "no Canvas title"; fi
shot 4-other-page

kill "$APP_PID" 2>/dev/null; sleep 1; kill -9 "$APP_PID" 2>/dev/null; wait "$APP_PID" 2>/dev/null

# ================================================================ input methods
# Each phase starts the app afresh (own probe, event log and notivelo-text.log) and types into the start page's empty box (box-box-a).
section() { echo "| | **$1** | |" >> "$RES"; echo "=== $1"; }
info() { echo "| INFO | $1 | $2 |" >> "$RES"; echo "INFO $1: $2"; }
k() { xdotool key --clearmodifiers --delay 150 "$@"; sleep 0.7; }
t() { xdotool type --delay 150 "$1"; sleep 1; }
ishot() { sleep 0.5; import -window root "$OUT/$1.png" 2>/dev/null || echo "screenshot $1 failed"; P dump "$PROBE" > "$OUT/$1-probe.txt" 2>&1; }
chk() { sleep 1.6; P box "$PROBE" "$RES" "$1" '^box-box-a$' "$2" "$3" ${4:+INFO} || FAILS=$((FAILS+1)); }   # name mode expected [info]
cand() { xwininfo -root -tree > "$OUT/xtree-$1.txt" 2>&1; P candidate "$LOG" "$RES" "$2" "$WID" ${3:+INFO} || FAILS=$((FAILS+1)); }
has_owner() { dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.NameHasOwner "string:$1" 2>/dev/null | grep -q 'boolean true'; }

start_app() { # phase
  PROBE=$OUT/probe-$1.jsonl; LOG=$OUT/events-$1.log
  export NOTIVELO_PROBE=$PROBE NOTIVELO_LOG=$LOG XDG_DATA_HOME=$OUT/xdg-$1/data XDG_CACHE_HOME=$OUT/xdg-$1/cache TMPDIR=$OUT/tmp-$1
  mkdir -p "$TMPDIR"
  dotnet "$APPDIR/Notivelo.dll" > "$OUT/console-$1.log" 2>&1 &
  APP_PID=$!; WID=""
  for _ in $(seq 1 120); do
    WID=$(xdotool search --onlyvisible --name "^Notivelo$" 2>/dev/null | head -n1)
    [ -n "$WID" ] && [ -s "$PROBE" ] && break
    kill -0 "$APP_PID" 2>/dev/null || break
    sleep 0.5
  done
  if [ -z "$WID" ] || ! waitprobe id '^box-box-a$' 30; then row FAIL "app ($1) started with the start page's boxes" "wid='$WID' (see console-$1.log)"; tail -n 40 "$OUT/console-$1.log"; stop_app; return 1; fi
  xdotool windowfocus --sync "$WID" 2>/dev/null || true
  sleep 2
  clickon id '^box-box-a$' 0 0; sleep 1
  if grep -q ' IME_FOCUS \(sink got focus\|sink focus .* ok=True\)' "$LOG"; then return 0; fi
  row FAIL "app ($1): the input sink took the keyboard after a click in box-box-a" "$(grep ' IME_FOCUS' "$LOG" | tail -n 3 | cut -d' ' -f2- | tr '\n' ';')"
  return 0
}
stop_app() { [ -n "${APP_PID:-}" ] && { kill "$APP_PID" 2>/dev/null; sleep 1; kill -9 "$APP_PID" 2>/dev/null; wait "$APP_PID" 2>/dev/null; }; APP_PID=""; }
commits() { P count "$LOG" ' IME_COMMIT '; }
textlog_fallback() { local n; n=$(P count "$TMPDIR/notivelo-text.log" 'chars typed by the fallback'); if [ "$n" -eq 0 ]; then row PASS "$1: no key-character fallback" "0 lines"; else row FAIL "$1: no key-character fallback" "$n lines: $(grep -m2 'chars typed by the fallback' "$TMPDIR/notivelo-text.log" | tr '\n' ';')"; fi; }

section "IBus setup"
export GTK_IM_MODULE=ibus QT_IM_MODULE=ibus XMODIFIERS=@im=ibus
ibus-daemon -drx > "$OUT/ibus-daemon.log" 2>&1
sleep 4
has_owner org.freedesktop.IBus && info "ibus-daemon on the bus" "org.freedesktop.IBus owned" || row FAIL "ibus-daemon on the bus" "org.freedesktop.IBus NOT owned (see ibus-daemon.log)"
if ! has_owner org.freedesktop.portal.IBus; then
  for p in /usr/libexec/ibus-portal /usr/lib/ibus/ibus-portal; do [ -x "$p" ] && { "$p" > "$OUT/ibus-portal.log" 2>&1 & break; }; done
  sleep 2
fi
has_owner org.freedesktop.portal.IBus && info "IBus portal" "org.freedesktop.portal.IBus owned" || info "IBus portal" "NOT owned"
ibus list-engine > "$OUT/ibus-engines.txt" 2>&1 || true
info "IBus engines (anthy/libpinyin/xkb us)" "$(grep -Eo '^\s*(anthy|libpinyin|xkb:us::eng)\b' "$OUT/ibus-engines.txt" | tr -d ' ' | tr '\n' ' ')"
gsettings set org.freedesktop.ibus.engine.anthy.common input-mode 0 2>/dev/null || true

section "I. IBus anthy (Japanese) in a page box: preedit inline, candidate window at the caret, commit"
if start_app ime-anthy; then
  ibus engine xkb:us::eng; sleep 1
  t "abc "
  chk "anthy: Latin typing through IBus" text-re '^abc\s*$'
  ibus engine anthy; sleep 1.5; info "ibus engine" "$(ibus engine 2>&1)"
  # make sure anthy is in hiragana mode (it can start in Latin input)
  t "a"
  if ! grep -q ' IME_COMP_START ' "$LOG"; then
    k BackSpace
    for toggle in ctrl+j Hiragana_Katakana Zenkaku_Hankaku ctrl+space; do
      k "$toggle"; t "a"
      if grep -q ' IME_COMP_START ' "$LOG"; then info "anthy hiragana mode switched on with" "$toggle"; break; fi
      k BackSpace
    done
  fi
  grep -q ' IME_COMP_START ' "$LOG" && k Escape
  t "nihongo"
  chk "anthy: preedit drawn inline in the box (marked text)" marked-re '^[぀-ゟー]+$'
  ishot 5-ime-anthy-preedit
  k space; sleep 1
  chk "anthy: converted preedit still marked" marked-re '.'
  k space; sleep 1.5
  ishot 6-ime-anthy-candidates
  cand anthy "anthy: candidate window at the box's caret"
  before=$(commits)
  k Return; sleep 1
  chk "anthy: Enter commits Japanese text after the Latin text" text-re '^abc [一-鿿぀-ヿ]+\s*$'
  chk "anthy: committed text not doubled" once-re '^abc ([一-鿿぀-ヿ]+)'
  chk "anthy: no marked text after the commit" unmarked ''
  n=$(( $(commits) - before )); if [ "$n" -eq 1 ]; then row PASS "anthy: one IME_COMMIT for one Enter" "$(grep ' IME_COMMIT ' "$LOG" | tail -n1 | cut -d' ' -f2-)"; else row FAIL "anthy: one IME_COMMIT for one Enter" "$n"; fi
  ishot 7-ime-anthy-committed
  t "ka"; k Escape; sleep 1
  chk "anthy: Escape cancels a composition (nothing committed, no marked text)" once-re '^abc ([一-鿿぀-ヿ]+)\s*$' info
  textlog_fallback "anthy"
  ibus engine xkb:us::eng
  stop_app
fi

section "K. IBus xkb:us::eng: dead key"
if start_app ime-deadkey; then
  ibus engine xkb:us::eng; sleep 1; info "ibus engine" "$(ibus engine 2>&1)"
  t "caf"
  k dead_acute e
  chk "dead_acute + e composes é through IBus" text-re '^café\s*$'
  ishot 8-ime-deadkey
  textlog_fallback "dead key"
  stop_app
fi

section "P. IBus libpinyin (Chinese)"
if start_app ime-pinyin; then
  ibus engine libpinyin; sleep 1.5; info "ibus engine" "$(ibus engine 2>&1)"
  t "nihao"; sleep 1
  chk "libpinyin: preedit drawn inline in the box" marked-re '.'
  ishot 9-ime-pinyin-preedit
  cand pinyin "libpinyin: candidate window at the box's caret" info
  k space; sleep 1
  chk "libpinyin: Space commits 你好" text-re '^你好\s*$'
  chk "libpinyin: no marked text after the commit" unmarked ''
  ishot 10-ime-pinyin-committed
  textlog_fallback "libpinyin"
  ibus engine xkb:us::eng
  stop_app
fi
ibus exit 2>/dev/null || true
pkill -f ibus-portal 2>/dev/null || true
sleep 2

section "F. Fcitx5 pinyin (informational)"
if command -v fcitx5 >/dev/null; then
  export GTK_IM_MODULE=fcitx QT_IM_MODULE=fcitx XMODIFIERS=@im=fcitx
  mkdir -p "$HOME/.config/fcitx5"
  printf '[Groups/0]\nName=Default\nDefault Layout=us\nDefaultIM=pinyin\n\n[Groups/0/Items/0]\nName=keyboard-us\nLayout=\n\n[Groups/0/Items/1]\nName=pinyin\nLayout=\n\n[GroupOrder]\n0=Default\n' > "$HOME/.config/fcitx5/profile"
  fcitx5 -d --replace > "$OUT/fcitx5.log" 2>&1
  sleep 5
  has_owner org.fcitx.Fcitx5 && info "fcitx5 on the bus" "org.fcitx.Fcitx5 owned" || info "fcitx5 on the bus" "NOT owned"
  if start_app ime-fcitx; then
    fcitx5-remote -o 2>/dev/null; fcitx5-remote -s pinyin 2>/dev/null; sleep 1
    info "fcitx5-remote state / im" "$(fcitx5-remote 2>&1) / $(fcitx5-remote -n 2>&1)"
    t "nihao"; sleep 1
    chk "fcitx5: pinyin preedit in the box" marked-re '.' info
    ishot 11-ime-fcitx-preedit
    k space; sleep 1
    chk "fcitx5: Space commits Chinese once" once-re '^([一-鿿]+)\s*$' info
    ishot 12-ime-fcitx-committed
    stop_app
  fi
  fcitx5-remote -e 2>/dev/null || pkill fcitx5 2>/dev/null || true
else
  info "fcitx5" "not installed"
fi

echo "$FAILS" > "$OUT/fails"
[ "$FAILS" -eq 0 ]
