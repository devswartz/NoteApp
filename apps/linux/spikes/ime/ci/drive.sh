#!/usr/bin/env bash
# Drives the IME spike under Xvfb with xdotool, IBus and Fcitx5. CI only (see .github/workflows/linux-uno-spike-ime.yml).
# Usage: drive.sh <dir containing ImeSpike.dll> <output dir>   (run inside dbus-run-session, DISPLAY set)
set -u
APPDIR=$(cd "$1" && pwd)
mkdir -p "$2"; OUT=$(cd "$2" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)
PY="python3 $HERE/spike.py"
RES=$OUT/results.md
CORE_FAIL=0
LOG=""; WID=""; APP_PID=""

printf '| result | check | expected | actual |\n|---|---|---|---|\n' > "$RES"

section() { echo "| | **$1** | | |" >> "$RES"; echo "=== $1"; }
shot() { sleep 0.5; import -window root "$OUT/shot-$1.png" 2>/dev/null || echo "screenshot $1 failed"; }
k() { xdotool key --clearmodifiers --delay 150 "$@"; sleep 0.7; }
t() { xdotool type --delay 150 "$1"; sleep 1; }
core_mark() { if [ "${1:-}" = core ] && tail -n1 "$RES" | grep -q '^| FAIL'; then CORE_FAIL=$((CORE_FAIL+1)); fi; }
check() { $PY check "$LOG" "$RES" "$1" "$2" "${3:-eq}"; core_mark "${4:-}"; }
grepc() { $PY grep "$1" "$RES" "$2" "$3"; core_mark "${4:-}"; }
note() { echo "| INFO | $1 | | $2 |" >> "$RES"; echo "INFO $1: $2"; }
click() { # element fraction-of-width
  local xy; xy=$($PY point "$LOG" "$1" "${2:-0.5}") || return
  # shellcheck disable=SC2086
  xdotool mousemove --window "$WID" $xy click 1; sleep 0.8
}
candidate() { xwininfo -root -tree > "$OUT/xtree-$1.txt" 2>&1; $PY candidate "$LOG" "$RES" "$2" "$WID" "${4:-sink}"; core_mark "${3:-}"; }

start_app() {
  LOG=$OUT/events-$1.log
  SPIKE_LOG=$LOG dotnet "$APPDIR/ImeSpike.dll" > "$OUT/console-$1.log" 2>&1 &
  APP_PID=$!
  WID=""
  for _ in $(seq 1 120); do
    WID=$(xdotool search --onlyvisible --name "IME Spike" 2>/dev/null | head -n1)
    [ -n "$WID" ] && grep -q ' LAYOUT ' "$LOG" 2>/dev/null && break
    kill -0 "$APP_PID" 2>/dev/null || break
    sleep 0.5
  done
  if [ -z "$WID" ] || ! grep -q ' LAYOUT ' "$LOG" 2>/dev/null; then
    echo "| FAIL | app $1 started | window + LAYOUT line | wid='$WID' (see console-$1.log) |" >> "$RES"
    CORE_FAIL=$((CORE_FAIL+1))
    tail -n 60 "$OUT/console-$1.log"
    return 1
  fi
  sleep 2
  xdotool windowfocus --sync "$WID" 2>/dev/null || true
  xwininfo -id "$WID" > "$OUT/xwininfo-app-$1.txt" 2>&1
  click view 0.98
  return 0
}

