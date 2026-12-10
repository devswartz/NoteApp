#!/bin/bash
# Xcode Cloud post-clone script for the native Apple apps (docs/rewrite/xcode-cloud.md). Xcode Cloud runs it right after the
# clone, before it resolves packages and runs xcodebuild, for both workflows (scheme Notivelo: iOS; NotiveloMac: macOS).
#
#   1. Fetches the prebuilt NotiveloCore Swift package into target/apple/NotiveloCore. There is no Rust here: the self-hosted
#      Mac mini builds it (.github/workflows/core-xcframework.yml) and publishes it under the key scripts/core-hash.sh prints
#      for this commit. If it is not published yet, this waits for it (poll every NV_CORE_POLL_SECONDS, at most
#      NV_CORE_WAIT_MINUTES) and then fails with what to do.
#   2. Installs XcodeGen (a pinned release binary, checked against its SHA-256; Homebrew only as a fallback) and generates
#      apps/apple/Notivelo.xcodeproj, which is not committed.
#   3. On Xcode Cloud: sets DEVELOPMENT_TEAM to CI_TEAM_ID and the version to 1.99.<CI_BUILD_NUMBER> (prototype builds are always 1.99.x, docs/rewrite/PLAN.md).
#      Xcode Cloud itself stamps CI_BUILD_NUMBER as the build number (CFBundleVersion); its starting point is the
#      "Next Build Number" in App Store Connect, which must be at least NV_MIN_BUILD_NUMBER (1000) so every build sorts above
#      the GitHub uploads (274.530 and the like). The script refuses to go on below that.
#
# Also handy on a Mac without Rust: `apps/apple/ci_scripts/ci_post_clone.sh` downloads the core for HEAD and generates the
# project (no version change outside Xcode Cloud).
#
# Optional environment (Xcode Cloud workflow > Environment):
#   NV_GITHUB_TOKEN       (secret) a fine-grained token with Contents: read on devswartz/NoteApp. Not needed while the repo
#                         is public; with it, downloads go through the GitHub API (works for a private repo too).
#   NV_CORE_WAIT_MINUTES  how long to wait for the package (default 45). Waiting counts against the compute hours.
#   NV_CORE_POLL_SECONDS  default 60.
#   NV_MIN_BUILD_NUMBER   default 1000.
set -euo pipefail

log() { echo "ci_post_clone: $*"; }
fail() { echo "ci_post_clone: error: $*" >&2; exit 1; }

REPO_ROOT="${CI_PRIMARY_REPOSITORY_PATH:-$(cd "$(dirname "$0")/../../.." && pwd)}"
cd "$REPO_ROOT"
test -f apps/apple/project.yml || fail "apps/apple/project.yml not found under $REPO_ROOT"

GITHUB_REPO="${NV_CORE_REPO:-devswartz/NoteApp}"
RELEASE_TAG=notivelo-core # as RELEASE_TAG in .github/workflows/core-xcframework.yml
WAIT_MINUTES="${NV_CORE_WAIT_MINUTES:-45}"
POLL_SECONDS="${NV_CORE_POLL_SECONDS:-60}"
MIN_BUILD="${NV_MIN_BUILD_NUMBER:-1000}"
XCODEGEN_VERSION=2.49.0
XCODEGEN_SHA256=ae5598b33a19ad1e23e775d6648f97375c3529c970905f489358a21055b65e53
WORK="${TMPDIR:-/tmp}/nv-post-clone"
rm -rf "$WORK" && mkdir -p "$WORK"

log "repo $REPO_ROOT, commit $(git rev-parse --short HEAD), scheme ${CI_XCODE_SCHEME:-?}, platform ${CI_PRODUCT_PLATFORM:-?}"

