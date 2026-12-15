#!/bin/bash
# Per-run simulators on the self-hosted Mac: unique names so parallel or leftover runs never share a device, and nothing
# left behind.
#   bash scripts/ci/apple-sim.sh create <device type name or id> [runtime id]   prints the new UDID (name nv-<run>-<attempt>-<n>)
#   bash scripts/ci/apple-sim.sh cleanup                                       deletes this run's devices (and older nv-* leftovers)
# One runtime only (the Mac's disk is small): the default is the iOS runtime that matches the selected Xcode's simulator SDK
# (DEVELOPER_DIR; Xcode 26.3), falling back to the newest available one with a warning. Install no other runtimes.
set -euo pipefail
tag="nv-${GITHUB_RUN_ID:-0}-${GITHUB_RUN_ATTEMPT:-0}"
case "${1:-}" in
  create)
    type="${2:?device type}"
    rt="${3:-}"
    if [ -z "$rt" ]; then
      sdk="$(xcrun --sdk iphonesimulator --show-sdk-version 2>/dev/null || true)"
      rts="$(xcrun simctl list runtimes available -j)"
      rt="$(echo "$rts" | jq -r --arg v "$sdk" '[.runtimes[] | select(.platform=="iOS" and (.version == $v or (.version | startswith($v + "."))))] | last | .identifier // empty')"
      if [ -z "$rt" ]; then
        rt="$(echo "$rts" | jq -r '[.runtimes[] | select(.platform=="iOS")] | sort_by(.version | split(".") | map(tonumber)) | last | .identifier')"
        echo "::warning::no iOS $sdk simulator runtime (the one this Xcode ships); using $rt" >&2
      fi
    fi
    [ -n "$rt" ] && [ "$rt" != null ] || { echo "::error::no iOS simulator runtime for $(xcodebuild -version | head -1)" >&2; exit 1; }
    n="$(xcrun simctl list devices -j | jq --arg t "$tag" '[.devices[][] | select(.name | startswith($t))] | length')"
    xcrun simctl create "$tag-$n" "$type" "$rt"
    ;;
  cleanup)
    xcrun simctl list devices -j | jq -r --arg t "$tag" '.devices[][] | select((.name | startswith($t)) or (.name | test("^nv-[0-9]+-[0-9]+-[0-9]+$"))) | .udid' |
      while read -r u; do xcrun simctl shutdown "$u" 2>/dev/null || true; xcrun simctl delete "$u" 2>/dev/null || true; done
    # Devices of runtimes that are no longer installed take disk space and are never usable again.
    xcrun simctl delete unavailable 2>/dev/null || true
    ;;
  *) echo "usage: $0 create <type> [runtime] | cleanup" >&2; exit 2 ;;
esac
