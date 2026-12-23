#!/usr/bin/env bash
# CI version of apps/apple/scripts/scroll-test.sh for the slow self-hosted Intel Mac (the Mac UI runner): the same tests
# (NotiveloUITests + NotiveloUnitTests, "[only A,B]" in the head commit message as there) on an iPhone and an iPad simulator,
# but WITHOUT compiling. apple-checks.yml builds the app and the test bundles once with `xcodebuild build-for-testing`
# (step "iPad/iPhone simulator build", derived data $RUNNER_TEMP/dd-ios); this runs `xcodebuild test-without-building`
# against the .xctestrun file it wrote, once per simulator.
# Why: run 49632812727 spent the iPhone's whole 20-minute limit compiling the app again in its own derived data
# (** BUILD INTERRUPTED **, no test ran), then the 35-minute step limit cut the iPad off. The local script is unchanged.
#   bash scripts/ci/apple-scroll-test.sh <derived data dir of the build-for-testing> <output prefix> [iphone|ipad]
# Without the third argument both legs run. apple-checks.yml runs them as two steps and uploads the iPhone's logs in between:
# a job whose runner loses contact (run 51181139727) leaves no log, only the step states and the artifacts uploaded before.
# Writes <prefix>-scroll-<iphone|ipad>.log and screenshots to <prefix>-shots (TEST_RUNNER_SHOT_DIR, WelcomeSheetTests).
# Limit per try: NV_SCROLL_LIMIT seconds (default 1800; tests only, the boot and settle wait are counted separately).
# A leg passes only when its tests ran: no passed test case = failed, whatever the reason (scripts/ci/apple-scroll-test-test.sh).
set -uo pipefail
DD="${1:?derived data dir}"
OUTP="${2:?output prefix}"
LEG="${3:-both}"
case "$LEG" in both|iphone|ipad) ;; *) echo "::error::unknown leg: $LEG (iphone, ipad or nothing)"; exit 1 ;; esac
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

# Every simctl call is bounded: on a wedged simulator `simctl terminate` never returned and the step sat for 90 minutes
# until its timeout, with no test run (run 51193272255). macOS has no `timeout`; the command is killed with SIGKILL.
limit() {
  perl -e '$t = shift; $p = fork; die "fork: $!" unless defined $p; if (!$p) { exec @ARGV; exit 127 }
    $SIG{ALRM} = sub { kill 9, $p; waitpid $p, 0; exit 124 }; alarm $t; waitpid $p, 0; exit($? ? (($? >> 8) || 128) : 0)' "$@"
}
simctl() { local s="$1"; shift; limit "$s" xcrun simctl "$@"; }   # simctl <seconds> <arguments...>

PREFIX=iPhone
pick() {
  local json u n rt
  json="$(simctl 120 list devices available -j)"
  for n in "$@"; do
    u="$(echo "$json" | jq -r --arg n "$n" '[.devices[][] | select(.name == $n)][0].udid // empty')"
    if [ -n "$u" ]; then echo "$u|$n"; return 0; fi
  done
  rt="$(simctl 120 list runtimes -j | jq -r '[.runtimes[] | select(.platform == "iOS" and .isAvailable)] | last | .identifier')"
  for n in "$@"; do
    if u="$(simctl 300 create "scroll $n" "$n" "$rt" 2>/dev/null)"; then echo "$u|$n"; return 0; fi
  done
  u="$(echo "$json" | jq -r --arg p "$PREFIX" '[.devices | to_entries[] | select(.key | contains("iOS")) | .value[] | select(.isAvailable != false and (.name | startswith($p)))][0].udid // empty')"
  n="$(echo "$json" | jq -r --arg u "$u" '[.devices[][] | select(.udid == $u)][0].name // empty')"
  if [ -n "$u" ]; then echo "$u|$n"; return 0; fi
  n="$(simctl 120 list devicetypes -j | jq -r --arg p "$PREFIX" '[.devicetypes[] | select(.name | startswith($p))][0].name // empty')"
  if [ -n "$n" ] && u="$(simctl 300 create "scroll $n" "$n" "$rt" 2>/dev/null)"; then echo "$u|$n"; return 0; fi
  return 1
}


# MTLCompilerService crash reports written since the file $1 was touched.
compiler_reports() { find "$HOME/Library/Logs/DiagnosticReports" -name '*MTLCompilerService*.ips' -newer "$1" 2>/dev/null | wc -l | tr -d ' '; }

