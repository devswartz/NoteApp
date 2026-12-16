#!/bin/sh
# Xcode Cloud: runs after the clone, before package resolution and the build (docs/ci/apple-core-prebuilt.md, "Xcode Cloud").
# 1. Downloads the prebuilt Rust core (target/apple/NotiveloCore, the local Swift package project.yml links) for this commit's
#    key (scripts/ci/apple-core-key.sh). Xcode Cloud has no Rust, so a missing prebuilt is an error: push the commit to GitHub
#    first (rust.yml / apple-native.yml publish it) or set NV_CORE_WAIT (seconds) to wait for a build that is running.
# 2. For a BDD workflow (its name contains "BDD"): generates the scenarios and the BDD sample data, as bdd.yml does.
# 3. Generates Notivelo.xcodeproj with XcodeGen (the project is not committed).
# Environment (set in the workflow's Environment section in App Store Connect):
#   NV_CORE_TOKEN  secret: a fine-grained GitHub token with Contents read-only on the NoteApp repository (the repo is private)
#   NV_CORE_WAIT   optional, seconds to wait for the prebuilt core (default 0)
#   BDD_TAGS       optional, a tag expression for the BDD scenarios (e.g. @smoke; empty = all)
set -eu

ROOT="${CI_PRIMARY_REPOSITORY_PATH:-$(cd "$(dirname "$0")/../../.." && pwd)}"
cd "$ROOT"
echo "repo: $ROOT  workflow: ${CI_WORKFLOW:-?}  commit: ${CI_COMMIT:-$(git rev-parse HEAD)}"

# Homebrew's auto-update costs minutes on every build.
export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1

# Xcode Cloud clones shallow: apple-core-key.sh only needs HEAD's tree, so that is enough.
if [ -z "${NV_CORE_TOKEN:-}" ]; then
  echo "error: NV_CORE_TOKEN is not set (a secret environment variable of this Xcode Cloud workflow)" >&2
  exit 1
fi
export NV_CORE_TOKEN
bash scripts/ci/apple-core-fetch.sh --wait "${NV_CORE_WAIT:-0}" || {
  rc=$?
  if [ "$rc" = 3 ]; then
    echo "error: no prebuilt core for key $(bash scripts/ci/apple-core-key.sh). Push this commit to GitHub and let rust.yml or apple-native.yml publish it, then start the build again." >&2
  fi
  exit "$rc"
}

case "${CI_WORKFLOW:-}" in
  *BDD*|*Bdd*|*bdd*)
    command -v node >/dev/null 2>&1 || brew install node
    bash scripts/bdd/ci-deps.sh .
    node scripts/bdd/gen.mjs --platform apple --out apps/apple/BddTests/Generated --features features --tags "${BDD_TAGS:-}"
    npm ci --ignore-scripts --no-audit --no-fund
    node --import tsx apps/apple/scripts/bdd-fixtures.ts features/fixtures apps/apple/BDDFixtures
    ;;
esac

command -v xcodegen >/dev/null 2>&1 || brew install xcodegen
cd apps/apple
xcodegen generate
