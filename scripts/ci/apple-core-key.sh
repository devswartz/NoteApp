#!/usr/bin/env bash
# Prints the key of the prebuilt Apple core (target/apple/NotiveloCore, made by crates/nv-core/build-xcframework.sh):
# a hash of every input of that build, so the same key always means the same package.
#
#   bash scripts/ci/apple-core-key.sh            -> nvcore1-<20 hex>
#
# Inputs: crates/ (with build-xcframework.sh and the Swift package template), tests/corpus (the Swift tests run once per key on it), Cargo.*, the toolchain
# (scripts/ci/apple-core.env) and the third-party notices generator that writes third-party-notices.json next to the core.
# It hashes git's tree entries (blob ids), not the working tree, so it needs a git checkout (shallow is fine) and
# ignores uncommitted edits. Same idea as the older core2- cache key, plus the toolchain file and the notices inputs.
# Not an input: apps/apple/project.yml (notices.mjs --swiftpm reads it for remote Swift packages; it has none today).
set -euo pipefail
cd "$(dirname "$0")/../.."
PATHS=(crates tests/corpus Cargo.toml Cargo.lock scripts/ci/apple-core.env scripts/notices.mjs scripts/licence-policy.json scripts/licence-texts)
if command -v shasum >/dev/null; then SHA=(shasum -a 256); else SHA=(sha256sum); fi
h="$(git ls-tree -r HEAD -- "${PATHS[@]}" | "${SHA[@]}" | cut -c1-20)"
[ -n "$h" ] || { echo "apple-core-key: no git tree here" >&2; exit 1; }
echo "nvcore1-$h"
