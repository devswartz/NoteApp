#!/usr/bin/env bash
# Flip day (docs/ci/private-flip-go-no-go.md, go/no-go step 8): bring Actions storage under the private Free plan's caps
# (artifacts 500 MB, cache 10 GB) after the self-hosted branches are merged.
#
#   bash scripts/ci/flip-day-cleanup.sh                     # read-only: totals, biggest artifact names, cache size
#   bash scripts/ci/flip-day-cleanup.sh --delete-artifacts  # delete every live artifact older than KEEP_HOURS (default 24)
#   bash scripts/ci/flip-day-cleanup.sh --delete-caches     # delete every Actions cache entry (they rebuild on the next run)
#
# Never touches artifacts of runs that are still queued or in progress (a release in flight keeps its files).
# Needs gh with a token that may delete artifacts/caches on the repo (repo scope / actions:write). Prints names and sizes only.
set -euo pipefail
REPO="${REPO:-devswartz/NoteApp}"
KEEP_HOURS="${KEEP_HOURS:-24}"
mode="${1:-report}"

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
gh api --paginate "repos/$REPO/actions/artifacts?per_page=100" \
  --jq '.artifacts[] | select(.expired == false) | [.id, .size_in_bytes, .created_at, .workflow_run.id, .name] | @tsv' > "$tmp/arts.tsv"
total_mb="$(awk -F'\t' '{s += $2} END {printf "%.0f", s / 1e6}' "$tmp/arts.tsv")"
echo "artifacts: $(wc -l < "$tmp/arts.tsv") live, ${total_mb} MB (private Free cap: 500 MB)"
echo "biggest by name:"
awk -F'\t' '{s[$5] += $2; n[$5]++} END {for (k in s) printf "  %7.0f MB  %4d  %s\n", s[k] / 1e6, n[k], k}' "$tmp/arts.tsv" | sort -rn | head -n 10
gh api "repos/$REPO/actions/cache/usage" \
  --jq '"cache: \(.active_caches_size_in_bytes / 1e9 * 100 | floor / 100) GB in \(.active_caches_count) entries (cap: 10 GB)"'

case "$mode" in
  report) exit 0 ;;
  --delete-artifacts)
    # Runs still going: their artifacts stay.
    gh api --paginate "repos/$REPO/actions/runs?status=in_progress&per_page=100" --jq '.workflow_runs[].id' > "$tmp/live"
    gh api --paginate "repos/$REPO/actions/runs?status=queued&per_page=100" --jq '.workflow_runs[].id' >> "$tmp/live"
    cutoff="$(date -u -d "-$KEEP_HOURS hours" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-"$KEEP_HOURS"H +%Y-%m-%dT%H:%M:%SZ)"
    n=0; freed=0
    while IFS=$'\t' read -r id size created run name; do
      [[ "$created" < "$cutoff" ]] || continue
      grep -qx "$run" "$tmp/live" && continue
      if gh api -X DELETE "repos/$REPO/actions/artifacts/$id" >/dev/null 2>&1; then
        n=$((n + 1)); freed=$((freed + size))
      else
        echo "::warning::could not delete artifact $id ($name)"
      fi
    done < "$tmp/arts.tsv"
    echo "deleted $n artifacts older than $KEEP_HOURS h, $((freed / 1000000)) MB; re-run without arguments to read the new total"
    ;;
  --delete-caches)
    n=0
    while read -r id; do
      gh api -X DELETE "repos/$REPO/actions/caches/$id" >/dev/null 2>&1 && n=$((n + 1))
    done < <(gh api --paginate "repos/$REPO/actions/caches?per_page=100" --jq '.actions_caches[].id')
    echo "deleted $n cache entries"
    ;;
  *) echo "usage: $0 [--delete-artifacts | --delete-caches]" >&2; exit 2 ;;
esac
