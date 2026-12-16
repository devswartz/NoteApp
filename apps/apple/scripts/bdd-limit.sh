#!/usr/bin/env bash
# Waits for a running `xcodebuild test-without-building` (bdd.yml, job apple) and stops it after a time limit, so the
# scenarios that ran still reach the result bundle and the summary (the step's own timeout would lose them all).
# A heartbeat every minute shows the last line of the log.
#   bash apps/apple/scripts/bdd-limit.sh <pid> <seconds> <log> <label>
pid="$1"; limit="$2"; log="$3"; label="$4"
waited=0
while kill -0 "$pid" 2>/dev/null; do
  sleep 15; waited=$((waited + 15))
  if [ $((waited % 60)) -eq 0 ]; then echo "[$label ${waited}s] $(tail -n 1 "$log" | cut -c1-160)"; fi
  if [ "$waited" -ge "$limit" ]; then
    echo "::warning::$label: stopping the BDD run after $((limit / 60)) minutes (the scenarios that ran are reported)"
    kill -INT "$pid" 2>/dev/null
    for _ in $(seq 1 12); do kill -0 "$pid" 2>/dev/null || break; sleep 5; done
    kill -9 "$pid" 2>/dev/null
    break
  fi
done
wait "$pid" 2>/dev/null
exit 0