# ---- 0. Build number check first: a wrong setting should fail in seconds, not after the wait. ----
if [ -n "${CI_XCODE_CLOUD:-}${CI_BUILD_NUMBER:-}" ]; then
  BUILD_NUMBER="${CI_BUILD_NUMBER:?CI_BUILD_NUMBER is not set}"
  [[ "$BUILD_NUMBER" =~ ^[0-9]+$ ]] || fail "CI_BUILD_NUMBER '$BUILD_NUMBER' is not a whole number"
  if [ "$BUILD_NUMBER" -lt "$MIN_BUILD" ]; then
    fail "Xcode Cloud build number $BUILD_NUMBER is below $MIN_BUILD. Set App Store Connect > Notivelo > Xcode Cloud > Settings >" \
      "Build Number > Next Build Number to $MIN_BUILD or higher (the GitHub uploads are at 274.530 and up; a Mac build" \
      "number must keep going up), then start the build again."
  fi
fi

# ---- 1. The NotiveloCore package. ----
KEY="$(bash scripts/core-hash.sh)"
ARCHIVE="$KEY.tar.gz"
log "core package $KEY"

# fetch NAME DEST: download one asset of the release; fails (quietly) if it is not there (yet).
if [ -n "${NV_GITHUB_TOKEN:-}" ]; then
  API="https://api.github.com/repos/$GITHUB_REPO/releases"
  asset_id() {
    curl -fsS --retry 2 -H "Authorization: Bearer $NV_GITHUB_TOKEN" -H "Accept: application/vnd.github+json" \
      "$API/tags/$RELEASE_TAG" -o "$WORK/release.json" || return 1
    if command -v jq >/dev/null; then
      jq -r --arg n "$1" '.assets[] | select(.name == $n and .state == "uploaded") | .id' "$WORK/release.json"
    else
      /usr/bin/python3 -c 'import json,sys
print("".join(str(a["id"]) for a in json.load(open(sys.argv[1]))["assets"] if a["name"] == sys.argv[2] and a["state"] == "uploaded"))' \
        "$WORK/release.json" "$1"
    fi
  }
  fetch() {
    local id
    id="$(asset_id "$1")" && [ -n "$id" ] || return 1
    curl -fsSL --retry 3 -H "Authorization: Bearer $NV_GITHUB_TOKEN" -H "Accept: application/octet-stream" \
      "$API/assets/$id" -o "$2"
  }
  log "downloading through the GitHub API (NV_GITHUB_TOKEN is set)"
else
  fetch() {
    curl -fsSL --retry 3 "https://github.com/$GITHUB_REPO/releases/download/$RELEASE_TAG/$1" -o "$2"
  }
fi

# The checksum file is uploaded after the archive, so once it is there the archive is complete.
DEADLINE=$(( $(date +%s) + WAIT_MINUTES * 60 ))
until fetch "$ARCHIVE.sha256" "$WORK/$ARCHIVE.sha256" 2>/dev/null; do
  if [ "$(date +%s)" -ge "$DEADLINE" ]; then
    fail "the core package $KEY for commit $(git rev-parse --short HEAD) was not published within $WAIT_MINUTES min." \
      "It is built by .github/workflows/core-xcframework.yml on the self-hosted Mac mini (runner labels self-hosted, macOS," \
      "notivelo-rust) for pushes to rewrite/native and main that touch crates/, Cargo.* or the notices inputs." \
      "Check: is that run green (https://github.com/$GITHUB_REPO/actions/workflows/core-xcframework.yml)? Is the runner online?" \
      "Is this commit's core on rewrite/native or main (else run the workflow by hand on this branch)? Then start this build again."
  fi
  log "core package $KEY is not published yet; waiting ${POLL_SECONDS}s (until $(date -r "$DEADLINE" +%H:%M:%S))"
  sleep "$POLL_SECONDS"
done
fetch "$ARCHIVE" "$WORK/$ARCHIVE" || fail "could not download $ARCHIVE"
(cd "$WORK" && shasum -a 256 -c "$ARCHIVE.sha256") || fail "$ARCHIVE does not match its checksum"