# Why a start failed, for the log (read-only): booted simulators, test processes, and the lines of the host's and the
# simulator's log that name a known cause. Each cause is matched only in the output of its own log query (never in this file,
# whose headers and `log` command lines contain the search words themselves). Sets CAUSE (empty = none of the known ones).
diagnose() {
  local label="$1" udid="$2" stamp="$3" d="$OUTP-scroll-$1-diagnose.txt" mins host sim n
  mins=$(( (SECONDS - ${4:-0}) / 60 + 2 ))
  local q='(process == "testmanagerd" AND eventMessage CONTAINS[c] "requesting automation mode") OR eventMessage CONTAINS "Compiler encountered" OR eventMessage CONTAINS "XCTRunner Initialization"'
  host="$(limit 180 /usr/bin/log show --last "${mins}m" --style compact --predicate "$q" 2>/dev/null | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2} ' | grep -vE ' log\[[0-9]+' | tail -n 60)"
  sim="$(simctl 180 spawn "$udid" log show --last "${mins}m" --style compact --predicate "$q" 2>/dev/null | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2} ' | grep -vE ' log\[[0-9]+' | tail -n 60)"
  n="$(compiler_reports "$stamp")"
  {
    echo "== booted simulators"; simctl 60 list devices booted 2>&1 | head -n 20
    echo "== load"; sysctl -n vm.loadavg
    echo "== test processes"; ps -axo pid,etime,stat,comm | grep -E "testmanagerd|xcodebuild|XCTRunner|Notivelo|simctl" | grep -v grep
    echo "== new MTLCompilerService crash reports: $n"
    echo "== host log, last $mins minutes"; printf '%s\n' "$host"
    echo "== simulator log, last $mins minutes"; printf '%s\n' "$sim"
  } > "$d" 2>&1
  CAUSE=""
  local all; all="$(printf '%s\n%s\n' "$host" "$sim")"
  if [ "$n" -gt 0 ] || echo "$all" | grep -q "Compiler encountered"; then
    CAUSE=compiler
    echo "::warning::$label: the simulator's shader compiler crashed (MTLCompilerService, \"Compiler encountered an internal error\"; $n new crash reports): the Intel GPU driver cannot compile a system shader, so SpringBoard may never start the app."
    echo "$all" | grep "Compiler encountered" | tail -n 3 | cut -c1-300
  fi
  if echo "$all" | grep -q "XCTRunner Initialization"; then
    CAUSE="${CAUSE:-startup}"
    echo "::warning::$label: the simulator's runningboardd killed the app at startup (\"XCTRunner Initialization\" took too long): a slow, freshly booted simulator."
    echo "$all" | grep "XCTRunner Initialization" | tail -n 3 | cut -c1-300
  fi
  if echo "$all" | grep -E 'testmanagerd(\[|:)' | grep -qi "requesting automation mode"; then
    echo "::warning::$label: testmanagerd logged \"requesting automation mode\". If no other cause is named above, the host's testmanagerd may be stale (Incident 3, docs/ci/private-flip-go-no-go.md): report it, do not work around it."
    echo "$all" | grep -E 'testmanagerd(\[|:)' | grep -i "requesting automation mode" | tail -n 3 | cut -c1-300
    CAUSE="${CAUSE:-automation}"
  fi
  [ -n "$CAUSE" ] || echo "$label: none of the known causes in the logs (full file $(basename "$d") in the ui-test-logs artifact)."
}

# Boot and wait until the simulator is usable, all bounded. `simctl bootstatus -b` has hung for 35 minutes here, so: boot,
# poll for Booted (up to 15 min: a cold boot on the Intel Mac takes many minutes), then `bootstatus` (waits for the data
# migration and the system app; up to 10 min), then until the host has settled (1-minute load under NV_SETTLE_LOAD; up to
# 8 min, continues anyway) and a system app launches. The app killed at startup on a fresh simulator was run 51138909639.
boot_ready() {
  local label="$1" udid="$2" state="" i s=$SECONDS load max
  simctl 180 shutdown all || true
  simctl 600 boot "$udid" 2>&1 || true
  while [ $((SECONDS - s)) -lt 900 ]; do
    state="$(simctl 60 list devices -j | jq -r --arg u "$udid" '[.devices[][] | select(.udid == $u)][0].state')"
    [ "$state" = Booted ] && break
    sleep 3
  done
  echo "boot state of the $label simulator: $state (after about $((SECONDS - s)) s)"
  [ "$state" = Booted ] || return 1
  simctl 600 bootstatus "$udid" > /dev/null 2>&1 || echo "::warning::$label: bootstatus did not finish within 10 minutes; continuing"
  echo "$label: waiting for the host to settle (after $((SECONDS - s)) s)"
  max="${NV_SETTLE_LOAD:-$(( $(sysctl -n hw.ncpu) * 2 ))}"
  for i in $(seq 1 48); do
    load="$(sysctl -n vm.loadavg | awk '{print int($2)}')"
    [ "$i" -ge 3 ] && [ "$load" -lt "$max" ] && break
    sleep 10
  done
  # Warm up: a launched system app means the launch services are up.
  echo "$label: warm-up launch of Settings (after $((SECONDS - s)) s, load $load)"
  simctl 120 launch "$udid" com.apple.Preferences > /dev/null 2>&1 || echo "::warning::$label: Settings did not launch in the warm-up"
  sleep 10
  simctl 60 terminate "$udid" com.apple.Preferences > /dev/null 2>&1 || true
  echo "$label simulator ready after $((SECONDS - s)) s (load $load, settle limit $max)"
}

