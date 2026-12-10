#!/usr/bin/env bash
# Prints the content key of the NotiveloCore Swift package (target/apple/NotiveloCore, crates/nv-core/build-xcframework.sh)
# for the commit that is checked out, e.g. "core-3f2a9c41d07b5e6a8c90".
#
# Two places must agree on it, so they both call this script:
#   - notivelo-core.yml in the private repo devswartz/apple-artifacts (source copy: ci/apple-artifacts/; self-hosted Mac
#     mini) builds the package from a NoteApp checkout and publishes it there under this key;
#   - apps/apple/ci_scripts/ci_post_clone.sh (Xcode Cloud) downloads the package with this key instead of building Rust.
#
# The key covers everything that goes into the package: the Rust sources (crates/), the workspace manifest and lockfile
# (Cargo.toml has the ffi profile), the toolchain, the notices generator and its inputs (build-xcframework.sh writes
# third-party-notices.json, which reads apps/apple/project.yml for remote Swift packages), and this script's own format.
# It hashes git's object ids (git ls-tree), not the files, so it is the same on every machine and for every line-ending
# setting, and needs only git and shasum: no Rust, no node. Only committed content counts (HEAD), which is what CI builds.
#
#   scripts/core-hash.sh              the key
#   scripts/core-hash.sh --toolchain  the Rust toolchain the package is built with (1.99.1, as apple-native.yml and rust.yml)
#   scripts/core-hash.sh --inputs     what the key is made of (for debugging a mismatch)
set -euo pipefail
cd "$(dirname "$0")/.."

# Keep in step with RUST_TOOLCHAIN in .github/workflows/apple-native.yml and rust.yml.
RUST_TOOLCHAIN=1.99.1
# Bump to force a rebuild of every package (e.g. after changing the archive layout in notivelo-core.yml).
FORMAT=core-v2 # v2: the archive is <key>.tar.xz

inputs() {
  echo "format $FORMAT"
  echo "toolchain $RUST_TOOLCHAIN"
  # Missing paths are simply left out (ls-tree ignores them); a path that appears later changes the key.
  git ls-tree -r HEAD -- crates Cargo.toml Cargo.lock rust-toolchain rust-toolchain.toml .cargo \
    scripts/notices.mjs scripts/licence-policy.json scripts/licence-texts apps/apple/project.yml scripts/core-hash.sh
}

sha256() { if command -v shasum >/dev/null; then shasum -a 256; else sha256sum; fi; }

case "${1:-}" in
  --toolchain) echo "$RUST_TOOLCHAIN" ;;
  --inputs) inputs ;;
  "") KEY="$(inputs | sha256 | cut -c1-20)" && echo "core-$KEY" ;; # fails (no key) if git fails
  *) echo "usage: $0 [--toolchain|--inputs]" >&2; exit 2 ;;
esac
