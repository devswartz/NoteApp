#!/usr/bin/env bash
# Checks scripts/ci/verify-deploy.sh with a fake curl (no network): the exact build passes, a newer commit on main that
# contains it passes, and an older, unrelated, off-main, unresolvable or never-deployed commit fails.
#   bash scripts/ci/verify-deploy-test.sh
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
fails=0
n=0

# A 40-character SHA made of one repeated hex digit.
sha() { printf "$1%.0s" $(seq 40); }
W=$(sha a) # the commit the verify job checks (WANT_SHA)
B=$(sha b) # a newer commit on main that contains W
C=$(sha c) # an older commit on main
D=$(sha d) # an unrelated commit

# Fake curl: /api/health returns the next line of $FAKE/health ("DOWN" = unreachable); GitHub API paths
# return $FAKE/api/<path with / and . replaced>, or fail like a 404 when that file is missing.
cat > "$tmp/bin/curl" <<'EOF'
#!/usr/bin/env bash
url=${@: -1}
if [[ $url == */api/health ]]; then
  c=$(cat "$FAKE/health.n" 2>/dev/null || echo 0); c=$((c + 1)); echo "$c" > "$FAKE/health.n"
  line=$(sed -n "${c}p" "$FAKE/health"); [ -n "$line" ] || line=$(tail -n 1 "$FAKE/health")
  [ "$line" = DOWN ] && exit 7
  printf '{"status":"ok","version":"%s"}\n' "$line"
  exit 0
fi
key=${url#*/repos/*/*/}
key=${key//\//_}; key=${key//./-}
[ -f "$FAKE/api/$key" ] || exit 22
cat "$FAKE/api/$key"
EOF
chmod +x "$tmp/bin/curl"

# case_begin <name> <pass|fail> <health versions, space-separated>
case_begin() {
  n=$((n + 1))
  CASE=$1; EXPECT=$2
  FAKE="$tmp/case$n"; mkdir -p "$FAKE/api"
  printf '%s\n' $3 > "$FAKE/health"
}
# api <key> <json>: what the fake GitHub API returns for that path (keys: commits_<sha>, compare_<base>---<head>)
api() { printf '%s\n' "$2" > "$FAKE/api/$1"; }
commit() { api "commits_$1" "{\"sha\": \"$1\", \"commit\": {}}"; }
compare() { api "compare_$1---$2" "{\"status\": \"$3\", \"ahead_by\": 1}"; }

case_run() {
  local code=0 log
  log=$(PATH="$tmp/bin:$PATH" FAKE="$FAKE" URL=https://test.invalid WANT_SHA="$W" GITHUB_REPOSITORY=owner/repo \
    GITHUB_API=https://api.test ATTEMPTS=3 INTERVAL=0 bash scripts/ci/verify-deploy.sh 2>&1) || code=$?
  local want_code=0; [ "$EXPECT" = fail ] && want_code=1
  if [ "$code" = "$want_code" ] && { [ "$EXPECT" = pass ] || grep -qF '::error::' <<< "$log"; }; then
    echo "ok   $CASE (exit $code)"
  else
    echo "FAIL $CASE (exit $code, expected $want_code)"
    echo "$log"
    fails=1
  fi
}

case_begin 'exact build: green' pass "$W"
case_run

case_begin 'newer main commit containing the build: green' pass "$B"
commit "$B"; compare "$W" "$B" ahead; compare "$B" main ahead
case_run

case_begin 'newer main commit, identical to main: green' pass "$B"
commit "$B"; compare "$W" "$B" ahead; compare "$B" main identical
case_run

case_begin 'older main commit: red' fail "$C"
commit "$C"; compare "$W" "$C" behind; compare "$C" main ahead
case_run

case_begin 'unrelated commit: red' fail "$D"
commit "$D"; compare "$W" "$D" diverged; compare "$D" main ahead
case_run

case_begin 'newer commit that is not on main (feature branch): red' fail "$B"
commit "$B"; compare "$W" "$B" ahead; compare "$B" main diverged
case_run

case_begin 'newer commit ahead of main (contains it, not in it): red' fail "$B"
commit "$B"; compare "$W" "$B" ahead; compare "$B" main behind
case_run

case_begin 'newer commit the API cannot resolve: red' fail "$B"
compare "$W" "$B" ahead; compare "$B" main ahead
case_run

case_begin 'newer commit, compare fails: red' fail "$B"
commit "$B"
case_run

case_begin 'staging unreachable the whole time: red' fail DOWN
case_run

case_begin 'staging runs a build that is not a commit (dev): red' fail dev
case_run

case_begin 'staging never deploys (still an older build): red' fail "$C"
commit "$C"; compare "$W" "$C" behind; compare "$C" main ahead
case_run

case_begin 'staging catches up after a blip: green' pass "$C DOWN $W"
commit "$C"; compare "$W" "$C" behind; compare "$C" main ahead
case_run

if [ "$fails" = 0 ]; then echo 'all verify-deploy checks passed'; else echo 'verify-deploy checks FAILED'; fi
exit "$fails"
