#!/bin/bash
# Xcode Cloud post-clone script for the native Apple apps (docs/rewrite/xcode-cloud.md). Xcode Cloud runs it right after the
# clone, before it resolves packages and runs xcodebuild, for both workflows (scheme Notivelo: iOS; NotiveloMac: macOS).
#
#   1. Fetches the prebuilt NotiveloCore Swift package into target/apple/NotiveloCore. There is no Rust here: the self-hosted
#      Mac mini builds it (workflow notivelo-core.yml in the private repo devswartz/apple-artifacts; source copy in
#      ci/apple-artifacts/) and publishes it on that repo's prerelease notivelo-core under the key scripts/core-hash.sh
#      prints for this commit. Downloads go through the GitHub API with NV_GITHUB_TOKEN. If the package is not published
#      yet, this asks apple-artifacts to build it (if the token may) and waits for it (poll every NV_CORE_POLL_SECONDS, at
#      most NV_CORE_WAIT_MINUTES), then fails with what to do.
#   2. Installs XcodeGen (a pinned release binary, checked against its SHA-256; Homebrew only as a fallback) and generates
#      apps/apple/Notivelo.xcodeproj, which is not committed.
#   3. On Xcode Cloud: sets DEVELOPMENT_TEAM to CI_TEAM_ID and the version to 1.99.<CI_BUILD_NUMBER> (prototype builds are always 1.99.x, docs/rewrite/PLAN.md).
#      Xcode Cloud itself stamps CI_BUILD_NUMBER as the build number (CFBundleVersion); its starting point is the
#      "Next Build Number" in App Store Connect, which must be at least NV_MIN_BUILD_NUMBER (1000) so every build sorts above
#      the GitHub uploads (274.530 and the like). The script refuses to go on below that.
#
# Also handy on a Mac without Rust: `apps/apple/ci_scripts/ci_post_clone.sh` downloads the core for HEAD and generates the
# project (no version change outside Xcode Cloud). Locally it uses `gh auth token` if NV_GITHUB_TOKEN is not set.
#
# Environment (Xcode Cloud workflow > Environment > Environment Variables):
#   NV_GITHUB_TOKEN       REQUIRED, secret. A fine-grained token (docs/rewrite/xcode-cloud.md): Contents: Read-only on
#                         devswartz/apple-artifacts (and on devswartz/NoteApp once it is private). Optionally Actions: Read
#                         and write on apple-artifacts, so a missing package is built at once instead of at the next
#                         half-hourly scheduled run.
#   NV_CORE_DISPATCH      0 = never ask apple-artifacts to build (default 1: ask when the package is missing).
#   NV_CORE_WAIT_MINUTES  how long to wait for the package (default 45). Waiting counts against the compute hours.
#   NV_CORE_POLL_SECONDS  default 60.
#   NV_MIN_BUILD_NUMBER   default 1000.
set -euo pipefail

log() { echo "ci_post_clone: $*"; }
fail() { echo "ci_post_clone: error: $*" >&2; exit 1; }

REPO_ROOT="${CI_PRIMARY_REPOSITORY_PATH:-$(cd "$(dirname "$0")/../../.." && pwd)}"
cd "$REPO_ROOT"
test -f apps/apple/project.yml || fail "apps/apple/project.yml not found under $REPO_ROOT"

ARTIFACTS_REPO="${NV_ARTIFACTS_REPO:-devswartz/apple-artifacts}"
ARTIFACTS_WORKFLOW=notivelo-core.yml
ARTIFACTS_BRANCH="${NV_ARTIFACTS_BRANCH:-main}" # the apple-artifacts branch whose workflow file a dispatch runs
RELEASE_TAG=notivelo-core # as RELEASE_TAG in ci/apple-artifacts/.github/workflows/notivelo-core.yml
DISPATCH="${NV_CORE_DISPATCH:-1}"
REDISPATCH_SECONDS=900 # ask again every 15 min while waiting (a queued run can be replaced by a newer one)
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
ARCHIVE="$KEY.tar.xz" # xz-compressed; bsdtar on stock macOS reads it without a separate xz binary
log "core package $KEY"

# The token: required (apple-artifacts is private). Locally, fall back to the GitHub CLI's login.
TOKEN="${NV_GITHUB_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -z "${CI_XCODE_CLOUD:-}${CI_BUILD_NUMBER:-}" ] && command -v gh >/dev/null; then
  TOKEN="$(gh auth token 2>/dev/null || true)"
  [ -z "$TOKEN" ] || log "NV_GITHUB_TOKEN is not set; using the GitHub CLI's token"
fi
[ -n "$TOKEN" ] || fail "NV_GITHUB_TOKEN is not set. The core package is in the private repo" \
  "$ARTIFACTS_REPO, so this needs a fine-grained GitHub token with Contents: Read-only on it. Add it in the Xcode Cloud" \
  "workflow: Environment > Environment Variables > NV_GITHUB_TOKEN, Secret ticked (docs/rewrite/xcode-cloud.md, step 2)."
