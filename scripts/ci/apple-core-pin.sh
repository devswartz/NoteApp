#!/usr/bin/env bash
# Adds the pinned SHA-256 of a published prebuilt Apple core to scripts/ci/apple-core.pin (see that file).
#   bash scripts/ci/apple-core-pin.sh [<key>]      default: the key of HEAD (scripts/ci/apple-core-key.sh)
# Reads NotiveloCore-<key>.sha256 from the apple-core-prebuilt release with gh (authenticated, works when private).
# Then commit scripts/ci/apple-core.pin. Repository: NV_CORE_REPO (default devswartz/NoteApp).
set -euo pipefail
cd "$(dirname "$0")/../.."
key="${1:-$(bash scripts/ci/apple-core-key.sh)}"
pin=scripts/ci/apple-core.pin
if grep -q "^$key " "$pin"; then echo "already pinned: $(grep "^$key " "$pin")"; exit 0; fi
sha="$(gh release download apple-core-prebuilt --repo "${NV_CORE_REPO:-devswartz/NoteApp}" -p "NotiveloCore-$key.sha256" -O - | awk '{print $1}')"
[[ "$sha" =~ ^[0-9a-f]{64}$ ]] || { echo "apple-core-pin: no valid .sha256 published for $key" >&2; exit 1; }
echo "$key $sha" >> "$pin"
echo "pinned $key $sha (now commit $pin)"
