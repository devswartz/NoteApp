#!/usr/bin/env bash
# App Store screenshots of the native app (Debug build, store hooks in apps/apple/Sources/Shared/ShotArgs.swift), signed in to
# the local demo server that serve-demo.sh started. Light theme, clean status bar, the exact store pixel sizes:
#   iPhone 6.9" 1320x2868, iPhone 6.3" 1206x2622, iPad 13" 2752x2064 landscape (simulator screenshots), Mac 2880x1800 (the app draws
#   its 1440x900 window at 2x, -NVSnapshot, since the CI screen is 1024x768 at 1x).
#   bash scripts/store-assets/native/apple-shots.sh <Notivelo.app (iphonesimulator)> <Notivelo.app (macOS)> <ids.env> <out dir>
# Writes <out>/<device>/<name>.png (every candidate) and <out>/sizes.txt. Never fails on a single shot (warns instead).
set -uo pipefail
IOS_APP="$1"; MAC_APP="$2"; IDS="$3"; OUT="$4"
BUNDLE=com.devswartz.notivelo
SERVER="http://127.0.0.1:${PORT:-4417}"
# shellcheck disable=SC1090
source "$IDS"
mkdir -p "$OUT"
COMMON=(-NVServer "$SERVER" -NVEmail demo@example.com -NVPassword "$DEMO_PASSWORD" -theme light -welcome.v2.dismissed YES)

# name|link|show (show: '' or share / drawer / calendar). "_first" is thrown away: the first launch after install opened the
# Notes home instead of its link (and on the Mac the next launch did the same when it opened the same page).
SHOTS=(
  "_first|notivelo://w/$WS/p/$P_BRIEF|"
  "page-kickoff|notivelo://w/$WS/p/$P_KICKOFF|"
  "page-brief|notivelo://w/$WS/p/$P_BRIEF|"
  "page-structure|notivelo://w/$WS/p/$P_STRUCTURE|"
  "page-checklist|notivelo://w/$WS/p/$P_CHECKLIST|"
  "tasks-today|notivelo://w/$WS/tasks/today|"
  "tasks-upcoming|notivelo://w/$WS/tasks/upcoming|"
  "tasks-my|notivelo://w/$WS/tasks/my|"
  "calendar|notivelo://w/$WS/tasks/my|calendar"
  "notes|notivelo://w/$WS|"
  "drawer|notivelo://w/$WS/p/$P_KICKOFF|drawer"
  "share|notivelo://w/$WS/p/$P_BRIEF|share"
)

size() { sips -g pixelWidth -g pixelHeight "$1" 2>/dev/null | awk '/pixelWidth/{w=$2}/pixelHeight/{h=$2}END{print w "x" h}'; }

# A simulator by the first name available (created from the device type if needed): prints "udid|name".
pick() {
  local json u n rt
  json="$(xcrun simctl list devices available -j)"
  for n in "$@"; do
    u="$(echo "$json" | jq -r --arg n "$n" '[.devices[][] | select(.name == $n)][0].udid // empty')"
    if [ -n "$u" ]; then echo "$u|$n"; return 0; fi
  done
  rt="$(xcrun simctl list runtimes -j | jq -r '[.runtimes[] | select(.platform == "iOS" and .isAvailable)] | last | .identifier')"
  for n in "$@"; do
    if u="$(xcrun simctl create "store $n" "$n" "$rt" 2>/dev/null)"; then echo "$u|$n"; return 0; fi
  done
  return 1
}

# A device type to create when none of the named simulators exists (the 6.9" phones are the Pro Max ones). macOS bash 3.2: no maps.
type_re() {
  case "$1" in
    iphone-6.9) echo '^iPhone [0-9]+ Pro Max$' ;;
    iphone-6.3) echo '^iPhone [0-9]+ Pro$' ;;
    ipad-13) echo '^iPad Pro 13-inch' ;;
    *) echo '^$' ;;
  esac
}

# by_type <regex>: an iPhone/iPad device type whose name matches (the newest listed), created on the newest runtime: "udid|name".
by_type() {
  local t rt u
  t="$(xcrun simctl list devicetypes -j | jq -r --arg r "$1" '[.devicetypes[] | select(.name | test($r))] | last | .name // empty')"
  [ -n "$t" ] || return 1
  rt="$(xcrun simctl list runtimes -j | jq -r '[.runtimes[] | select(.platform == "iOS" and .isAvailable)] | last | .identifier')"
  u="$(xcrun simctl create "store $t" "$t" "$rt" 2>/dev/null)" || return 1
  echo "$u|$t"
}

