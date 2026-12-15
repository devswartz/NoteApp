#!/usr/bin/env bash
# Downloads the prebuilt Apple core for this checkout (key: scripts/ci/apple-core-key.sh) into target/apple/NotiveloCore,
# so a build needs no Rust toolchain. Published by .github/workflows/apple-core.yml as assets of the GitHub release
# `apple-core-prebuilt` (a prerelease, never "latest"):
#   NotiveloCore-<key>.tar.gz   the package (Package.swift, nv_coreFFI.xcframework, Sources/, Tests/, third-party-notices.json)
#   NotiveloCore-<key>.sha256   its SHA-256
#
#   bash scripts/ci/apple-core-fetch.sh [--wait SECONDS] [--check]
#     --wait N   keep looking for N seconds (every 30 s) while apple-core.yml may still be building it
#     --check    only say whether it is published (exit 0/3), download nothing
# Exit 0 = installed (or published, with --check), 3 = not published (the caller builds the core itself),
# 4 = no token, NV_CORE_REQUIRE_PIN=1 and the key is not pinned, other = error.
#
# Two sources, both checked against a SHA-256 before anything is installed:
#   - With a token (NV_CORE_TOKEN, GH_TOKEN or GITHUB_TOKEN; in Actions the job's github.token with contents: read): the
#     release assets through the GitHub API (works when the repository is private), checked against the published .sha256
#     and, when the key is listed in scripts/ci/apple-core.pin, against that too. Self-hosted runners use this path. Not
#     published there but pinned: falls back to the downloads host below.
#   - Without a token (Xcode Cloud): the public downloads host, $NV_CORE_BASE_URL/core/<key>/NotiveloCore-<key>.tar.gz
#     (default https://downloads.notiveloapp.com, uploaded by apple-core.yml via scripts/ci/apple-core-r2-upload.sh),
#     checked against the SHA-256 pinned for the key in scripts/ci/apple-core.pin (a mismatch fails hard, exit 1). A key
#     that is not pinned yet is checked against the .sha256 next to it on the host instead, with a warning: that catches a
#     broken or partial download but not a replaced file (whoever can write the bucket can write both). NV_CORE_REQUIRE_PIN=1
#     refuses an unpinned key (exit 4). The anonymous GitHub API is never used (it answers 404 once the repo is private).
# Repository: NV_CORE_REPO (default devswartz/NoteApp). Needs curl and python3 (both on GitHub's and Xcode Cloud's macOS).
set -euo pipefail
cd "$(dirname "$0")/../.."

WAIT=0; CHECK=0
while [ $# -gt 0 ]; do
  case "$1" in
    --wait) WAIT="$2"; shift 2 ;;
    --check) CHECK=1; shift ;;
    *) echo "apple-core-fetch: unknown argument $1" >&2; exit 2 ;;
  esac
done

REPO="${NV_CORE_REPO:-devswartz/NoteApp}"
TAG=apple-core-prebuilt
OUT=target/apple/NotiveloCore
KEY="$(bash scripts/ci/apple-core-key.sh)"
TOKEN="${NV_CORE_TOKEN:-${GH_TOKEN:-${GITHUB_TOKEN:-}}}"
API="https://api.github.com/repos/$REPO"
BASE="${NV_CORE_BASE_URL:-https://downloads.notiveloapp.com}"; BASE="${BASE%/}"
PIN="$(awk -v k="$KEY" '$1 == k {print $2}' scripts/ci/apple-core.pin 2>/dev/null | tail -1)"
# No Accept header here: each call sets its own (two Accept headers make GitHub answer with the first, so an asset download
# with the JSON one got the asset's metadata instead of the file).
HDR=(-H "X-GitHub-Api-Version: 2022-11-28")
[ -n "$TOKEN" ] && HDR+=(-H "Authorization: Bearer $TOKEN")
if [ -n "$TOKEN" ]; then SRC=github; else SRC=downloads; fi
echo "apple core: key $KEY (source: $SRC; pinned: ${PIN:-no})"

if [ "$SRC" = downloads ] && [ -z "$PIN" ] && [ "${NV_CORE_REQUIRE_PIN:-0}" = 1 ]; then
  echo "apple core: no GitHub token, NV_CORE_REQUIRE_PIN=1 and $KEY is not pinned in scripts/ci/apple-core.pin." >&2
  echo "apple core: add its line (bash scripts/ci/apple-core-pin.sh, or the line in apple-core.yml's publish summary) and commit it, or set NV_CORE_TOKEN." >&2
  exit 4
fi

