#!/bin/bash
# The pinned Rust toolchain with the Apple targets on a self-hosted Mac, for jobs that must build the core themselves
# (the prebuilt core from apple-core.yml was not there). Replaces dtolnay/rust-toolchain + Swatinem/rust-cache:
# installs into this runner's own RUSTUP_HOME (rustup must already be installed for the runner user; its homes are untouched), and
# keeps the cargo target dir outside the checkout so checkout's clean keeps the incremental build.
# Usage: bash scripts/ci/apple-rust.sh <cache-name>      (RUST_TOOLCHAIN from the workflow env)
# Size cap (the older Mac's disk is small): a target dir bigger than NV_TARGET_CAP_GB (default 15) is deleted before the build
# (the build is then cold), and so are this runner's other *-target dirs when all of them together exceed it twice.
set -euo pipefail
# Per-runner CARGO_HOME and RUSTUP_HOME (scripts/ci/rust-home.sh): the user's ~/.cargo and ~/.rustup are never written.
eval "$(bash "$(dirname "$0")/rust-home.sh" --export)"
tc="${RUST_TOOLCHAIN:?RUST_TOOLCHAIN not set}"
rustup toolchain install "$tc" --profile minimal --no-self-update \
  --target aarch64-apple-ios,aarch64-apple-ios-sim,x86_64-apple-ios,aarch64-apple-darwin,x86_64-apple-darwin
echo "RUSTUP_TOOLCHAIN=$tc" >> "$GITHUB_ENV"
cache="$RUNNER_WORKSPACE/../_nv-cache/${1:-apple}-target"
cap="${NV_TARGET_CAP_GB:-15}"
gb() { du -sk "$@" 2>/dev/null | awk '{s+=$1} END {print int(s/1024/1024)}'; }
if [ -d "$cache" ] && [ "$(gb "$cache")" -ge "$cap" ]; then
  echo "target dir $cache is $(gb "$cache") GB (cap $cap GB): deleting it, this build is cold"; rm -rf "$cache"
fi
others=()
for d in "$RUNNER_WORKSPACE/../_nv-cache/"*-target; do [ -d "$d" ] && [ "$d" != "$cache" ] && others+=("$d"); done
if [ ${#others[@]} -gt 0 ] && [ "$(gb "${others[@]}")" -ge $((cap * 2)) ]; then
  echo "other target dirs take $(gb "${others[@]}") GB: deleting them"; rm -rf "${others[@]}"
fi
mkdir -p "$cache"
rm -rf target && ln -s "$cache" target
echo "Rust $tc, target dir $cache"
