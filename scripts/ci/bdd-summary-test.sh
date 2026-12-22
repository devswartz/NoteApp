#!/usr/bin/env bash
# Checks scripts/ci/bdd-summary.sh: a skipped Windows job is neutral, and every real failure still fails.
#   bash scripts/ci/bdd-summary-test.sh      (needs node and the BDD kit packages: scripts/bdd/ci-deps.sh)
set -uo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
unset GITHUB_STEP_SUMMARY
fails=0

junit() { # <platform dir> pass|fail
  mkdir -p "$1"
  local body=''
  [ "$2" = fail ] && body='<failure message="boom"/>'
  printf '<testsuites><testsuite name="s"><testcase name="a scenario" classname="c" time="1">%s</testcase></testsuite></testsuites>\n' "$body" > "$1/junit.xml"
}

check() { # <name> <expected exit> <platforms> <windows result> <results dir> [text the summary must have]
  local code=0 log
  log=$(PLATFORMS=$3 WINDOWS_RESULT=$4 bash scripts/ci/bdd-summary.sh scripts/bdd/summary.mjs "$5" 2>&1) || code=$?
  if [ "$code" = "$2" ] && { [ -z "${6:-}" ] || grep -qF -- "$6" "$5/summary.md"; }; then
    echo "ok   $1 (exit $code)"
  else
    echo "FAIL $1 (exit $code, expected $2)"
    echo "$log"
    fails=1
  fi
}

check 'windows only, skipped: green, says skipped' 0 windows skipped "$tmp/a" 'windows: skipped, not tested'
junit "$tmp/b/web" pass
check 'web passed, windows skipped: green' 0 web,windows skipped "$tmp/b" 'windows: skipped, not tested'
junit "$tmp/c/web" fail
check 'web failed, windows skipped: red' 1 web,windows skipped "$tmp/c" 'windows: skipped, not tested'
check 'windows ran and failed a scenario: red' 1 windows failure "$tmp/c2"
junit "$tmp/d/windows" fail
check 'windows results with a failure: red' 1 windows failure "$tmp/d" 'boom'
check 'windows job failed without results: red' 1 windows failure "$tmp/e" 'no results'
check 'windows job cancelled: red' 1 windows cancelled "$tmp/f" 'no results'
check 'windows job succeeded without results: red' 1 windows success "$tmp/g" 'no results'
junit "$tmp/h/windows" pass
check 'windows ran and passed: green' 0 windows success "$tmp/h"
check 'all platforms, windows skipped, the others missing: red' 1 all skipped "$tmp/i" 'no results'
exit "$fails"