API="https://api.github.com/repos/$ARTIFACTS_REPO"

# api PATH OUT [curl args...]: GitHub API call; prints the HTTP status (000 when the network failed).
api() {
  local path="$1" out="$2" code
  shift 2
  code="$(curl -sS --retry 2 -o "$out" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
    -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" "$@" "$API$path")" || code=000
  echo "$code"
}

# A wrong or expired token, or one without access to the repo, fails now instead of after the wait.
case "$(api "" "$WORK/repo.json")" in
  200) ;;
  401) fail "NV_GITHUB_TOKEN was refused (401): it is wrong or expired. Make a new one (docs/rewrite/xcode-cloud.md, step 2)." ;;
  403|404) fail "NV_GITHUB_TOKEN cannot see $ARTIFACTS_REPO. Give the token access to that repository with" \
    "Contents: Read-only (docs/rewrite/xcode-cloud.md, step 2)." ;;
  *) log "warning: could not check $ARTIFACTS_REPO (GitHub API unreachable?); trying anyway" ;;
esac

# asset_id NAME: the id of an uploaded asset of the release; empty if it (or the release) is not there yet.
asset_id() {
  local status
  status="$(api "/releases/tags/$RELEASE_TAG" "$WORK/release.json")"
  [ "$status" = 200 ] || return 0
  if command -v jq >/dev/null; then
    jq -r --arg n "$1" '.assets[] | select(.name == $n and .state == "uploaded") | .id' "$WORK/release.json"
  else
    /usr/bin/python3 -c 'import json,sys
print("".join(str(a["id"]) for a in json.load(open(sys.argv[1]))["assets"] if a["name"] == sys.argv[2] and a["state"] == "uploaded"))' \
      "$WORK/release.json" "$1"
  fi
}

# fetch NAME DEST: download one asset of the release; fails (quietly) if it is not there (yet).
fetch() {
  local id
  id="$(asset_id "$1")" && [ -n "$id" ] || return 1
  curl -fsSL --retry 3 -H "Authorization: Bearer $TOKEN" -H "Accept: application/octet-stream" \
    "$API/releases/assets/$id" -o "$2"
}

# dispatch: ask apple-artifacts to build this commit now (workflow_dispatch; needs Actions: Read and write there). Never fatal.
SHA="$(git rev-parse HEAD)"
dispatch() {
  [ "$DISPATCH" != 0 ] || return 0
  local status
  status="$(api "/actions/workflows/$ARTIFACTS_WORKFLOW/dispatches" "$WORK/dispatch.json" -X POST \
    -d "{\"ref\":\"$ARTIFACTS_BRANCH\",\"inputs\":{\"ref\":\"xcode-cloud\",\"sha\":\"$SHA\"}}")"
  case "$status" in
    204) log "asked $ARTIFACTS_REPO to build the core for $SHA" ;;
    403|404) log "the token may not start $ARTIFACTS_WORKFLOW in $ARTIFACTS_REPO (HTTP $status; it needs Actions: Read and" \
      "write there). Waiting for its scheduled run, which builds only the heads of rewrite/native and main."
      DISPATCH=0 ;;
    *) log "could not ask $ARTIFACTS_REPO to build (HTTP $status); waiting anyway" ;;
  esac
}

# The checksum file is uploaded after the archive, so once it is there the archive is complete.
DEADLINE=$(( $(date +%s) + WAIT_MINUTES * 60 ))
NEXT_DISPATCH=0
until fetch "$ARCHIVE.sha256" "$WORK/$ARCHIVE.sha256" 2>/dev/null; do
  NOW="$(date +%s)"
  if [ "$NOW" -ge "$DEADLINE" ]; then
    fail "the core package $KEY for commit $(git rev-parse --short HEAD) was not published within $WAIT_MINUTES min." \
      "It is built on the self-hosted Mac mini by $ARTIFACTS_WORKFLOW in $ARTIFACTS_REPO (runner labels self-hosted," \
      "macOS, notivelo-rust): every 30 min for the heads of rewrite/native and main, or on request for any commit." \
      "Check: is the runner online, and is the latest run green (https://github.com/$ARTIFACTS_REPO/actions)? If this" \
      "commit is not a head of rewrite/native or main, run the workflow by hand with sha $SHA. Then start this build again."
  fi
  if [ "$NOW" -ge "$NEXT_DISPATCH" ]; then
    dispatch
    NEXT_DISPATCH=$(( NOW + REDISPATCH_SECONDS ))
  fi
  log "core package $KEY is not published yet; waiting ${POLL_SECONDS}s (until $(date -r "$DEADLINE" +%H:%M:%S))"
  sleep "$POLL_SECONDS"
done
fetch "$ARCHIVE" "$WORK/$ARCHIVE" || fail "could not download $ARCHIVE"
(cd "$WORK" && shasum -a 256 -c "$ARCHIVE.sha256") || fail "$ARCHIVE does not match its checksum"

rm -rf target/apple/NotiveloCore
mkdir -p target/apple
tar -xJf "$WORK/$ARCHIVE" -C target/apple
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