stop_app() {
  [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null
  sleep 1; [ -n "$APP_PID" ] && kill -9 "$APP_PID" 2>/dev/null
  wait "$APP_PID" 2>/dev/null
  APP_PID=""
}

has_owner() {
  dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.NameHasOwner "string:$1" 2>/dev/null | grep -q 'boolean true'
}

# ---------------------------------------------------------------- A: no IME
section "A. plain typing, navigation, selection, shortcuts, focus (UNO_IM_MODULE=none, no IME daemon)"
export UNO_IM_MODULE=none
if start_app a; then
  check "click gives focus" true focused core
  t "Hello world";            check "ASCII typing" "Hello world" eq core
  t " café naïve";            check "accented chars (xdotool keysym remap)" "Hello world café naïve" eq core
  shot a1-typed
  k Home; k shift+Right shift+Right shift+Right shift+Right shift+Right
  check "Home + Shift+Right x5 selects 0..5" "0,5" sel core
  shot a2-selection
  k ctrl+c
  clip=$(timeout 5 xclip -o -selection clipboard 2>/dev/null)
  if [ "$clip" = "Hello" ]; then echo "| PASS | Ctrl+C puts text on the X CLIPBOARD | xclip reads \`Hello\` | \`$clip\` |" >> "$RES"
  else echo "| FAIL | Ctrl+C puts text on the X CLIPBOARD | xclip reads \`Hello\` | \`$clip\` |" >> "$RES"; CORE_FAIL=$((CORE_FAIL+1)); fi
  k End; k ctrl+v; sleep 1;   check "End + Ctrl+V" "Hello world café naïveHello" eq core
  k BackSpace BackSpace;      check "BackSpace x2" "Hello world café naïveHel" eq core
  k Left Left Left Delete;    check "Left x3 + Delete" "Hello world café naïveel" eq core
  k ctrl+Left;                check "Ctrl+Left word jump (to the start of naïveel)" "17,17" sel core
  k ctrl+a; t "Z";            check "Ctrl+A then type replaces all" "Z" eq core
  k shift+Left; t "ab";       check "Shift+Left then type replaces selection" "ab" eq core
  click other 0.5; t "q";     check "after clicking the button, typing does not reach the view" "ab" eq core
  check "focus moved away" false focused core
  click view 0.98; t "c";     check "click back at end, type" "abc" eq core
  k ctrl+z;                   check "Ctrl+Z goes to the editor; the sink's own undo inserts nothing" "abc" eq core
  k ctrl+a ctrl+x;            check "Ctrl+A Ctrl+X" "" eq core
  echo "$(date +%s%3N) DRIVER pasting from an external X client" >> "$LOG"
  printf 'from-xclip' | timeout 5 xclip -selection clipboard -i 2>/dev/null &
  sleep 1; k ctrl+v; sleep 1; check "Ctrl+V of text owned by another X client" "from-xclip" eq
  k ctrl+a; t "x"
  k dead_acute e;             check "dead_acute + e without IME (informational)" "é" contains
  k Return Tab shift+Tab
  grepc "$LOG" "Enter reaches the editor as a key" "EDIT enter" core
  grepc "$LOG" "Tab reaches the editor as a key" "EDIT tab" core
  grepc "$LOG" "Shift+Tab reaches the editor as a key" "EDIT shift-tab" core
  shot a3-end
  stop_app
fi
unset UNO_IM_MODULE

# ---------------------------------------------------------------- IBus
section "IBus setup"
export GTK_IM_MODULE=ibus QT_IM_MODULE=ibus XMODIFIERS=@im=ibus
ibus-daemon -drx > "$OUT/ibus-daemon.log" 2>&1
sleep 4
has_owner org.freedesktop.IBus && note "ibus-daemon on the bus" "org.freedesktop.IBus owned" || note "ibus-daemon on the bus" "NOT owned"
if ! has_owner org.freedesktop.portal.IBus; then
  for p in /usr/libexec/ibus-portal /usr/lib/ibus/ibus-portal; do [ -x "$p" ] && { "$p" > "$OUT/ibus-portal.log" 2>&1 & break; }; done
  sleep 2
fi
has_owner org.freedesktop.portal.IBus && note "IBus portal" "org.freedesktop.portal.IBus owned" || note "IBus portal" "NOT owned"
ibus list-engine > "$OUT/ibus-engines.txt" 2>&1 || true
note "IBus engines (anthy/libpinyin/xkb us)" "$(grep -Eo '^\s*(anthy|libpinyin|xkb:us::eng)\b' "$OUT/ibus-engines.txt" | tr -d ' ' | tr '\n' ' ')"

section "B. IBus, xkb:us::eng engine (keys pass through the IME)"
if start_app b; then
  grepc "$OUT/console-b.log" "Uno picked an IBus input method" "(?i)ibus" core
  ibus engine xkb:us::eng; sleep 1; note "ibus engine" "$(ibus engine 2>&1)"
  t "plain";                  check "typing through IBus" "plain" eq core
  k BackSpace Left;           check "BackSpace + Left through IBus" "3,3" sel core
  k shift+Home;               check "Shift+Home through IBus" "3,0" sel core
  k End; k dead_acute e;      check "dead_acute + e through IBus (simple engine compose)" "plaié" eq core
  k ctrl+a ctrl+c; clip=$(timeout 5 xclip -o -selection clipboard 2>/dev/null)
  note "Ctrl+A Ctrl+C under IBus, clipboard" "\`$clip\`"
  shot b1-ibus-xkb
  stop_app
fi

japanese() { # phase engine label core?
  local phase=$1 engine=$2 label=$3 core=${4:-}
  section "$phase. IBus $label (Japanese): preedit, conversion, candidate window, commit"
  start_app "$phase" || return
  t "abc "
  ibus engine "$engine"; sleep 1.5; note "ibus engine" "$(ibus engine 2>&1)"
  # Make sure the engine is in hiragana mode: some engines start in Latin/direct input.
  t "a"
  if ! grep -q ' COMP_START ' "$LOG"; then
    k BackSpace
    for toggle in ctrl+j Hiragana_Katakana Zenkaku_Hankaku ctrl+space; do
      k "$toggle"; t "a"
      if grep -q ' COMP_START ' "$LOG"; then note "$label hiragana mode switched on with" "$toggle"; break; fi
      k BackSpace
    done
  fi
  grep -q ' COMP_START ' "$LOG" && k Escape
  t "nihongo"
  check "$label preedit shown while composing" "" marked $core
  grepc "$LOG" "$label composition events reach the sink" " COMP_(START|UPDATE) " $core
  shot "$phase"1-preedit
  k space; sleep 1;           check "$label converted preedit still shown" "" marked
  shot "$phase"2-converted
  k space; sleep 1.5
  shot "$phase"3-candidates
  candidate "$phase"3 "$label candidate window at the caret" $core
  k Return; sleep 1;          check "$label Enter commits Japanese text" "" cjk $core
  check "$label commit lands after the existing text" "abc " contains $core
  shot "$phase"4-committed
  t "ka"; k Escape; sleep 1;  check "$label Escape cancels the composition (no preedit left)" "" unmarked
  note "$label state after Escape (ka should not be committed)" "$(grep ' STATE ' "$LOG" | tail -n1 | cut -d' ' -f3-)"
  # The stock TextBox under the same IME, for comparison.
  click reference 0.1; t "nihongo"; sleep 1; shot "$phase"5-reference-preedit
  k space; k space; sleep 1.5; candidate "$phase"5 "$label candidate window on the stock TextBox (comparison)" "" reference; shot "$phase"6-reference-candidates
  k Return
  grepc "$LOG" "$label stock TextBox received the commit" "REF_TEXT .*[぀-ヿ一-鿿]"
  ibus engine xkb:us::eng
  stop_app
}

gsettings set org.freedesktop.ibus.engine.anthy.common input-mode 0 2>/dev/null || true
gsettings list-recursively org.freedesktop.ibus.engine.anthy.common > "$OUT/anthy-gsettings.txt" 2>&1 || true
japanese c anthy anthy core
japanese m mozc-jp mozc

section "D. IBus libpinyin (Chinese)"
if start_app d; then
  ibus engine libpinyin; sleep 1; note "ibus engine" "$(ibus engine 2>&1)"
  t "nihao"; sleep 1
  check "pinyin preedit shown" "" marked core
  shot d1-preedit
  candidate d1 "libpinyin candidate window at the caret" core
  k space; sleep 1;           check "Space commits the first candidate" "你好" contains core
  t "zhongwen"; sleep 1; k 1; sleep 1; check "digit picks a candidate" "中文" contains
  shot d2-committed
  ibus engine xkb:us::eng
  stop_app
fi
ibus exit 2>/dev/null || true
pkill -f ibus-portal 2>/dev/null || true
sleep 2

# ---------------------------------------------------------------- Fcitx5
section "E. Fcitx5 pinyin"
export GTK_IM_MODULE=fcitx QT_IM_MODULE=fcitx XMODIFIERS=@im=fcitx
mkdir -p "$HOME/.config/fcitx5"
cat > "$HOME/.config/fcitx5/profile" <<'EOF'
[Groups/0]
Name=Default
Default Layout=us
DefaultIM=pinyin

[Groups/0/Items/0]
Name=keyboard-us
Layout=

[Groups/0/Items/1]
Name=pinyin
Layout=

[GroupOrder]
0=Default
EOF
fcitx5 -d --replace > "$OUT/fcitx5.log" 2>&1
sleep 5
for n in org.fcitx.Fcitx5 org.freedesktop.portal.Fcitx org.fcitx.Fcitx; do
  has_owner $n && note "fcitx5 bus name $n" owned || note "fcitx5 bus name $n" "NOT owned"
done
if start_app e; then
  grepc "$OUT/console-e.log" "Uno picked a Fcitx input method" "(?i)fcitx"
  fcitx5-remote -o 2>/dev/null; fcitx5-remote -s pinyin 2>/dev/null; sleep 1
  note "fcitx5-remote state / im" "$(fcitx5-remote 2>&1) / $(fcitx5-remote -n 2>&1)"
  t "nihao"; sleep 1
  check "fcitx5 pinyin preedit shown" "" marked
  shot e1-preedit
  candidate e1 "fcitx5 candidate window at the caret"
  k space; sleep 1;           check "fcitx5 Space commits" "" cjk
  shot e2-committed
  t "zhongwen"; sleep 1;      check "fcitx5 second composition: preedit in our view" "" marked
  shot e3-second-preedit
  k 1; sleep 1;               check "fcitx5 second composition: no Latin leak, digit picks" "你好中文" contains
  timeouts=$(grep -c "timed out" "$OUT/console-e.log")
  note "Uno D-Bus IME key timeouts (100 ms) during the Fcitx5 phase" "$timeouts"
  stop_app
fi
fcitx5-remote -e 2>/dev/null || pkill fcitx5 2>/dev/null || true

echo "core failures: $CORE_FAIL" | tee "$OUT/core-failures.txt"
[ "$CORE_FAIL" -eq 0 ]