# github: prints "<tar asset id> <sha asset id>" when both assets exist, nothing otherwise (exit 1 on an auth error).
asset_ids() {
  local json code
  json="$(mktemp)"
  code="$(curl -sS --retry 3 -o "$json" -w '%{http_code}' "${HDR[@]}" -H "Accept: application/vnd.github+json" "$API/releases/tags/$TAG" 2>/dev/null)" || code=000
  case "$code" in
    200) ;;
    404) rm -f "$json"; return 0 ;;
    401|403|429)
      if grep -qi 'rate limit' "$json"; then echo "apple core: GitHub API rate limit exceeded (HTTP $code) reading $REPO release $TAG" >&2
      else echo "apple core: GitHub answered $code for $REPO release $TAG: the token cannot read this repository (needs contents: read)" >&2; fi
      rm -f "$json"; return 1 ;;
    *) rm -f "$json"; echo "apple core: GitHub answered $code for $REPO release $TAG" >&2; return 0 ;;
  esac
  python3 -c '
import json, sys
key = sys.argv[1]
assets = {a["name"]: a["id"] for a in json.load(open(sys.argv[2])).get("assets", [])}
t, s = assets.get("NotiveloCore-%s.tar.gz" % key), assets.get("NotiveloCore-%s.sha256" % key)
if t and s: print(t, s)
' "$KEY" "$json"
  rm -f "$json"
}
# downloads: the .sha256 (the last file uploaded) is there.
on_host() { curl -fsSI --retry 3 -o /dev/null "$BASE/core/$KEY/NotiveloCore-$KEY.sha256" 2>/dev/null; }

ids=""; waited=0
while :; do
  if [ "$SRC" = github ]; then
    ids="$(asset_ids)" || exit 1
    [ -n "$ids" ] && break
    # Not on GitHub but pinned: the downloads host, checked against the pin.
    if [ -n "$PIN" ] && on_host; then SRC=downloads; echo "apple core: not in the GitHub release; using $BASE (pinned)"; break; fi
  else
    on_host && break
  fi
  if [ "$waited" -ge "$WAIT" ]; then
    echo "apple core: $KEY is not published"
    exit 3
  fi
  sleep 30; waited=$((waited + 30))
  echo "apple core: waiting for $KEY ($waited/${WAIT}s)"
done
[ "$CHECK" = 1 ] && { echo "apple core: $KEY is published ($SRC)"; exit 0; }

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
if [ "$SRC" = github ]; then
  read -r tar_id sha_id <<< "$ids"
  get() { curl -fsSL --retry 3 "${HDR[@]}" -H "Accept: application/octet-stream" "$API/releases/assets/$1" -o "$2"; }
  get "$tar_id" "$tmp/core.tar.gz"
  get "$sha_id" "$tmp/core.sha256"
  want="$(awk '{print $1}' "$tmp/core.sha256")"
  if [ -n "$PIN" ] && [ "$want" != "$PIN" ]; then
    echo "apple core: the published .sha256 of $KEY ($want) differs from the pinned one ($PIN)" >&2; exit 1
  fi
else
  curl -fsSL --retry 3 "$BASE/core/$KEY/NotiveloCore-$KEY.tar.gz" -o "$tmp/core.tar.gz"
  if [ -n "$PIN" ]; then want="$PIN"
  else
    curl -fsSL --retry 3 "$BASE/core/$KEY/NotiveloCore-$KEY.sha256" -o "$tmp/core.sha256"
    want="$(awk '{print $1}' "$tmp/core.sha256")"
    echo "warning: apple core $KEY is not pinned in scripts/ci/apple-core.pin: checked only against the .sha256 on $BASE (integrity, not authenticity). Commit its pin line." >&2
  fi
fi
if command -v shasum >/dev/null; then got="$(shasum -a 256 "$tmp/core.tar.gz" | awk '{print $1}')"; else got="$(sha256sum "$tmp/core.tar.gz" | awk '{print $1}')"; fi
[ -n "$want" ] && [ "$want" = "$got" ] || { echo "apple core: checksum mismatch for $KEY from $SRC (want $want, got $got)" >&2; exit 1; }

rm -rf "$OUT"; mkdir -p "$(dirname "$OUT")"
tar -xzf "$tmp/core.tar.gz" -C "$(dirname "$OUT")"
[ -f "$OUT/Package.swift" ] && [ -d "$OUT/nv_coreFFI.xcframework" ] && [ -f "$OUT/Sources/NotiveloCore/nv_core.swift" ] \
  || { echo "apple core: $KEY unpacked without Package.swift / nv_coreFFI.xcframework / nv_core.swift" >&2; exit 1; }
echo "$KEY" > "$OUT/.prebuilt-key"
echo "apple core: installed prebuilt $KEY into $OUT (from $SRC, sha256 checked)"
