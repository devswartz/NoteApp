#!/bin/sh
# Writes a small JSON file with the host's disk and container-image sizes, for
# the admin capacity screen (the app container cannot see docker/containerd).
# Run by noteapp-capacity-stat.timer (every 15 minutes, outside the update lock). Output (atomic write):
#   ${CAPACITY_STAT_FILE:-/opt/noteapp/capacity.json}
# Fields (bytes): disk_total, disk_used, images_total, images_reclaimable,
# containerd_bytes (= images_total from `docker system df`; no `du` of
# /var/lib/containerd, it is slow and contends with pulls), other_bytes
# (= disk_used - containerd_bytes), updated_at.
# Failures leave the old file alone and never fail the update.
set -u
out="${CAPACITY_STAT_FILE:-/opt/noteapp/capacity.json}"
root="${CAPACITY_ROOT:-/}"

num() { case "$1" in ''|*[!0-9]*) echo 0 ;; *) echo "$1" ;; esac; }

set -- $(df -B1 --output=size,used "$root" 2>/dev/null | tail -n 1)
disk_total=$(num "${1:-}"); disk_used=$(num "${2:-}")

# `docker system df` Images row: Size and Reclaimable as human text ("12.3GB (95%)").
tobytes() { # "12.3GB" -> bytes
  echo "$1" | awk '{ s=$1; sub(/ .*/,"",s)
    m=1; if (s ~ /[kK][bB]$/) m=1e3; else if (s ~ /[mM][bB]$/) m=1e6; else if (s ~ /[gG][bB]$/) m=1e9; else if (s ~ /[tT][bB]$/) m=1e12
    sub(/[A-Za-z]+$/,"",s); printf "%.0f", s*m }'
}
img=$(docker system df --format '{{.Type}}|{{.Size}}|{{.Reclaimable}}' 2>/dev/null | grep '^Images|' | head -n 1)
images_total=$(num "$(tobytes "$(echo "$img" | cut -d'|' -f2)")")
images_reclaimable=$(num "$(tobytes "$(echo "$img" | cut -d'|' -f3)")")
containerd=$images_total
other=$((disk_used - containerd)); [ "$other" -lt 0 ] && other=0
[ "$disk_total" -gt 0 ] || exit 0
tmp="$out.tmp.$$"
printf '{"disk_total":%s,"disk_used":%s,"images_total":%s,"images_reclaimable":%s,"containerd_bytes":%s,"other_bytes":%s,"updated_at":"%s"}\n' \
  "$disk_total" "$disk_used" "$images_total" "$images_reclaimable" "$containerd" "$other" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp" \
  && mv "$tmp" "$out"
exit 0
