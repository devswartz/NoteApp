#!/usr/bin/env bash
# CI version of apps/apple/scripts/scroll-test.sh for the slow self-hosted Intel Mac (buildmac2014-ui): the same tests
# (NotiveloUITests + NotiveloUnitTests, "[only A,B]" in the head commit message as there) on an iPhone and an iPad simulator,
# but WITHOUT compiling. apple-checks.yml builds the app and the test bundles once with `xcodebuild build-for-testing`
# (step "iPad/iPhone simulator build", derived data $RUNNER_TEMP/dd-ios); this runs `xcodebuild test-without-building`
# against the .xctestrun file it wrote, once per simulator.
# Why: run 49632812727 spent the iPhone's whole 20-minute limit compiling the app again in its own derived data
# (** BUILD INTERRUPTED **, no test ran), then the 35-minute step limit cut the iPad off. The local script is unchanged.
#   bash scripts/ci/apple-scroll-test.sh <derived data dir of the build-for-testing> <output prefix>
# Writes <prefix>-scroll-<iphone|ipad>.log and screenshots to <prefix>-shots (TEST_RUNNER_SHOT_DIR, WelcomeSheetTests).
# Limit per simulator: NV_SCROLL_LIMIT seconds (default 1800; tests only, the boot is counted separately).
set -uo pipefail
DD="${1:?derived data dir}"
OUTP="${2:?output prefix}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
LIMIT="${NV_SCROLL_LIMIT:-1800}"
START_LIMIT="${NV_SCROLL_START_LIMIT:-480}"   # seconds until the first test must have started (else one retry)

XCTESTRUN="$(ls -t "$DD"/Build/Products/*iphonesimulator*.xctestrun 2>/dev/null | head -n 1)"
if [ -z "$XCTESTRUN" ]; then
  echo "::error::no .xctestrun under $DD/Build/Products (did the build-for-testing step run?)"
  ls -l "$DD/Build/Products" 2>/dev/null || true
  exit 1
fi
echo "xctestrun: $XCTESTRUN"

TESTS=(-only-testing:NotiveloUITests -only-testing:NotiveloUnitTests)
ONLY="$(git -C "$REPO" log -1 --format=%B 2>/dev/null | sed -n 's/.*\[only \([^]]*\)\].*/\1/p' | head -n 1)"
if [ -n "$ONLY" ]; then
  TESTS=()
  for n in $(echo "$ONLY" | tr ',' ' '); do
    if [ -f "$REPO/apps/apple/UITests/$n.swift" ]; then TESTS+=("-only-testing:NotiveloUITests/$n")
    elif [ -f "$REPO/apps/apple/UnitTests/$n.swift" ]; then TESTS+=("-only-testing:NotiveloUnitTests/$n")
    else echo "::error::[only]: no test class $n in UITests/ or UnitTests/"; exit 1; fi
  done
  echo "only: ${TESTS[*]} (iPhone only)"
fi

PREFIX=iPhone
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
  u="$(echo "$json" | jq -r --arg p "$PREFIX" '[.devices | to_entries[] | select(.key | contains("iOS")) | .value[] | select(.isAvailable != false and (.name | startswith($p)))][0].udid // empty')"
  n="$(echo "$json" | jq -r --arg u "$u" '[.devices[][] | select(.udid == $u)][0].name // empty')"
  if [ -n "$u" ]; then echo "$u|$n"; return 0; fi
  n="$(xcrun simctl list devicetypes -j | jq -r --arg p "$PREFIX" '[.devicetypes[] | select(.name | startswith($p))][0].name // empty')"
  if [ -n "$n" ] && u="$(xcrun simctl create "scroll $n" "$n" "$rt" 2>/dev/null)"; then echo "$u|$n"; return 0; fi
  return 1
}

# Why a start hung, for the log (read-only): booted simulators, the test daemons, and the last minutes of testmanagerd /
# XCTest messages on the host. "Timed out while enabling automation mode" there means the host's testmanagerd is stale or was
# killed while the Mac sat idle (Incident 3 in docs/ci/private-flip-go-no-go.md): a homelab fix (kill gui/<uid>/com.apple.testmanagerd
# while the Mac is idle), never worked around here.
diagnose() {
  local label="$1" udid="$2" d="$OUTP-scroll-$1-diagnose.txt"
  {
    echo "== booted simulators"; xcrun simctl list devices booted 2>&1 | head -n 20
    echo "== test processes"; ps -axo pid,etime,stat,comm | grep -E "testmanagerd|xcodebuild|XCTRunner|Notivelo|simctl" | grep -v grep
    echo "== host log, last 12 minutes (testmanagerd, XCTest, automation mode)"
    /usr/bin/log show --last 12m --style compact --predicate 'process == "testmanagerd" OR process == "xcodebuild" OR eventMessage CONTAINS[c] "automation mode"' 2>/dev/null | tail -n 150
    echo "== in the simulator, last 12 minutes (testmanagerd)"
    xcrun simctl spawn "$udid" log show --last 12m --style compact --predicate 'process == "testmanagerd"' 2>/dev/null | tail -n 60
  } > "$d" 2>&1
  if grep -qi "automation mode" "$d"; then
    echo "::error::$label: \"automation mode\" messages from testmanagerd while no test started; this is the homelab testmanagerd issue (stale or killed while the Mac was idle), report it, do not work around it. Details: $(basename "$d")"
    grep -i "automation mode" "$d" | tail -n 5
  fi
  echo "-- $label start diagnosis (tail; full file $(basename "$d") in the ui-test-logs artifact):"
  grep -vE "^\s*$" "$d" | tail -n 25
}

