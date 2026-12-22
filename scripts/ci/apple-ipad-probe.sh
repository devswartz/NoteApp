#!/bin/bash
# TEMPORARY probe (removed before merge): which iPad simulator / setting survives boot on the Intel Mac.

set -uo pipefail
REPORTS="$HOME/Library/Logs/DiagnosticReports"
STAMP="${RUNNER_TEMP:-/tmp}/probe.stamp"
limit() { local s="$1"; shift; perl -e 'alarm shift; exec @ARGV' "$s" "$@"; }
udid_of() { xcrun simctl list devices available -j | jq -r --arg n "$1" '[.devices[][] | select(.name == $n)][0].udid // empty'; }
crashes() { find "$REPORTS" -name '*.ips' -newer "$STAMP" 2>/dev/null | sed 's|.*/||; s/-[0-9].*//' | sort | uniq -c | tr '\n' ' '; }
observe() { # observe <udid> <label>
  local u="$1" l="$2"
  for t in 60 150 240; do
    sleep $((t - ${prev:-0})); prev=$t
    echo "[$l +${t}s] crash reports: $(crashes) | load $(sysctl -n vm.loadavg) | SpringBoard: $(limit 60 xcrun simctl spawn "$u" launchctl list 2>/dev/null | grep -E 'com.apple.SpringBoard$' | tr '\t' ' ')"
  done
  unset prev
  echo "[$l] launch Settings: $(limit 90 xcrun simctl launch "$u" com.apple.Preferences 2>&1 | tail -n 2 | tr '\n' ' ') (exit $?)"
  sleep 20
  echo "[$l] after launch: $(crashes) | Preferences alive: $(limit 60 xcrun simctl spawn "$u" launchctl list 2>/dev/null | grep -c Preferences)"
  limit 60 xcrun simctl io "$u" screenshot "$RUNNER_TEMP/probe/$l.png" 2>&1 | tail -n 1
  echo "[$l] simulator log:"
  limit 120 xcrun simctl spawn "$u" log show --last 6m --style compact --predicate 'eventMessage CONTAINS "Compiler encountered" OR eventMessage CONTAINS "XCTRunner Initialization" OR eventMessage CONTAINS[c] "automation mode"' 2>/dev/null | cut -c1-400 | sort -u -k3 | head -n 12
}
boot() { # boot <udid> <label>
  xcrun simctl shutdown all >/dev/null 2>&1; sleep 5; touch "$STAMP"
  local s=$SECONDS
  xcrun simctl boot "$1" || true
  limit 900 xcrun simctl bootstatus "$1" > "$RUNNER_TEMP/probe/$2-bootstatus.log" 2>&1
  echo "[$2] bootstatus exit $? after $((SECONDS - s)) s; $(grep -E 'Waiting|Finished|Status' "$RUNNER_TEMP/probe/$2-bootstatus.log" | sort -u | tail -n 4 | tr '\n' ' ')"
}
mkdir -p "$RUNNER_TEMP/probe"
echo "macOS $(sw_vers -productVersion); uptime $(uptime)"
system_profiler SPDisplaysDataType 2>/dev/null | grep -E "Chipset|Metal" 
echo "old crash reports (MTLCompilerService), per day:"; ls "$REPORTS" "$REPORTS/Retired" 2>/dev/null | grep -i MTLCompiler | sed 's/.*-\([0-9]\{4\}-[0-9]*-[0-9]*\)-.*/\1/' | sort | uniq -c | tail -n 15
f="$(ls -t "$REPORTS"/MTLCompilerService*.ips "$REPORTS"/Retired/MTLCompilerService*.ips 2>/dev/null | head -n 1)"
[ -n "$f" ] && { echo "== newest MTLCompilerService report"; grep -E '"(procName|parentProc|responsibleProc|coalitionName)"|Compiler|"signal"|"type"' "$f" | head -n 20 | cut -c1-300; }
for d in "iPad (A16)" "iPad mini (A17 Pro)" "iPad Air 11-inch (M4)" "iPad Pro 11-inch (M5)"; do
  u="$(udid_of "$d")"; [ -n "$u" ] || { echo "no $d"; continue; }
  k="$(echo "$d" | tr -c 'A-Za-z0-9' '-')"
  echo "::group::$d"
  boot "$u" "$k-plain"; observe "$u" "$k-plain"
  echo "-- second boot (warm)"
  boot "$u" "$k-warm"; observe "$u" "$k-warm"
  echo "-- Reduce Transparency + Reduce Motion"
  for kv in EnhancedBackgroundContrastEnabled ReduceMotionEnabled; do
    xcrun simctl spawn "$u" defaults write com.apple.Accessibility "$kv" -bool true
  done
  boot "$u" "$k-reduced"; observe "$u" "$k-reduced"
  for kv in EnhancedBackgroundContrastEnabled ReduceMotionEnabled; do
    xcrun simctl spawn "$u" defaults delete com.apple.Accessibility "$kv" || true
  done
  echo "::endgroup::"
done
xcrun simctl shutdown all || true
