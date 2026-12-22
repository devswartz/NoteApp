#!/usr/bin/env bash
# bdd.yml's summary step: runs the BDD kit's summary (scripts/bdd/summary.mjs), but reports a skipped Windows job as
# skipped instead of "no results". The Windows job runs only on a manual BDD run (bdd.yml, job `windows`), so in a release
# it is skipped. It has no `needs:`, so "skipped" can only mean its `if:`. Any other result (success, failure, cancelled)
# goes to summary.mjs as before. This lives here, run from the workflow's own commit, because summary.mjs comes from
# features_ref (in a release: the native commit).
#
#   PLATFORMS=... WINDOWS_RESULT=... bdd-summary.sh <summary.mjs> <bdd-out> [summary.mjs options, without --platforms]
set -uo pipefail
script=$1 out=$2
shift 2
platforms=${PLATFORMS:-all}
[ "$platforms" = all ] && platforms=web,windows,apple,android

if [ "${WINDOWS_RESULT:-}" != skipped ] || [[ ",$platforms," != *,windows,* ]]; then
  exec node "$script" "$out" --platforms "$platforms" "$@"
fi

rest=",$platforms,"
rest=${rest//,windows,/,}
rest=${rest#,}
rest=${rest%,}
note='⏭️ windows: skipped, not tested (the Windows BDD job runs only on a manual BDD run).'
echo "::notice::Windows BDD skipped: it runs only on a manual BDD run"

code=0
if [ -n "$rest" ]; then
  node "$script" "$out" --platforms "$rest" "$@" || code=$?
  text=$'\n'"$note"
else
  mkdir -p "$out"
  rm -f "$out/summary.md"
  text="## BDD: not run"$'\n\n'"$note"
fi
printf '%s\n' "$text" | tee -a "$out/summary.md"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '%s\n' "$text" >> "$GITHUB_STEP_SUMMARY"; fi
exit "$code"