summary() { [ -n "${GITHUB_STEP_SUMMARY:-}" ] && echo "$1" >> "$GITHUB_STEP_SUMMARY"; echo "$1"; }

# One line about the Mac itself, before each leg: a later boot time or a new panic report shows that it restarted.
host_state() {
  echo "host: $(date -u '+%H:%M:%SZ'), booted $(sysctl -n kern.boottime | sed 's/.*} //'), load $(sysctl -n vm.loadavg), kernel panic reports of the last day: $(find /Library/Logs/DiagnosticReports -name '*.panic' -mtime -1 2>/dev/null | wc -l | tr -d ' ')"
}

fail=0
run() {
  local label="$1"; shift
  local dev log udid state i
  dev="$(pick "$@")" || { echo "::error::no $label simulator"; fail=1; return; }
  udid="${dev%%|*}"
  log="$OUTP-scroll-$label.log"
  echo "== $label: ${dev#*|} ($udid)"
  host_state
  # Start watchdog: in run 49685748210 the iPad's xcodebuild printed nothing after the destination check for 30 minutes
  # ("Testing started" never came). If no test has started within START_LIMIT, stop it, reboot the simulator and try once
  # more, with the same limit. One retry too when the test runner is killed while it starts (a slow, fresh simulator).
  # -retry-tests-on-failure: the first launch on a freshly booted simulator can hang past XCTest's launch limit (run 49140586842);
  # a real failure fails twice and still fails the step.
  local pid waited attempt started rc stamp="$OUTP-scroll-$label.stamp" t0=$SECONDS
  touch "$stamp"
  for attempt in 1 2; do
    if ! boot_ready "$label" "$udid"; then echo "::error::the $label simulator did not boot"; fail=1; return; fi
    TEST_RUNNER_SHOT_DIR="$OUTP-shots" xcodebuild test-without-building -xctestrun "$XCTESTRUN" \
      -destination "platform=iOS Simulator,id=$udid" "${TESTS[@]}" -retry-tests-on-failure -test-iterations 2 > "$log" 2>&1 &
    pid=$! waited=0 started=0 rc=""
    while kill -0 "$pid" 2>/dev/null; do
      sleep 20; waited=$((waited + 20))
      if [ "$waited" -eq 20 ] || [ $((waited % 60)) -eq 0 ]; then echo "[$label ${waited}s] $(tail -n 1 "$log" | cut -c1-160)"; fi
      # Only real test output counts: xcodebuild prints "Retrying tests on failure. Running tests repeatedly up to 2 times." at
      # once, so the old "Running tests" pattern matched before any test ran and the watchdog never fired (run 49712628228:
      # iPhone and iPad each hung the full 30 minutes).
      if [ "$started" = 0 ] && grep -qiE "^Testing started|Test Suite '[^']+' started|Test Case '[^']+' started" "$log"; then started=1; fi   # -i: Xcode 15+ prints "Test case"
      if [ "$started" = 0 ] && [ "$waited" -ge "$START_LIMIT" ]; then rc=nostart; break; fi
      if [ "$waited" -ge "$LIMIT" ]; then rc=timeout; break; fi
    done
    if [ -n "$rc" ]; then
      diagnose "$label" "$udid" "$stamp" "$t0"
      kill "$pid" 2>/dev/null; sleep 2; kill -9 "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null
    elif wait "$pid"; then
      rc=ok
    else
      rc=failed
      # "Early unexpected exit ... before establishing connection": the runner was killed while starting, no test of it ran.
      if grep -qE "before establishing connection|XCTRunner Initialization" "$log"; then
        rc=killed
        diagnose "$label" "$udid" "$stamp" "$t0"
      fi
    fi
    case "$rc" in
      nostart) echo "::warning::$label: no test started after $((START_LIMIT / 60)) minutes (try $attempt of 2)" ;;
      killed) echo "::warning::$label: the test runner was killed at startup (try $attempt of 2)" ;;
      *) break ;;
    esac
    [ "$attempt" = 1 ] || break
    cp "$log" "$OUTP-scroll-$label-attempt1.log" 2>/dev/null || true
  done
  # iPad on the Intel Mac: the Intel Iris driver crashes compiling the iOS 26.3 system shaders, so SpringBoard cannot launch
  # apps (probe of 2026-12-22: iPad A16, iPad mini A17 Pro and iPad Air 11-inch M4, first boot, warm boot and with Reduce
  # Transparency/Motion all the same; 26.3 is the only runtime). That is named as such, and it still fails: no iPad test ran,
  # so the leg has not passed. Only with: x86_64, new shader compiler crash reports during this leg, not one UI test case
  # passed, and no unit test failed.
  if [ "$rc" != ok ] && [ "$label" = ipad ] && [ "$(uname -m)" = x86_64 ] && [ "$(compiler_reports "$stamp")" -gt 0 ] \
     && ! grep -qsE "Test [Cc]ase '.*NotiveloUITests.*' passed|Test [Cc]ase '.*NotiveloUnitTests.*' failed" "$log" "$OUTP-scroll-$label-attempt1.log"; then
    tail -n 40 "$log"
    echo "::error title=iPad UI tests did NOT run (known infrastructure fault)::On this Intel Mac the GPU driver crashes compiling the iPad simulator's system shaders (MTLCompilerService), so no iPad UI test passed or failed. This is not a pass."
    summary "- **$label (${dev#*|}): NOT PASSED - UI tests did NOT run** - known infrastructure fault of this Intel Mac (MTLCompilerService crashes compiling system shaders, $(compiler_reports "$stamp") crash reports; no UI test case passed)."
    simctl 180 shutdown "$udid" || true
    fail=1
    return
  fi
  # xcodebuild can exit 0 with nothing run (no test matched, all skipped): that is not a pass either.
  if [ "$rc" = ok ] && ! grep -qE "Test [Cc]ase '.*' passed" "$log"; then rc=empty; fi
  case "$rc" in
    ok)
      grep -E "Test [Cc]ase.*(passed|failed)" "$log" | head
      grep -cE "Test [Cc]ase.*passed" "$log" | sed "s/^/$label: test cases passed: /"
      grep -E "TRACE (middle|first|last)" "$log" | cut -c1-3000 | head -n 20
      echo "UI tests ok on the $label (${waited}s)"
      summary "- $label (${dev#*|}): UI and unit tests passed, $(grep -E "Test [Cc]ase.*passed" "$log" | grep -c NotiveloUITests) UI test case passes"
      ;;
    empty)
      tail -n 40 "$log"
      echo "::error::no test ran on the $label: xcodebuild succeeded without one passed test case"
      summary "- **$label (${dev#*|}): NOT PASSED - no test ran**"
      fail=1
      ;;
    nostart)
      tail -n 40 "$log"
      echo "::error::$label: no test started in two tries"
      summary "- **$label (${dev#*|}): no test started**"
      fail=1
      ;;
    *)
      if [ "$rc" = timeout ]; then echo "::error::xcodebuild test-without-building on the $label timed out after $((LIMIT / 60)) minutes"
      else echo "::error::a UI test failed on the $label (or the tests could not run)"; fi
      grep -E "error:|XCTAssert|failed|Test Case" "$log" | sort -u | head -n 30
      grep -E "TRACE (middle|first|last)" "$log" | cut -c1-3000 | head -n 20
      tail -n 80 "$log"
      summary "- **$label (${dev#*|}): UI or unit tests FAILED** ($rc)"
      fail=1
      ;;
  esac
  simctl 180 shutdown "$udid" || true
}

if [ "$LEG" != ipad ]; then
  PREFIX=iPhone
  run iphone "iPhone 16e" "iPhone 14" "iPhone 13" "iPhone 12"
fi
if [ -n "$ONLY" ] && [ "$LEG" != iphone ]; then
  echo "::warning title=iPad leg skipped::[only ...] in the commit message runs the iPhone only; no iPad test ran."
  summary "- **iPad: SKIPPED (not passed)** - [only ...] runs the iPhone only; no iPad test ran."
fi
if [ -n "$ONLY" ] || [ "$LEG" = iphone ]; then exit $fail; fi
PREFIX=iPad
run ipad "iPad Air 11-inch (M3)" "iPad Air 11-inch (M2)" "iPad (A16)" "iPad (10th generation)" "iPad Air (5th generation)"
exit $fail
