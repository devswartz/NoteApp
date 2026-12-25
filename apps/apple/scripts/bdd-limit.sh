#!/usr/bin/env bash
# Waits for a running `xcodebuild test-without-building` (bdd.yml, jobs apple-mac and apple-ipad) and stops it after a time
# limit, so the scenarios that ran still reach the result bundle and the summary (the step's own timeout would lose them all).
# A heartbeat every minute shows the last line of the log.
#   bash apps/apple/scripts/bdd-limit.sh <pid> <seconds> <log> <label> [start seconds]
# With [start seconds]: when no test has started by then, the run is stopped at once and this exits 3 ("no test started").
# The iPad's test runner never started on the Intel Mac and sat there for the whole limit, 85 minutes per run, with nothing
# to report (runs 51666927138, 51633735975, 51428106651). Any other end exits 0: the caller reads the result bundle.
pid="$1"; limit="$2"; log="$3"; label="$4"; start="${5:-0}"
waited=0; started=0; rc=0
[ "$start" -gt 0 ] || started=1
stop() {
  kill -INT "$pid" 2>/dev/null
  for _ in $(seq 1 12); do kill -0 "$pid" 2>/dev/null || break; sleep 5; done
  kill -9 "$pid" 2>/dev/null
}
while kill -0 "$pid" 2>/dev/null; do
  sleep 15; waited=$((waited + 15))
  if [ $((waited % 60)) -eq 0 ]; then echo "[$label ${waited}s] $(tail -n 1 "$log" | cut -c1-160)"; fi
  # Only real test output counts (as scripts/ci/apple-scroll-test.sh): "Testing started" alone is also printed after a
  # runner that failed to initialise. -i: newer Xcode prints "Test case".
  if [ "$started" = 0 ] && grep -qiE "Test Suite '[^']+' started|Test Case '[^']+' (started|passed|failed|skipped)" "$log"; then
    started=1; echo "[$label ${waited}s] the first test has started"
  fi
  if [ "$started" = 0 ] && [ "$waited" -ge "$start" ]; then
    echo "::warning::$label: no test started within $((start / 60)) minutes: stopping the BDD run"
    stop; rc=3
    break
  fi
  if [ "$waited" -ge "$limit" ]; then
    echo "::warning::$label: stopping the BDD run after $((limit / 60)) minutes (the scenarios that ran are reported)"
    stop
    break
  fi
done
wait "$pid" 2>/dev/null
# xcodebuild ended by itself without one test (a runner that failed to initialise): also "no test started".
if [ "$rc" = 0 ] && [ "$started" = 0 ]; then
  grep -qiE "Test Suite '[^']+' started|Test Case '[^']+' (started|passed|failed|skipped)" "$log" || rc=3
fi
exit "$rc"
