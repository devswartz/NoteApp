#!/usr/bin/env bash
# Lists the slow type-checks in an xcodebuild log built with -Xfrontend -warn-long-expression-type-checking=<ms>
# (apple-native.yml's Debug builds) as GitHub warning annotations and in the job summary. Never fails the build.
#   bash scripts/ci/long-type-checks.sh <xcodebuild.log>
# The compiler prints "<file>:<line>:<col>: warning: expression took <n>ms to type-check (limit: <ms>ms)".
set -uo pipefail
LOG="${1:?usage: long-type-checks.sh <xcodebuild.log>}"
[ -f "$LOG" ] || exit 0
lines="$(grep -E "warning: .*took [0-9]+ms to type-check" "$LOG" | sed -E 's/^ +//' | sort -u)"
if [ -z "$lines" ]; then echo "long type-checks: none over the limit"; exit 0; fi
n="$(printf '%s\n' "$lines" | wc -l | tr -d ' ')"
echo "long type-checks: $n (slowest first)"
sorted="$(printf '%s\n' "$lines" | awk '{ms=$0; sub(/.*took /,"",ms); sub(/ms.*/,"",ms); print ms "\t" $0}' | sort -rn | cut -f2-)"
{
  echo "### Slow Swift type-checks ($(basename "$LOG"), $n)"
  echo '```'
  printf '%s\n' "$sorted" | sed -E 's#^.*/apps/apple/##' | head -n 60
  echo '```'
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
printf '%s\n' "$sorted" | head -n 30 | while IFS= read -r l; do
  file="$(printf '%s' "$l" | cut -d: -f1)"; line="$(printf '%s' "$l" | cut -d: -f2)"
  msg="$(printf '%s' "$l" | sed -E 's/^.*warning: //')"
  rel="${file#"${GITHUB_WORKSPACE:-}"/}"
  echo "::warning file=$rel,line=$line::$msg"
done
exit 0
