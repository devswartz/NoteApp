#!/bin/bash
# The pinned Rust toolchain with the Apple targets on a self-hosted Mac, for jobs that must build the core themselves
# (the prebuilt core from apple-core.yml was not there). Replaces dtolnay/rust-toolchain + Swatinem/rust-cache:
# installs per user (rustup must already be installed for the runner user), never changes the default toolchain, and
# keeps the cargo target dir outside the checkout so checkout's clean keeps the incremental build.
# Usage: bash scripts/ci/apple-rust.sh <cache-name>      (RUST_TOOLCHAIN from the workflow env)
set -euo pipefail
command -v rustup >/dev/null || { echo "::error::rustup is not installed for the runner user $(id -un)"; exit 1; }
tc="${RUST_TOOLCHAIN:?RUST_TOOLCHAIN not set}"
rustup toolchain install "$tc" --profile minimal --no-self-update \
  --target aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios aarch64-apple-darwin x86_64-apple-darwin
echo "RUSTUP_TOOLCHAIN=$tc" >> "$GITHUB_ENV"
cache="$RUNNER_WORKSPACE/../_nv-cache/${1:-apple}-target"
mkdir -p "$cache"
rm -rf target && ln -s "$cache" target
echo "Rust $tc, target dir $cache"
