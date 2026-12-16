#!/usr/bin/env bash
# For bdd.yml: after a failed step, marks the platform as "setup failed" for summary.mjs when it produced no JUnit
# results (build broken, simulator or emulator didn't start, UI automation not authorised). A job that did produce
# results keeps them: its failures are scenario failures, not setup.
#
#   bash scripts/bdd/ci-setup-failed.sh <platform>      (writes $BDD_OUT/<platform>/setup-failed.txt)
set -euo pipefail
p="$1"
dir="${BDD_OUT:-bdd-out}/$p"
mkdir -p "$dir"
if [ -z "$(find "$dir" -name '*.xml' -print -quit)" ]; then
  echo "the $p job failed before it produced results (see the job log)" > "$dir/setup-failed.txt"
fi