# ios <folder> <expected WxH> <device names...>
ios() {
  local dir="$1" want="$2"; shift 2
  local dev udid name
  if ! dev="$(pick "$@")" && ! dev="$(by_type "$(type_re "$dir")")"; then
    echo "::warning::$dir: none of these simulators: $*"; xcrun simctl list devicetypes | grep -E "iPhone|iPad" | tail -n 30; return 0
  fi
  udid="${dev%%|*}"; name="${dev#*|}"
  echo "== $dir: $name ($udid)"
  xcrun simctl shutdown all > /dev/null 2>&1 || true
  xcrun simctl boot "$udid" 2>/dev/null || true
  local state=""
  for _ in $(seq 1 80); do
    state="$(xcrun simctl list devices -j | jq -r --arg u "$udid" '[.devices[][] | select(.udid == $u)][0].state')"
    [ "$state" = Booted ] && break
    sleep 3
  done
  [ "$state" = Booted ] || { echo "::warning::$dir: the simulator did not boot ($state)"; return 0; }
  sleep 15
  xcrun simctl ui "$udid" appearance light
  xcrun simctl status_bar "$udid" override --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 \
    --cellularMode active --cellularBars 4 --operatorName "" --batteryState charged --batteryLevel 100 || true
  local app="$IOS_APP" land=0
  if [ "$dir" = ipad-13 ]; then
    # iPad: landscape (the app draws itself turned a quarter, -lookLandscape, status bar hidden; the shot is turned back), and
    # full screen, not a resizable window (no resize grip in the corner, no app name in the status bar): a copy of the
    # unsigned simulator build with UIRequiresFullScreen.
    land=1
    app="$RUNNER_TEMP/ipad-shot/Notivelo.app"
    rm -rf "$RUNNER_TEMP/ipad-shot"; mkdir -p "$RUNNER_TEMP/ipad-shot"; cp -R "$IOS_APP" "$app"
    /usr/libexec/PlistBuddy -c 'Add :UIRequiresFullScreen bool true' "$app/Info.plist" 2>/dev/null       || /usr/libexec/PlistBuddy -c 'Set :UIRequiresFullScreen true' "$app/Info.plist"
    xcrun simctl spawn "$udid" defaults write com.apple.springboard SBChamoisWindowingEnabled -bool false 2>/dev/null || true
  fi
  xcrun simctl install "$udid" "$app"
  # Warm-up (the first launch after install is slow).
  xcrun simctl launch "$udid" "$BUNDLE" "${COMMON[@]}" > /dev/null 2>&1; sleep 20
  xcrun simctl terminate "$udid" "$BUNDLE" > /dev/null 2>&1 || true
  mkdir -p "$OUT/$dir"
  local s n link show args
  for s in "${SHOTS[@]}"; do
    IFS='|' read -r n link show <<< "$s"
    args=("${COMMON[@]}" -NVOpenURL "$link")
    [ -n "$show" ] && args+=(-NVShow "$show")
    [ "$land" = 1 ] && args+=(-lookLandscape YES)
    xcrun simctl terminate "$udid" "$BUNDLE" > /dev/null 2>&1 || true
    if ! xcrun simctl launch "$udid" "$BUNDLE" "${args[@]}" > /dev/null; then echo "::warning::$dir/$n: launch failed"; continue; fi
    sleep 14
    xcrun simctl io "$udid" screenshot "$OUT/$dir/$n.png" > /dev/null 2>&1 || { echo "::warning::$dir/$n: screenshot failed"; continue; }
    if [ "$n" = _first ]; then rm -f "$OUT/$dir/$n.png"; continue; fi
    [ "$land" = 1 ] && sips -r 270 "$OUT/$dir/$n.png" > /dev/null
    local got; got="$(size "$OUT/$dir/$n.png")"
    echo "$dir/$n.png $got" | tee -a "$OUT/sizes.txt"
    [ "$got" = "$want" ] || echo "::warning::$dir/$n.png is $got, the store wants $want"
  done
  xcrun simctl terminate "$udid" "$BUNDLE" > /dev/null 2>&1 || true
  xcrun simctl shutdown "$udid" > /dev/null 2>&1 || true
}

mac() {
  [ -d "$MAC_APP" ] || { echo "::warning::no Mac app"; return 0; }
  local bin s n link show args pid
  bin="$MAC_APP/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$MAC_APP/Contents/Info.plist")"
  mkdir -p "$OUT/mac"
  echo "== mac"
  for s in "${SHOTS[@]}"; do
    IFS='|' read -r n link show <<< "$s"
    case "$n" in notes|drawer) continue ;; esac
    args=("${COMMON[@]}" -NVOpenURL "$link" -NVWindowSize 1440x900 -NVSnapshot "$OUT/mac/$n.png" -NVSnapshotDelay 16)
    [ -n "$show" ] && args+=(-NVShow "$show")
    "$bin" "${args[@]}" > "$OUT/mac/$n.log" 2>&1 &
    pid=$!
    for _ in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    kill "$pid" 2>/dev/null || true
    if [ "$n" = _first ]; then rm -f "$OUT/mac/$n.png"; continue; fi
    # Also the screen as it is (1x, for comparison only: not a store size).
    if [ -f "$OUT/mac/$n.png" ]; then
      echo "mac/$n.png $(size "$OUT/mac/$n.png")" | tee -a "$OUT/sizes.txt"
    else
      echo "::warning::mac/$n: no snapshot"; tail -n 20 "$OUT/mac/$n.log"
    fi
  done
}

# No software keyboard over the shots (the Share sheet focuses its field).
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool true || true
# ONLY=<folder,...> (e.g. ONLY=mac): just those devices.
want() { [ -z "${ONLY:-}" ] || [[ ",$ONLY," == *",$1,"* ]]; }
want iphone-6.9 && ios iphone-6.9 1320x2868 "iPhone 18 Pro Max" "iPhone 17 Pro Max" "iPhone 16 Pro Max"
want iphone-6.3 && ios iphone-6.3 1206x2622 "iPhone 18 Pro" "iPhone 17 Pro" "iPhone 16 Pro" "iPhone 17"
want ipad-13 && ios ipad-13 2752x2064 "iPad Pro 13-inch (M5)" "iPad Pro 13-inch (M4)"
want mac && mac
ls -R "$OUT" | head -n 100
