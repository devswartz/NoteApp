#!/usr/bin/env bash
# Runs the UI tests (UITests/: ScrollTests, TemplateOverlayTests, SwipeDeleteTests, ZoomTests) and the unit tests (UnitTests/) on an iPhone and an iPad simulator; fails if any fails.
# With no device of the named list, the first available one of the same family (iPhone / iPad) is used.
#   bash apps/apple/scripts/scroll-test.sh <derived data dir>   (CI: job checks, commits with [looks], or [uitests] for these tests alone)
# "[only A,B]" in the head commit message runs only those test classes (files in UITests/ or UnitTests/), on the iPhone only,
# with a 28 minute limit instead of 20 (the step itself stops at 35) (the build alone can take 18 minutes on a busy runner).
set -uo pipefail
DD="$1"
cd "$(dirname "$0")/.."
TESTS=(-only-testing:NotiveloUITests -only-testing:NotiveloUnitTests)
LIMIT=1200
ONLY="$(git log -1 --format=%B 2>/dev/null | sed -n 's/.*\[only \([^]]*\)\].*/\1/p' | head -n 1)"
if [ -n "$ONLY" ]; then
  TESTS=()
  for n in $(echo "$ONLY" | tr ',' ' '); do
    if [ -f "UITests/$n.swift" ]; then TESTS+=("-only-testing:NotiveloUITests/$n")
    elif [ -f "UnitTests/$n.swift" ]; then TESTS+=("-only-testing:NotiveloUnitTests/$n")
    else echo "::error::[only]: no test class $n in UITests/ or UnitTests/"; exit 1; fi
  done
  LIMIT=1680
  echo "only: ${TESTS[*]} (iPhone only, limit ${LIMIT}s)"
fi
pick() {
  local json u n rt
  json="$(xcrun simctl list devices available -j)"
  for n in "$@"; do
    u="$(echo "$json" | jq -r --arg n "$n" '[.devices[][] | select(.name == $n)][0].udid // empty')"
    if [ -n "$u" ]; then echo "$u|$n"; return 0; fi
  done
  rt="$(xcrun simctl list runtimes -j | jq -r '[.runtimes[] | select(.platform == "iOS" and .isAvailable)] | last | .identifier')"
  for n in "$@"; do
    if u="$(xcrun simctl create "scroll $n" "$n" "$rt" 2>/dev/null)"; then echo "$u|$n"; return 0; fi
  done
  # None of the named devices exists or can be created: take the first available one of the same family.
  u="$(echo "$json" | jq -r --arg p "$PREFIX" '[.devices | to_entries[] | select(.key | contains("iOS")) | .value[] | select(.isAvailable != false and (.name | startswith($p)))][0].udid // empty')"
  n="$(echo "$json" | jq -r --arg u "$u" '[.devices[][] | select(.udid == $u)][0].name // empty')"
  if [ -n "$u" ]; then echo "$u|$n"; return 0; fi
  # Nothing of the family is installed: make one from the first device type that starts with it.
  n="$(xcrun simctl list devicetypes -j | jq -r --arg p "$PREFIX" '[.devicetypes[] | select(.name | startswith($p))][0].name // empty')"
  if [ -n "$n" ] && u="$(xcrun simctl create "scroll $n" "$n" "$rt" 2>/dev/null)"; then echo "$u|$n"; return 0; fi
  return 1
}
fail=0
run() {
  local label="$1"; shift
  local dev log
  dev="$(pick "$@")" || { echo "::error::no $label simulator"; fail=1; return; }
  local udid="${dev%%|*}"
  log="$DD-scroll-$label.log"
  echo "== $label: ${dev#*|} ($udid)"
  # Stop every other simulator first and wait for Booted with a limit: `simctl bootstatus -b` hung here for 35 minutes.
  xcrun simctl shutdown all || true
  xcrun simctl boot "$udid" 2>&1 || true
  local state="" i
  for i in $(seq 1 60); do
    state="$(xcrun simctl list devices -j | jq -r --arg u "$udid" '[.devices[][] | select(.udid == $u)][0].state')"
    [ "$state" = Booted ] && break
    sleep 3
  done
  echo "boot state of the $label simulator: $state"
  if [ "$state" != Booted ]; then echo "::error::the $label simulator did not boot ($state)"; fail=1; return; fi
  sleep 10
  # A failed test is run once more (-retry-tests-on-failure): the first launch on a freshly booted simulator can hang past XCTest's
  # launch limit ("Failed to launch com.devswartz.notivelo" after ~230 s on the iPad (A16), run 49140586842) while every other
  # test passes. A real failure fails twice and still fails the step.
  # Tests that take screenshots (WelcomeSheetTests) write them to $DD-shots (TEST_RUNNER_ passes SHOT_DIR to the test runner).
  TEST_RUNNER_SHOT_DIR="$DD-shots" xcodebuild test -project Notivelo.xcodeproj -scheme Notivelo -destination "platform=iOS Simulator,id=$udid"       "${TESTS[@]}" -retry-tests-on-failure -test-iterations 2 -derivedDataPath "$DD" CODE_SIGNING_ALLOWED=NO > "$log" 2>&1 &
  local pid=$! waited=0
  # Heartbeat every minute with the last line of the log, so a hang shows which sub-step stuck; give up after LIMIT (20 minutes).
  while kill -0 "$pid" 2>/dev/null; do
    sleep 20; waited=$((waited + 20))
    if [ $((waited % 60)) -eq 0 ]; then echo "[$label ${waited}s] $(tail -n 1 "$log" | cut -c1-160)"; fi
    if [ "$waited" -ge "$LIMIT" ]; then
      echo "::error::xcodebuild test on the $label timed out after $((LIMIT / 60)) minutes"
      kill "$pid" 2>/dev/null; sleep 2; kill -9 "$pid" 2>/dev/null
      break
    fi
  done
  if [ "$waited" -ge "$LIMIT" ]; then
    tail -n 80 "$log"
    fail=1
  elif ! wait "$pid"; then
    echo "::error::a UI test failed on the $label (or the tests could not run)"
    grep -E "error:|XCTAssert|failed|Test Case" "$log" | sort -u | head -n 30
    grep -E "TRACE (middle|first|last)" "$log" | cut -c1-3000 | head -n 20
    tail -n 80 "$log"
    fail=1
  else
    grep -E "Test Case.*(passed|failed)" "$log" | head
    # Traces the tests print (TapLineEndTests: what UIKit asked the text view for a tap, and what it answered).
    grep -E "TRACE (middle|first|last)" "$log" | cut -c1-3000 | head -n 20
    echo "UI tests ok on the $label"
  fi
  xcrun simctl shutdown "$udid" || true
}
PREFIX=iPhone
run iphone "iPhone 16e" "iPhone 14" "iPhone 13" "iPhone 12"
if [ -n "$ONLY" ]; then exit $fail; fi
PREFIX=iPad
run ipad "iPad Air 11-inch (M3)" "iPad Air 11-inch (M2)" "iPad (A16)" "iPad (10th generation)" "iPad Air (5th generation)"
exit $fail
