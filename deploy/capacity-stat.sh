#!/bin/sh
# Writes a small JSON file with the host's disk and container-image sizes, for
# the admin capacity screen (the app container cannot see docker/containerd).
# Run from noteapp-update@.service after each update. Output (atomic write):
#   ${CAPACITY_STAT_FILE:-/opt/noteapp/capacity.json}
# Fields (bytes): disk_total, disk_used, images_total, images_reclaimable,
# containerd_bytes, other_bytes (= disk_used - containerd_bytes), updated_at.
# Failures leave the old file alone and never fail the update.
set -u
out="${CAPACITY_STAT_FILE:-/opt/noteapp/capacity.json}"
root="${CAPACITY_ROOT:-/}"
cdir="${CAPACITY_CONTAINERD_DIR:-/var/lib/containerd}"

num() { case "$1" in ''|*[!0-9]*) echo 0 ;; *) echo "$1" ;; esac; }

set -- $(df -B1 --output=size,used "$root" 2>/dev/null | tail -n 1)
disk_total=$(num "${1:-}"); disk_used=$(num "${2:-}")
containerd=$(num "$(du -sB1 -x "$cdir" 2>/dev/null | cut -f1)")

# `docker system df` Images row: Size and Reclaimable as human text ("12.3GB (95%)").
tobytes() { # "12.3GB" -> bytes
  echo "$1" | awk '{ s=$1; sub(/ .*/,"",s)
    m=1; if (s ~ /[kK][bB]$/) m=1e3; else if (s ~ /[mM][bB]$/) m=1e6; else if (s ~ /[gG][bB]$/) m=1e9; else if (s ~ /[tT][bB]$/) m=1e12
    sub(/[A-Za-z]+$/,"",s); printf "%.0f", s*m }'
}
img=$(docker system df --format '{{.Type}}|{{.Size}}|{{.Reclaimable}}' 2>/dev/null | grep '^Images|' | head -n 1)
images_total=$(num "$(tobytes "$(echo "$img" | cut -d'|' -f2)")")
images_reclaimable=$(num "$(tobytes "$(echo "$img" | cut -d'|' -f3)")")

other=$((disk_used - containerd)); [ "$other" -lt 0 ] && other=0
[ "$disk_total" -gt 0 ] || exit 0
tmp="$out.tmp.$$"
printf '{"disk_total":%s,"disk_used":%s,"images_total":%s,"images_reclaimable":%s,"containerd_bytes":%s,"other_bytes":%s,"updated_at":"%s"}\n' \
  "$disk_total" "$disk_used" "$images_total" "$images_reclaimable" "$containerd" "$other" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp" \
  && mv "$tmp" "$out"
exit 0
