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
# Tests (docs/ci/test-policy.md): the PR's required checks are the fast ones (build, typecheck, unit tests, lint); the slow
# suites (Playwright e2e, and the shared BDD scenarios on web + each native platform released) run inside the Release run,
# and its promote job needs both: a failure stops the release before
# anything is tagged or promoted. This script follows that run and prints the result of each job, the e2e/bdd gate first.
set -euo pipefail

pr=""; targets=auto; store=false; watch=1
while [ $# -gt 0 ]; do
  case "$1" in
    --targets|--apps) targets="$2"; shift 2 ;;
    --store) store=true; shift ;;
    --no-watch) watch=0; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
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
# A Store release with Windows changes submits to the Microsoft Store only after the Windows BDD passed, which runs in the
# release on a runner labelled notivelo-win-ui, and only while repo variable NV_WIN_UI_RUNNER is true (bdd.yml, job
# `windows`; docs/RELEASING.md, "Store releases").
if [ "$store" = true ]; then
  if [ "$(gh variable get NV_WIN_UI_RUNNER 2>/dev/null || true)" != true ]; then
    echo "WARNING: repo variable NV_WIN_UI_RUNNER is not 'true', so the Windows BDD is skipped. If Windows changed, its" >&2
    echo "  installers are built but nothing is submitted to the Microsoft Store (Release results turns red for it)." >&2
  elif ui=$(gh api "repos/{owner}/{repo}/actions/runners" --paginate \
       -q '.runners[] | select(.status == "online" and any(.labels[]; .name == "notivelo-win-ui")) | .name' 2>/dev/null) && [ -z "$ui" ]; then
    echo "WARNING: NV_WIN_UI_RUNNER is true but no online runner has the label notivelo-win-ui. If Windows changed, its" >&2
    echo "  installers and Microsoft Store submission wait for the Windows BDD until one does (GitHub cancels the queued" >&2
    echo "  job after 24 hours). Remove the variable to skip the Windows BDD instead." >&2
  fi
fi
before=$(gh run list --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId // 0')
gh workflow run release.yml --ref main -f sha="$sha" -f targets="$targets" -f store="$store"
for _ in $(seq 1 30); do
  id=$(gh run list --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId // 0')
  [ "$id" != "$before" ] && break
  sleep 2
done
echo "Release run: $(gh run view "$id" --json url -q .url)"
if [ "$watch" != 1 ]; then
  echo "Not following it (--no-watch). The test gate still applies: promote only runs if e2e and bdd pass."
  exit 0
fi
rc=0
gh run watch "$id" --exit-status --interval 10 || rc=$?

# Per-job results. Jobs of the called workflows are named "e2e / e2e shard 1/4", ..., "bdd / web (Playwright)", "bdd / summary";
# a BDD platform this release does not build is "skipped", which is not a failure.
jobs=$(gh run view "$id" --json jobs -q '.jobs[] | "\(.conclusion // .status)\t\(.name)"')
gate='$2 ~ /^(e2e|bdd)( |$)/'
echo
echo "Release gate (slow test suites):"
printf '%s\n' "$jobs" | awk -F'\t' "$gate"' {printf "  %-10s %s\n", $1, $2}'
echo "Release jobs:"
printf '%s\n' "$jobs" | awk -F'\t' '!('"$gate"') {printf "  %-10s %s\n", $1, $2}'
if [ "$rc" != 0 ]; then
  if printf '%s\n' "$jobs" | awk -F'\t' "$gate"' && $1 != "success" && $1 != "skipped" {f=1} END {exit !f}'; then
    echo "RELEASE STOPPED: the test gate failed, so nothing was tagged or promoted (prod unchanged)." >&2
    echo "  Failed tests: gh run view $id --log-failed   (Playwright reports: artifacts playwright-report-shard-*; BDD: artifact bdd-summary)" >&2
    echo "  After a fix is merged, run scripts/release.sh again (the version was not tagged, so it can stay)." >&2
  else
    echo "Release run failed (see the jobs above): gh run view $id --log-failed" >&2
  fi
  exit "$rc"
fi
# The builds, store submissions and publishing continue in "Release results" (release-finish.yml), linked in the run summary.
echo "Builds and results: $(gh run list --workflow release-finish.yml --limit 1 --json url -q '.[0].url')"
