#!/usr/bin/env bash
# Per-runner CARGO_HOME and RUSTUP_HOME on the self-hosted runners (the Windows runner PC, the build Mac, the Linux runner VM). Run before
# dtolnay/rust-toolchain and Swatinem/rust-cache, in every self-hosted job that builds Rust.
#
# Why (docs/ci/self-hosted-rewrite.md, "Rust on self-hosted runners"): with CARGO_HOME = the user's real ~/.cargo, the post step of
# Swatinem/rust-cache ("Cleaning cargo/bin") deleted rustup.exe and its proxies from the user's %USERPROFILE%\.cargo\bin on the Windows runner PC
# (ci/self-hosted run 49579203622, 2026-12-15), and dtolnay/rust-toolchain runs `rustup default <toolchain>`, which changes the
# user's own default toolchain. With both homes under the runner's work dir, a job only ever writes there:
# toolchains, the registry, `cargo install` output and rust-cache all stay per runner; the user's ~/.cargo and ~/.rustup are untouched.
#
# Workflow step: `bash scripts/ci/rust-home.sh` (sets them for the next steps). Inside a script: `eval "$(bash scripts/ci/rust-home.sh --export)"`
# (also exports them for the rest of that script). Used by self-hosted-env.sh (Windows) and apple-rust.sh (Mac).
#
# rustup itself is taken from the user's install (only executed, never changed; it is not installed here, so dtolnay never
# runs rustup-init, which would edit the user's PATH/profile). The real bin dir goes on PATH after the per-runner bin dir.
set -euo pipefail
die() { echo "::error::$*"; exit 1; }
[ "${RUNNER_ENVIRONMENT:-}" = "self-hosted" ] || die "rust-home.sh is for self-hosted runners only"
[ -n "${RUNNER_WORKSPACE:-}" ] || die "not running in GitHub Actions"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) win=1; exe=.exe; topath() { cygpath -w "$1"; }; work=$(cygpath -u "$RUNNER_WORKSPACE"); home=$(cygpath -u "${USERPROFILE:-$HOME}") ;;
  *) win=0; exe=; topath() { echo "$1"; }; work=$RUNNER_WORKSPACE; home=$HOME ;;
esac

# The user's rustup (read-only use).
rustup_bin=""
if [ -x "$home/.cargo/bin/rustup$exe" ]; then rustup_bin="$home/.cargo/bin"
elif r=$(command -v rustup 2>/dev/null) && [ -n "$r" ]; then rustup_bin=$(dirname "$r")
fi
[ -n "$rustup_bin" ] || die "rustup is not installed for the runner user (looked in ~/.cargo/bin and PATH); install it once per user (homelab)"
case "$(cd "$work/.." && pwd)/" in "$rustup_bin"/*) die "the runner work dir is inside the user's cargo bin dir";; esac

root="$(cd "$work/.." && pwd)/_nv-rust"
mkdir -p "$root/cargo/bin" "$root/rustup"
# GITHUB_PATH entries are prepended in order: the per-runner bin dir (cargo install output) ends up first, the user's rustup second.
topath "$rustup_bin" >> "$GITHUB_PATH"
topath "$root/cargo/bin" >> "$GITHUB_PATH"
echo "CARGO_HOME=$(topath "$root/cargo")" >> "$GITHUB_ENV"
echo "RUSTUP_HOME=$(topath "$root/rustup")" >> "$GITHUB_ENV"
# the public log: no runner (computer) name and no rustup path (it is under the profile, so holds the account name)
echo "CARGO_HOME=$(topath "$root/cargo") RUSTUP_HOME=$(topath "$root/rustup") (rustup: the runner user's own)" >&2
if [ "${1:-}" = "--export" ]; then
  printf 'export CARGO_HOME=%q RUSTUP_HOME=%q PATH=%q
' "$(topath "$root/cargo")" "$(topath "$root/rustup")" "$root/cargo/bin:$rustup_bin:$PATH"
fi
