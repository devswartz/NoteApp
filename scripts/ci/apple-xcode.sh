#!/bin/bash
# First step of every job on the self-hosted Macs (docs/ci/self-hosted-rewrite.md). Replaces the hosted-image
# `sudo xcode-select -s /Applications/Xcode_<newest>.app`: no sudo, nothing system-wide is changed.
#   - picks the Xcode whose version is $NV_XCODE_VERSION (workflow env, e.g. 26.3) and exports DEVELOPER_DIR for the job;
#   - puts the Intel Homebrew (/usr/local/bin) and the runner user's cargo on PATH;
#   - checks the free disk first (scripts/ci/apple-disk.sh: fails below 20 GB; the build Mac's disk is small);
#   - checks the tools the Apple jobs use (installed once by hand, never per run: brew install node@22 jq xcodegen gh).
# Usage: bash scripts/ci/apple-xcode.sh [tool ...]   (extra tools to require besides xcodebuild, git, node, jq, xcodegen)
#        bash scripts/ci/apple-xcode.sh --core        (the core prebuild Mac: only xcodebuild, git, rustup)
set -euo pipefail
die() { echo "::error::$*"; exit 1; }
want="${NV_XCODE_VERSION:?set NV_XCODE_VERSION in the workflow env}"
bash "$(dirname "$0")/apple-disk.sh"

ver() { "$1/usr/bin/xcodebuild" -version 2>/dev/null | awk 'NR==1{print $2}'; }
dev=""
for app in "/Applications/Xcode_$want.app" "/Applications/Xcode-$want.app" /Applications/Xcode.app /Applications/Xcode*.app; do
  d="$app/Contents/Developer"
  [ -x "$d/usr/bin/xcodebuild" ] || continue
  v="$(ver "$d")"
  if [ "$v" = "$want" ] || [ "$v" = "$want.0" ]; then dev="$d"; break; fi
done
[ -n "$dev" ] || die "Xcode $want is not installed in /Applications (found: $(ls -d /Applications/Xcode*.app 2>/dev/null | tr '\n' ' '))"
echo "DEVELOPER_DIR=$dev" >> "$GITHUB_ENV"
export DEVELOPER_DIR="$dev"

for p in /usr/local/bin /opt/homebrew/bin "$HOME/.cargo/bin"; do
  [ -d "$p" ] && echo "$p" >> "$GITHUB_PATH" && PATH="$p:$PATH"
done

need="xcodebuild git node jq xcodegen"
if [ "${1:-}" = --core ]; then need="xcodebuild git rustup"; shift; fi
missing=""
for t in $need "$@"; do command -v "$t" >/dev/null || missing="$missing $t"; done
[ -z "$missing" ] || die "missing on $(hostname -s) for user $(id -un):$missing (install once by hand; docs/ci/self-hosted-rewrite.md)"

echo "runner: ${RUNNER_NAME:-?} ($(uname -m), macOS $(sw_vers -productVersion), user $(id -un))"
xcodebuild -version
echo "### $(xcodebuild -version | head -1) on ${RUNNER_NAME:-?}" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
