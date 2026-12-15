#!/bin/bash
# Per-run simulators on the self-hosted Mac: unique names so parallel or leftover runs never share a device, and nothing
# left behind.
#   bash scripts/ci/apple-sim.sh create <device type name or id> [runtime id]   prints the new UDID (name nv-<run>-<attempt>-<n>)
#   bash scripts/ci/apple-sim.sh cleanup                                       deletes this run's devices (and older nv-* leftovers)
# The runtime defaults to the newest available iOS runtime of the selected Xcode (DEVELOPER_DIR).
set -euo pipefail
tag="nv-${GITHUB_RUN_ID:-0}-${GITHUB_RUN_ATTEMPT:-0}"
case "${1:-}" in
  create)
    type="${2:?device type}"
    rt="${3:-$(xcrun simctl list runtimes available -j | jq -r '[.runtimes[] | select(.platform=="iOS")] | sort_by(.version | split(".") | map(tonumber)) | last | .identifier')}"
    [ -n "$rt" ] && [ "$rt" != null ] || { echo "::error::no iOS simulator runtime for $(xcodebuild -version | head -1)" >&2; exit 1; }
    n="$(xcrun simctl list devices -j | jq --arg t "$tag" '[.devices[][] | select(.name | startswith($t))] | length')"
    xcrun simctl create "$tag-$n" "$type" "$rt"
    ;;
  cleanup)
    xcrun simctl list devices -j | jq -r --arg t "$tag" '.devices[][] | select((.name | startswith($t)) or (.name | test("^nv-[0-9]+-[0-9]+-[0-9]+$"))) | .udid' |
      while read -r u; do xcrun simctl shutdown "$u" 2>/dev/null || true; xcrun simctl delete "$u" 2>/dev/null || true; done
    ;;
  *) echo "usage: $0 create <type> [runtime] | cleanup" >&2; exit 2 ;;
esac