rm -rf target/apple/NotiveloCore
mkdir -p target/apple
tar -xzf "$WORK/$ARCHIVE" -C target/apple
CORE=target/apple/NotiveloCore
for f in Package.swift Sources/NotiveloCore/nv_core.swift nv_coreFFI.xcframework/Info.plist; do
  test -e "$CORE/$f" || fail "$CORE/$f is missing from $ARCHIVE"
done
case "${CI_PRODUCT_PLATFORM:-}" in
  iOS) ls -d "$CORE"/nv_coreFFI.xcframework/ios-arm64 >/dev/null || fail "the core has no iOS device slice" ;;
  macOS) ls -d "$CORE"/nv_coreFFI.xcframework/macos-* >/dev/null || fail "the core has no macOS slice" ;;
esac
log "core package ready: $(du -sh "$CORE" | cut -f1)"

# ---- 2. XcodeGen and the project. ----
XCODEGEN=""
if curl -fsSL --retry 3 "https://github.com/yonaskolb/XcodeGen/releases/download/$XCODEGEN_VERSION/xcodegen.zip" -o "$WORK/xcodegen.zip" \
  && echo "$XCODEGEN_SHA256  $WORK/xcodegen.zip" | shasum -a 256 -c - >/dev/null; then
  unzip -q "$WORK/xcodegen.zip" -d "$WORK"
  XCODEGEN="$WORK/xcodegen/bin/xcodegen"
elif command -v brew >/dev/null; then
  log "the pinned XcodeGen download failed; installing it with Homebrew"
  HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ANALYTICS=1 brew install xcodegen
  XCODEGEN="$(command -v xcodegen)"
else
  fail "could not get XcodeGen $XCODEGEN_VERSION"
fi

# ---- 3. The version (Xcode Cloud only; edits the throw-away clone's project.yml before generating). ----
if [ -n "${BUILD_NUMBER:-}" ]; then
  MARKETING_VERSION="1.99.$BUILD_NUMBER"
  [[ "$MARKETING_VERSION" =~ ^1\.99\.[0-9]+$ ]] || fail "prototype builds must be version 1.99.x (got $MARKETING_VERSION)"
  SPEC=apps/apple/project.yml
  grep -q '^    MARKETING_VERSION: "1.99.0"$' "$SPEC" || fail "$SPEC has no MARKETING_VERSION: \"1.99.0\" line to rewrite"
  grep -q '^    CURRENT_PROJECT_VERSION: "1"$' "$SPEC" || fail "$SPEC has no CURRENT_PROJECT_VERSION: \"1\" line to rewrite"
  sed -i.orig \
    -e "s/^    MARKETING_VERSION: \"1.99.0\"$/    MARKETING_VERSION: \"$MARKETING_VERSION\"/" \
    -e "s/^    CURRENT_PROJECT_VERSION: \"1\"$/    CURRENT_PROJECT_VERSION: \"$BUILD_NUMBER\"/" "$SPEC"
  rm -f "$SPEC.orig"
  log "version $MARKETING_VERSION ($BUILD_NUMBER)"
  # project.yml leaves DEVELOPMENT_TEAM to CI or the local Xcode account; on Xcode Cloud it is the product's team.
  if [ -n "${CI_TEAM_ID:-}" ] && ! grep -q '^    DEVELOPMENT_TEAM:' "$SPEC"; then
    awk -v team="$CI_TEAM_ID" '{ print } /^    CODE_SIGN_STYLE: Automatic$/ && !done { print "    DEVELOPMENT_TEAM: \"" team "\""; done = 1 }' \
      "$SPEC" > "$WORK/project.yml" && cat "$WORK/project.yml" > "$SPEC"
    grep -q '^    DEVELOPMENT_TEAM:' "$SPEC" || fail "could not set DEVELOPMENT_TEAM in $SPEC"
    log "team $CI_TEAM_ID"
  fi
fi

(cd apps/apple && "$XCODEGEN" generate)
test -d apps/apple/Notivelo.xcodeproj || fail "xcodegen did not create apps/apple/Notivelo.xcodeproj"
rm -rf "$WORK"
log "done"
