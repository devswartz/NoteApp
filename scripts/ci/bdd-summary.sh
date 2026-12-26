#!/usr/bin/env bash
# bdd.yml's summary step: runs the BDD kit's summary (scripts/bdd/summary.mjs), but reports a skipped Windows job as
# skipped instead of "no results". The Windows job runs only on a manual BDD run or a Microsoft Store release, and only while
# repo variable NV_WIN_UI_RUNNER is 'true' (bdd.yml, job `windows`); otherwise it is skipped. It has no `needs:`, so "skipped" can only mean its `if:`. Any other result (success, failure, cancelled)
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
note='⏭️ windows: skipped, not tested (the Windows BDD job runs only on a manual BDD run or a Microsoft Store release, and only while repo variable NV_WIN_UI_RUNNER is true: a runner has the notivelo-win-ui label).'
echo "::notice::Windows BDD skipped: it runs only on a manual BDD run or a Store release, and only while NV_WIN_UI_RUNNER is true"

code=0
mkdir -p "$out"
if [ -n "$rest" ]; then
  node "$script" "$out" --platforms "$rest" "$@" || code=$?
  text=$'\n'"$note"
else
  rm -f "$out/summary.md"
  text="## BDD: not run"$'\n\n'"$note"
fi
printf '%s\n' "$text" | tee -a "$out/summary.md"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '%s\n' "$text" >> "$GITHUB_STEP_SUMMARY"; fi
exit "$code"
