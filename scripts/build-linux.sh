#!/usr/bin/env bash
# Builds the core for Linux as a .NET package layout (the sibling of crates/nv-core/build-windows.sh; lives in scripts/ so crates/ stays untouched; spike S4, docs/rewrite/status/notes/linux-uno-spike-core.md):
#
#   target/linux/NotiveloCore/
#     runtimes/linux-x64/native/libnv_core.so     the core, ffi profile (release, panics unwind)
#     runtimes/linux-arm64/native/libnv_core.so   (only when built for aarch64)
#     generated/nv_core.cs                        uniffi-bindgen-cs output (namespace Notivelo.Native), the SAME generator, config and
#                                                 output file as the Windows build (its DllImport name is "nv_core": .NET probes libnv_core.so)
#
# Default: the host's own target (x86_64-unknown-linux-gnu or aarch64-unknown-linux-gnu), natively. NV_TARGETS overrides
# (space separated); a target other than the host's needs its cross C compiler (gcc-aarch64-linux-gnu and
# CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER, as ring compiles C).
# Needs uniffi-bindgen-cs, the release built for uniffi 0.32:
#   cargo install uniffi-bindgen-cs --locked --git https://github.com/NordSecurity/uniffi-bindgen-cs --tag v0.12.0+v0.32.0
set -euo pipefail
cd "$(dirname "$0")/.."

PROFILE=ffi
case "$(uname -m)" in
  x86_64) HOST_TARGET=x86_64-unknown-linux-gnu ;;
  aarch64|arm64) HOST_TARGET=aarch64-unknown-linux-gnu ;;
  *) echo "unsupported host $(uname -m)"; exit 1 ;;
esac
read -r -a TARGETS <<< "${NV_TARGETS:-$HOST_TARGET}"
OUT=target/linux/NotiveloCore

if command -v rustup >/dev/null; then rustup target add "${TARGETS[@]}"; fi
command -v uniffi-bindgen-cs >/dev/null || { echo "uniffi-bindgen-cs is not installed (see the header of this script)"; exit 1; }

for t in "${TARGETS[@]}"; do
  cargo build -p nv-core --lib --profile "$PROFILE" --target "$t" --locked
done

rm -rf "$OUT"
mkdir -p "$OUT/generated"
for t in "${TARGETS[@]}"; do
  case "$t" in
    x86_64-*) rid=linux-x64 ;;
    aarch64-*) rid=linux-arm64 ;;
    *) echo "unknown target $t"; exit 1 ;;
  esac
  mkdir -p "$OUT/runtimes/$rid/native"
  cp "target/$t/$PROFILE/libnv_core.so" "$OUT/runtimes/$rid/native/"
done

# Library mode reads the exported API from a built library (the API is the same for every target).
uniffi-bindgen-cs --library --no-format --config crates/nv-core/csharp/uniffi.toml \
  --out-dir "$OUT/generated" "target/${TARGETS[0]}/$PROFILE/libnv_core.so"

ls -l "$OUT"/runtimes/*/native/libnv_core.so
echo "Built $OUT"
