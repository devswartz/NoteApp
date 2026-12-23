#!/usr/bin/env bash
# Creates the release's annotated git tag through the REST API (release.yml, job promote, before :prod moves).
#   bash scripts/ci/release-tag.sh        (tests: scripts/ci/release-tag-test.sh)
# Env: TAG (vX.Y.Z), SHA (full commit), GITHUB_REPOSITORY, GH_TOKEN. A tag already on SHA is fine (re-runs); a tag on
# another commit, or a refused creation, fails.
# Through the API, not `git push`: from a shallow checkout a push re-sends the commit's tree and GitHub refuses it
# ("refusing to allow a GitHub App to create or update workflow ... without workflows permission") whenever a workflow file
# changed. The API is refused too (403) when no branch head has the commit's workflow files: job plan holds them on
# release-hold/vX.Y.Z. GITHUB_TOKEN cannot be granted the Workflows permission.
set -euo pipefail
: "${TAG:?}" "${SHA:?}" "${GITHUB_REPOSITORY:?}"
repo="repos/$GITHUB_REPOSITORY"

# gh prints the error body on stdout when a call fails, so only a successful answer is used.
if ref=$(gh api "$repo/git/ref/tags/$TAG" --jq '.object.type + " " + .object.sha' 2>/dev/null); then
  at=${ref#* }
  if [ "${ref%% *}" = tag ]; then at=$(gh api "$repo/git/tags/$at" --jq .object.sha); fi
  if [ "$at" = "$SHA" ]; then echo "$TAG already exists on ${SHA::7}"; exit 0; fi
  echo "::error::$TAG already exists on ${at::7}, not ${SHA::7}; prod is unchanged"
  exit 1
fi

if obj=$(gh api -X POST "$repo/git/tags" -f tag="$TAG" -f message="$TAG" -f object="$SHA" -f type=commit --jq .sha) &&
   gh api -X POST "$repo/git/refs" -f ref="refs/tags/$TAG" -f sha="$obj" --silent; then
  echo "Tagged ${SHA::7} as $TAG"
  exit 0
fi
echo "::error::could not create tag $TAG, so the release stopped before prod moved. With your own login: git push origin $SHA:refs/heads/release-hold/$TAG, then re-run the failed jobs of this run (docs/RELEASING.md)."
exit 1
