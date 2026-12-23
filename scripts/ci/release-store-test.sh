#!/usr/bin/env bash
# The Microsoft Store row of scripts/release-finish.sh, against a fake gh: a planned submission that did not happen turns
# the job red; installers alone must not pass as a Store release.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"

# Desktop run 1: installers and draft built, the submission job concluded $SUBMISSION ("none": there is no such job).
# The release is already published, so nothing is copied or edited.
cat > "$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "run view")
    printf 'completed/success\nhttps://example.invalid/run\n'
    printf 'Windows native installer (x64 + arm64)|success\nDraft release|success\n'
    [ "$SUBMISSION" = none ] || printf 'Microsoft Store submission / submit|%s\n' "$SUBMISSION" ;;
  "release view") echo false ;;
  *) exit 0 ;;
esac
GH
chmod +x "$tmp/bin/gh"

failures=0
check() { # check <name> <submission> <blocked> <store planned> <want exit> <want row text>
  local out rc
  : > "$tmp/summary"
  out=$(PATH="$tmp/bin:$PATH" SUBMISSION="$2" STORE_BLOCKED="$3" STORE_WINDOWS="$4" STORE=true TAG=v1.2.3 GH_REPO=o/r \
    PLAN_WINDOWS=true RUN_DESKTOP=1 DRY_RUN=1 GITHUB_STEP_SUMMARY="$tmp/summary" bash "$here/../release-finish.sh" 2>&1)
  rc=$?
  if [ "$rc" = "$5" ] && grep -F '| Microsoft Store |' "$tmp/summary" | grep -qF "$6"; then
    echo "ok   $1"
  else
    echo "FAIL $1 (exit $rc)"; echo "$out"; cat "$tmp/summary"; failures=$((failures + 1))
  fi
}
check 'submitted: green'                       success none-blocked true 0 '✅ success'
check 'BDD gate blocked it: red'               none    true         true 1 'Windows BDD gate did not pass'
check 'Store package or submission failed: red' failure false       true 1 'submission job: failure'
check 'submission job skipped: red'            skipped false        true 1 'submission job: skipped'
check 'no submission job at all: red'          none    false        true 1 'submission job: not run'
check 'not a Store release: green'             none    false        false 0 'not submitted'

[ "$failures" = 0 ] && echo "all release-store checks passed" || { echo "$failures check(s) failed"; exit 1; }
