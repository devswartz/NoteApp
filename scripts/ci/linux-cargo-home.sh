#!/usr/bin/env bash
# Per-runner CARGO_HOME on the Linux runners (homelab Linux VM: Linux runners a-d share one user and one $HOME).
# With one shared ~/.cargo, Swatinem/rust-cache on one runner restores and cleans ~/.cargo/registry (it deletes registry/src)
# while cargo on another runner reads from it: builds failed with "file not found for module `error`" (serde_json) and
# "could not parse/generate dep info" (rust.yml and android-native.yml, 2026-12-15). Each runner now gets its own
# ~/.cargo-runners/<runner name>; toolchains stay shared in ~/.rustup (rustup locks those itself).
# Run before dtolnay/rust-toolchain and Swatinem/rust-cache. docs/ci/self-hosted-rewrite.md.
set -euo pipefail
h="$HOME/.cargo-runners/${RUNNER_NAME:?RUNNER_NAME not set}"
mkdir -p "$h/bin"
# Only the rustup proxies are linked from the shared ~/.cargo/bin (tools installed in a job go into $h/bin, never through a link).
for b in rustup cargo rustc rustdoc rustfmt cargo-fmt cargo-clippy clippy-driver rust-gdb rust-gdbgui rust-lldb rust-analyzer cargo-miri; do
  if [ -x "$HOME/.cargo/bin/$b" ] && [ ! -e "$h/bin/$b" ]; then ln -s "$HOME/.cargo/bin/$b" "$h/bin/$b"; fi
done
echo "CARGO_HOME=$h" >> "$GITHUB_ENV"
echo "$h/bin" >> "$GITHUB_PATH"
echo "CARGO_HOME=$h"
