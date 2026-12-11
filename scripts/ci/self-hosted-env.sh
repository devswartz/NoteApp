#!/usr/bin/env bash
# Toolchain setup for a Windows job on Devon's self-hosted runners (homepc / workpc, label notivelo-win;
# docs/ci/local-runners.md). Used instead of the hosted-only setup actions (setup-dotnet, setup-node,
# dtolnay/rust-toolchain, rust-cache), which install system-wide or change the user's defaults.
#
#   bash scripts/ci/self-hosted-env.sh setup     after checkout: check tools, set env, restore the cargo target dir
#   bash scripts/ci/self-hosted-env.sh save      at the end (if: always()): keep the cargo target dir for the next job
#
# Never needs admin and never installs anything system-wide. It only:
#   - checks that dotnet (an SDK >= 8 and the .NET 8 runtime), node >= 20 and rustup/cargo are there (fails with a clear message if not);
#   - uses the pinned Rust toolchain ($RUST_TOOLCHAIN) if rustup has it, or the default toolchain if that is the same version,
#     otherwise installs it per user with `rustup toolchain install --profile minimal` (never changes the default toolchain);
#   - points TEMP/TMP at the job's own temp dir (so no file from Devon's own %TEMP% is ever uploaded);
#   - keeps caches under the runner's work dir (C:\actions-runner\_work\_nv-cache): CARGO_HOME (registry), NuGet packages,
#     uniffi-bindgen-cs ($UNIFFI_BINDGEN_CS_TAG, built once with `cargo install --root` into the cache), and the cargo target
#     dir, which is moved out of the checkout after the job (checkout's clean: true would delete it) and moved back before the build.
set -euo pipefail

die() { echo "::error::$*"; exit 1; }
[ "${RUNNER_ENVIRONMENT:-}" = "self-hosted" ] || die "self-hosted-env.sh is for self-hosted runners only"
[ -n "${RUNNER_WORKSPACE:-}" ] && [ -n "${GITHUB_WORKSPACE:-}" ] || die "not running in GitHub Actions"

ws=$(cygpath -u "$GITHUB_WORKSPACE")
cache=$(cygpath -u "$RUNNER_WORKSPACE")/../_nv-cache
mkdir -p "$cache"
cache=$(cd "$cache" && pwd)
target_cache="$cache/cargo-target"

case "${1:-}" in
  setup)
    echo "runner: ${RUNNER_NAME:-?}  cache: $(cygpath -w "$cache")"

    # .NET: whatever SDK is installed (>= 8; the hosted job also used the newest SDK on the image), plus the .NET 8 runtime for the tests.
    command -v dotnet >/dev/null || die "dotnet is not installed (scripts/ci/homepc-tools.ps1)"
    sdks=$(dotnet --list-sdks | tr -d '\r')
    echo "$sdks" | grep -Eq '^([89]|[1-9][0-9])\.' || die "no .NET SDK >= 8 (found: $sdks)"
    dotnet --list-runtimes | tr -d '\r' | grep -q '^Microsoft.NETCore.App 8\.' || die "the .NET 8 runtime is missing"
    echo "dotnet: $(dotnet --version)"

    # Node (scripts/notices.mjs).
    command -v node >/dev/null || die "node is not installed"
    major=$(node -p 'process.versions.node.split(".")[0]' | tr -d '\r')
    [ "$major" -ge 20 ] || die "node >= 20 needed (found $(node --version))"
    echo "node: $(node --version)"

    # Rust: the pinned toolchain, without touching rustup's default.
    command -v rustup >/dev/null || die "rustup is not installed"
    want="${RUST_TOOLCHAIN:?RUST_TOOLCHAIN not set}"
    if rustup run "$want" rustc --version >/dev/null 2>&1; then
      echo "RUSTUP_TOOLCHAIN=$want" >> "$GITHUB_ENV"; tc="$want"
    elif rustc --version | grep -q "^rustc $want "; then
      tc="(default)"
    else
      echo "installing Rust $want for this user (rustup, minimal profile; the default toolchain is not changed)"
      rustup toolchain install "$want" --profile minimal --no-self-update
      echo "RUSTUP_TOOLCHAIN=$want" >> "$GITHUB_ENV"; tc="$want"
    fi
    echo "rust: $tc $(if [ "$tc" = "(default)" ]; then rustc --version; else rustup run "$want" rustc --version; fi)"

    # TEMP/TMP = the job's own temp dir (emptied by the runner after each job). The app under test writes notivelo-*.log to %TEMP% and the
    # UI-test job uploads those (public repo): it must never pick up the logs of Devon's own Notivelo from his real %TEMP%.
    echo "TEMP=$(cygpath -w "$RUNNER_TEMP")" >> "$GITHUB_ENV"
    echo "TMP=$(cygpath -w "$RUNNER_TEMP")" >> "$GITHUB_ENV"

    # Caches under the work dir.
    mkdir -p "$cache/cargo-home" "$cache/nuget"
    echo "CARGO_HOME=$(cygpath -w "$cache/cargo-home")" >> "$GITHUB_ENV"
    echo "NUGET_PACKAGES=$(cygpath -w "$cache/nuget")" >> "$GITHUB_ENV"

    # uniffi-bindgen-cs, built once per tag into the cache (not into ~/.cargo/bin).
    tagdir="$cache/uniffi-bindgen-cs/$(echo "${UNIFFI_BINDGEN_CS_TAG:?}" | tr -c 'A-Za-z0-9.\n' '_')"
    if [ ! -x "$tagdir/bin/uniffi-bindgen-cs.exe" ]; then
      echo "building uniffi-bindgen-cs $UNIFFI_BINDGEN_CS_TAG into the cache"
      if [ "$tc" != "(default)" ]; then export RUSTUP_TOOLCHAIN="$want"; fi
      CARGO_HOME="$(cygpath -w "$cache/cargo-home")" cargo install uniffi-bindgen-cs --locked --root "$(cygpath -w "$tagdir")" \
        --git https://github.com/NordSecurity/uniffi-bindgen-cs --tag "$UNIFFI_BINDGEN_CS_TAG"
    fi
    cygpath -w "$tagdir/bin" >> "$GITHUB_PATH"
    echo "uniffi-bindgen-cs: $(cygpath -w "$tagdir/bin")"

    # The cargo target dir from the previous job on this runner (moved, same volume: instant).
    if [ -d "$target_cache" ] && [ ! -e "$ws/target" ]; then
      mv "$target_cache" "$ws/target"
      echo "restored the cargo target dir"
    fi
    ;;
  save)
    if [ -d "$ws/target" ]; then
      rm -rf "$target_cache"
      mv "$ws/target" "$target_cache"
      echo "kept the cargo target dir for the next job"
    fi
    ;;
  *) die "usage: self-hosted-env.sh setup|save" ;;
esac
