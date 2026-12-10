#!/usr/bin/env bash
# One-command production release (docs/RELEASING.md).
#
#   scripts/release.sh <PR number>   wait for the PR's required checks, merge it, release the merge commit, follow it
#   scripts/release.sh               release main's HEAD (already merged)
#   options: --store                  a STORE release: also submit to the App Store (iOS + Mac) and the Microsoft Store
#            --targets auto|all|none|web,windows,apple,android   (default auto: each target only if it changed)
#            --no-watch               (--apps is the old name of --targets)
#
# The PR must carry the version bump and CHANGELOG section (node scripts/release-prep.mjs patch). Merging needs the
# owner's OK like any merge; this never bypasses the ruleset (no --admin).
set -euo pipefail

pr=""; targets=auto; store=false; watch=1
while [ $# -gt 0 ]; do
  case "$1" in
    --targets|--apps) targets="$2"; shift 2 ;;
    --store) store=true; shift ;;
    --no-watch) watch=0; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) pr="$1"; shift ;;
  esac
done

latest_tag() { git ls-remote --tags --refs origin 'v*.*.*' | sed 's#.*refs/tags/##' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1; }

if [ -n "$pr" ]; then
  head=$(gh pr view "$pr" --json headRefOid -q .headRefOid)
  version=$(gh api "repos/{owner}/{repo}/contents/package.json?ref=$head" -q .content | base64 -d | sed -n 's/^  "version": "\(.*\)",$/\1/p' | head -1)
  last=$(latest_tag)
  if [ "v$version" = "$last" ]; then
    echo "PR #$pr still has version $version, already released as $last. Run: node scripts/release-prep.mjs patch" >&2
    exit 1
  fi
  echo "PR #$pr releases v$version (last release $last). Waiting for its required checks..."
  gh pr checks "$pr" --required --watch --fail-fast
  gh pr merge "$pr" --merge
  sha=$(gh pr view "$pr" --json mergeCommit -q .mergeCommit.oid)
else
  sha=$(git ls-remote origin refs/heads/main | cut -f1)
fi

echo "Releasing ${sha:0:7} (targets=$targets, store=$store)"
before=$(gh run list --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId // 0')
gh workflow run release.yml --ref main -f sha="$sha" -f targets="$targets" -f store="$store"
for _ in $(seq 1 30); do
  id=$(gh run list --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId // 0')
  [ "$id" != "$before" ] && break
  sleep 2
done
echo "Release run: $(gh run view "$id" --json url -q .url)"
[ "$watch" = 1 ] && gh run watch "$id" --exit-status --interval 10
# The builds, store submissions and publishing continue in "Release results" (release-finish.yml), linked in the run summary.
echo "Builds and results: $(gh run list --workflow release-finish.yml --limit 1 --json url -q '.[0].url')"
