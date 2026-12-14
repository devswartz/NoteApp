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
# Exit 0 = installed (or published, with --check), 3 = not published (the caller builds the core itself), other = error.
#
# Auth works for a private repository: the GitHub API with a token from NV_CORE_TOKEN, GH_TOKEN or GITHUB_TOKEN
# (in Actions: the job's GITHUB_TOKEN, contents: read; in Xcode Cloud: the secret environment variable NV_CORE_TOKEN,
# a fine-grained token with Contents read-only on this repository). Without a token it tries anonymously (public repo).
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
# No Accept header here: each call sets its own (two Accept headers make GitHub answer with the first, so an asset download
# with the JSON one got the asset's metadata instead of the file).
HDR=(-H "X-GitHub-Api-Version: 2022-11-28")
[ -n "$TOKEN" ] && HDR+=(-H "Authorization: Bearer $TOKEN")
echo "apple core: key $KEY ($REPO release $TAG)"

# Prints "<tar asset id> <sha asset id>" when both assets exist, nothing otherwise.
asset_ids() {
  local json
  json="$(curl -fsS --retry 3 "${HDR[@]}" -H "Accept: application/vnd.github+json" "$API/releases/tags/$TAG" 2>/dev/null)" || return 0
  printf '%s' "$json" | python3 -c '
import json, sys
key = sys.argv[1]
assets = {a["name"]: a["id"] for a in json.load(sys.stdin).get("assets", [])}
t, s = assets.get("NotiveloCore-%s.tar.gz" % key), assets.get("NotiveloCore-%s.sha256" % key)
if t and s: print(t, s)
' "$KEY"
}

ids=""; waited=0
while :; do
  ids="$(asset_ids)"
  [ -n "$ids" ] && break
  if [ "$waited" -ge "$WAIT" ]; then
    echo "apple core: $KEY is not published"
    exit 3
  fi
  sleep 30; waited=$((waited + 30))
  echo "apple core: waiting for $KEY ($waited/${WAIT}s)"
done
[ "$CHECK" = 1 ] && { echo "apple core: $KEY is published"; exit 0; }

read -r tar_id sha_id <<< "$ids"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
get() { curl -fsSL --retry 3 "${HDR[@]}" -H "Accept: application/octet-stream" "$API/releases/assets/$1" -o "$2"; }
get "$tar_id" "$tmp/core.tar.gz"
get "$sha_id" "$tmp/core.sha256"
want="$(awk '{print $1}' "$tmp/core.sha256")"
if command -v shasum >/dev/null; then got="$(shasum -a 256 "$tmp/core.tar.gz" | awk '{print $1}')"; else got="$(sha256sum "$tmp/core.tar.gz" | awk '{print $1}')"; fi
[ -n "$want" ] && [ "$want" = "$got" ] || { echo "apple core: checksum mismatch for $KEY (want $want, got $got)" >&2; exit 1; }

rm -rf "$OUT"; mkdir -p "$(dirname "$OUT")"
tar -xzf "$tmp/core.tar.gz" -C "$(dirname "$OUT")"
[ -f "$OUT/Package.swift" ] && [ -d "$OUT/nv_coreFFI.xcframework" ] && [ -f "$OUT/Sources/NotiveloCore/nv_core.swift" ] \
  || { echo "apple core: $KEY unpacked without Package.swift / nv_coreFFI.xcframework / nv_core.swift" >&2; exit 1; }
echo "$KEY" > "$OUT/.prebuilt-key"
echo "apple core: installed prebuilt $KEY into $OUT"