fail=0
run() {
  local label="$1"; shift
  local dev log udid state i
  dev="$(pick "$@")" || { echo "::error::no $label simulator"; fail=1; return; }
  udid="${dev%%|*}"
  log="$OUTP-scroll-$label.log"
  echo "== $label: ${dev#*|} ($udid)"
  # Every other simulator off first; wait for Booted with a limit (`simctl bootstatus -b` has hung for 35 minutes here).
  # A cold boot on the Intel Mac can take many minutes, so up to 15 minutes, outside the test limit.
  xcrun simctl shutdown all || true
  xcrun simctl boot "$udid" 2>&1 || true
  state=""
  for i in $(seq 1 300); do
    state="$(xcrun simctl list devices -j | jq -r --arg u "$udid" '[.devices[][] | select(.udid == $u)][0].state')"
    [ "$state" = Booted ] && break
    sleep 3
  done
  echo "boot state of the $label simulator: $state (after about $((i * 3)) s)"
  if [ "$state" != Booted ]; then echo "::error::the $label simulator did not boot ($state)"; fail=1; return; fi
  sleep 10
  # -retry-tests-on-failure: the first launch on a freshly booted simulator can hang past XCTest's launch limit (run 49140586842);
  # a real failure fails twice and still fails the step.
  # Start watchdog: in run 49685748210 the iPad's xcodebuild printed nothing after the destination check for 30 minutes
  # ("Testing started" never came). If no test has started within START_LIMIT, stop it, reboot the simulator and try once more.
  local pid waited attempt started
  for attempt in 1 2; do
    TEST_RUNNER_SHOT_DIR="$OUTP-shots" xcodebuild test-without-building -xctestrun "$XCTESTRUN"       -destination "platform=iOS Simulator,id=$udid" "${TESTS[@]}" -retry-tests-on-failure -test-iterations 2 > "$log" 2>&1 &
    pid=$! waited=0 started=0
    while kill -0 "$pid" 2>/dev/null; do
      sleep 20; waited=$((waited + 20))
      if [ "$waited" -eq 20 ] || [ $((waited % 60)) -eq 0 ]; then echo "[$label ${waited}s] $(tail -n 1 "$log" | cut -c1-160)"; fi
      # Only real test output counts: xcodebuild prints "Retrying tests on failure. Running tests repeatedly up to 2 times." at
      # once, so the old "Running tests" pattern matched before any test ran and the watchdog never fired (run 49712628228:
      # iPhone and iPad each hung the full 30 minutes).
      if [ "$started" = 0 ] && grep -qiE "^Testing started|Test Suite '[^']+' started|Test Case '[^']+' started" "$log"; then started=1; fi   # -i: Xcode 15+ prints "Test case"
      if [ "$started" = 0 ] && [ "$waited" -ge "$START_LIMIT" ] && [ "$attempt" = 1 ]; then
        echo "::warning::no test started on the $label after $((START_LIMIT / 60)) minutes; stopping xcodebuild, rebooting the simulator, one more try"
        diagnose "$label" "$udid"
        kill "$pid" 2>/dev/null; sleep 2; kill -9 "$pid" 2>/dev/null
        cp "$log" "$OUTP-scroll-$label-attempt1.log" 2>/dev/null || true
        waited=-1
        break
      fi
      if [ "$waited" -ge "$LIMIT" ]; then
        echo "::error::xcodebuild test-without-building on the $label timed out after $((LIMIT / 60)) minutes"
        [ "$started" = 0 ] && diagnose "$label" "$udid"
        kill "$pid" 2>/dev/null; sleep 2; kill -9 "$pid" 2>/dev/null
        break
      fi
    done
    [ "$waited" != -1 ] && break
    wait "$pid" 2>/dev/null || true
    xcrun simctl shutdown "$udid" || true
    xcrun simctl boot "$udid" 2>&1 || true
    for i in $(seq 1 300); do
      state="$(xcrun simctl list devices -j | jq -r --arg u "$udid" '[.devices[][] | select(.udid == $u)][0].state')"
      [ "$state" = Booted ] && break
      sleep 3
    done
    echo "boot state of the $label simulator (second try): $state"
    sleep 10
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
    grep -cE "Test Case.*passed" "$log" | sed "s/^/$label: test cases passed: /"
    grep -E "TRACE (middle|first|last)" "$log" | cut -c1-3000 | head -n 20
    echo "UI tests ok on the $label (${waited}s)"
  fi
  xcrun simctl shutdown "$udid" || true
}

PREFIX=iPhone
run iphone "iPhone 16e" "iPhone 14" "iPhone 13" "iPhone 12"
if [ -n "$ONLY" ]; then exit $fail; fi
PREFIX=iPad
run ipad "iPad Air 11-inch (M3)" "iPad Air 11-inch (M2)" "iPad (A16)" "iPad (10th generation)" "iPad Air (5th generation)"
exit $fail
