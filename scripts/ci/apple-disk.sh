#!/bin/bash
# First step of every job on the self-hosted Macs: the build Mac's disk is small (well under 150 GB) and shared by both runners
# (`<service-user>` = notivelo-mac-build, the Mac UI runner = notivelo-mac). Fails clearly when there is less than NV_MIN_FREE_GB
# (default 20) free on the volume of the job's temp dir, and lists what usually takes the space.
#   bash scripts/ci/apple-disk.sh [min GB]
set -euo pipefail
min="${1:-${NV_MIN_FREE_GB:-20}}"
dir="${RUNNER_TEMP:-$HOME}"
free_kb="$(df -Pk "$dir" | awk 'NR==2 {print $4}')"
free_gb=$((free_kb / 1024 / 1024))
echo "free disk on $(df -P "$dir" | awk 'NR==2 {print $6}'): ${free_gb} GB (minimum ${min} GB)"
if [ "$free_gb" -lt "$min" ]; then
  echo "::error::only ${free_gb} GB free on the runner's disk (need ${min} GB). Free space on the Mac (docs/ci/self-hosted-rewrite.md, disk):"
  echo "  - cargo caches: ${RUNNER_WORKSPACE:-<work>}/../_nv-cache/*-target (safe to delete; the next build is cold)"
  echo "  - simulators: xcrun simctl delete unavailable; old runtimes: xcrun simctl runtime list / delete"
  echo "  - ~/Library/Developer/Xcode/DerivedData and Archives of the runner users"
  for d in "${RUNNER_WORKSPACE:-.}/../_nv-cache" "$HOME/Library/Developer/Xcode/DerivedData" "$HOME/Library/Developer/CoreSimulator/Devices"; do
    [ -d "$d" ] && du -sh "$d" 2>/dev/null || true
  done
  exit 1
fi
