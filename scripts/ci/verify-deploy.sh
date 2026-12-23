#!/usr/bin/env bash
# Waits until the server at $URL reports this build, or a newer commit on main that contains it.
# A release can't quietly leave a server behind: after publish, the server's update timer should pick the image up within minutes.
#   bash scripts/ci/verify-deploy.sh        (env below; tests: scripts/ci/verify-deploy-test.sh)
# Env:
#   URL                 server base URL, required (e.g. the staging or prod app URL)
#   WANT_SHA            full commit SHA that was published, required
#   GITHUB_REPOSITORY   owner/repo, required
#   GH_TOKEN            optional; authenticates the GitHub API calls (higher rate limit)
#   GITHUB_API          API base, default https://api.github.com
#   ATTEMPTS            checks before giving up, default 80
#   INTERVAL            seconds between checks, default 15
# Accepted: the server reports WANT_SHA (first 7 characters), or a commit C that
#   - contains WANT_SHA (compare WANT_SHA...C is "ahead"), and
#   - is on main (compare C...main is "ahead" or "identical": the comparison says where main is relative to C).
# Anything else (older, unrelated, a branch build, unreachable server, a commit the API cannot resolve) keeps waiting and,
# at the last attempt, fails.
set -uo pipefail
: "${URL:?URL is required}" "${WANT_SHA:?WANT_SHA is required}" "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
API=${GITHUB_API:-https://api.github.com}
ATTEMPTS=${ATTEMPTS:-80}
INTERVAL=${INTERVAL:-15}
want=${WANT_SHA:0:7}

# The version the server reports from /api/health, or empty when it is unreachable.
served() {
  curl -fsS -m 10 "$URL/api/health" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' | head -1
}

# GET a path under the repository on the API; fails on any HTTP error.
api_get() {
  local -a auth=()
  [ -n "${GH_TOKEN:-}" ] && auth=(-H "Authorization: Bearer $GH_TOKEN")
  curl -fsS -m 10 -H 'Accept: application/vnd.github+json' "${auth[@]}" "$API/repos/$GITHUB_REPOSITORY/$1" 2>/dev/null
}

# The string value of a top-level-looking JSON key in a GitHub API response (the first occurrence).
json_string() {
  grep -oE "\"$1\": ?\"[^\"]*\"" | head -1 | sed 's/^[^:]*: \?"\(.*\)"$/\1/'
}

# True when $1 (a version the server reports) is a commit on main that contains WANT_SHA.
newer_on_main() {
  local short=$1 body full status
  [[ $short =~ ^[0-9a-f]{7,40}$ ]] || return 1
  body=$(api_get "commits/$short") || return 1
  full=$(printf '%s' "$body" | json_string sha)
  [[ $full =~ ^[0-9a-f]{40}$ ]] || return 1
  # WANT_SHA is an ancestor of the served commit: the served commit is ahead of it.
  body=$(api_get "compare/$WANT_SHA...$full") || return 1
  status=$(printf '%s' "$body" | json_string status)
  [ "$status" = ahead ] || return 1
  # The served commit is an ancestor of main (main is ahead of it, or it is main).
  body=$(api_get "compare/$full...main") || return 1
  status=$(printf '%s' "$body" | json_string status)
  case $status in
    ahead|identical) return 0 ;;
    *) return 1 ;;
  esac
}

got=''
for ((i = 1; i <= ATTEMPTS; i++)); do
  got=$(served)
  if [ "${got:0:7}" = "$want" ]; then
    echo "$URL runs $want"
    exit 0
  fi
  if newer_on_main "$got"; then
    echo "$URL runs $got, a newer main commit that contains $want"
    exit 0
  fi
  echo "[$i] $URL runs '${got:-unreachable}', waiting for $want"
  [ "$i" -lt "$ATTEMPTS" ] && sleep "$INTERVAL"
done
echo "::error::$URL still runs '${got:-unreachable}' after $ATTEMPTS checks ($((ATTEMPTS * INTERVAL / 60)) min) of $want. A newer main commit must contain $want. Check the noteapp-update timer on the homelab (deploy/README.md)."
exit 1
