#!/usr/bin/env bash
# Keeps GitHub Actions storage under the private Free plan's caps (docs/ci/private-flip-go-no-go.md): artifacts 500 MB,
# cache 10 GB. Run every hour by .github/workflows/actions-storage-janitor.yml; by hand:
#
#   bash scripts/ci/actions-storage-janitor.sh            # read-only: what it would delete
#   bash scripts/ci/actions-storage-janitor.sh --delete   # delete
#
# Artifacts: deletes every artifact older than KEEP_HOURS (default 6), then, while the rest is still over
# ARTIFACT_BUDGET_MB (default 400), the oldest ones older than MIN_HOURS (default 1). Never deleted:
#   - artifacts of runs still queued or in progress (a release in flight keeps its files);
#   - the Microsoft Store packages of the newest run that made them (artifact names with store-msix or store-submission),
#     for STORE_KEEP_DAYS (default 3): microsoft-store.yml downloads them by run id (docs/RELEASING.md) to upload them to
#     Partner Center. Only those artifacts are kept; the rest of that run goes like any other.
# Caches: deletes entries not used for CACHE_IDLE_DAYS (default 2), then the least recently used until the rest is under
# CACHE_BUDGET_GB (default 8).
# Needs gh with a token that may delete artifacts and caches (actions: write). Prints names and sizes only.
set -euo pipefail
REPO="${REPO:-${GITHUB_REPOSITORY:-devswartz/NoteApp}}"
KEEP_HOURS="${KEEP_HOURS:-6}"
MIN_HOURS="${MIN_HOURS:-1}"
ARTIFACT_BUDGET_MB="${ARTIFACT_BUDGET_MB:-400}"
CACHE_IDLE_DAYS="${CACHE_IDLE_DAYS:-2}"
CACHE_BUDGET_GB="${CACHE_BUDGET_GB:-8}"
STORE_KEEP_DAYS="${STORE_KEEP_DAYS:-3}"
delete=false
case "${1:-}" in --delete) delete=true ;; '') ;; *) echo "usage: $0 [--delete]" >&2; exit 2 ;; esac

ago() { date -u -d "-$1" +%Y-%m-%dT%H:%M:%SZ; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

# ---- artifacts ----
gh api --paginate "repos/$REPO/actions/artifacts?per_page=100" \
  --jq '.artifacts[] | select(.expired == false) | [.id, .size_in_bytes, .created_at, .workflow_run.id, .name] | @tsv' \
  | sort -t$'\t' -k3,3 > "$tmp/arts.tsv" # oldest first
gh api --paginate "repos/$REPO/actions/runs?status=in_progress&per_page=100" --jq '.workflow_runs[].id' > "$tmp/keep-runs"
gh api --paginate "repos/$REPO/actions/runs?status=queued&per_page=100" --jq '.workflow_runs[].id' >> "$tmp/keep-runs"
# The Store packages of the newest run that made them, while younger than STORE_KEEP_DAYS.
store_run=$(awk -F'\t' '$5 ~ /store-msix|store-submission/ {r = $4} END {print r}' "$tmp/arts.tsv")
awk -F'\t' -v r="$store_run" -v since="$(ago "$STORE_KEEP_DAYS days")" \
  '$4 == r && $5 ~ /store-msix|store-submission/ && $3 >= since {print $1}' "$tmp/arts.tsv" > "$tmp/keep-ids"

total=$(awk -F'\t' '{s += $2} END {print s + 0}' "$tmp/arts.tsv")
echo "artifacts before: $(wc -l < "$tmp/arts.tsv") live, $((total / 1000000)) MB (budget ${ARTIFACT_BUDGET_MB} MB, cap 500 MB)"
old="$(ago "$KEEP_HOURS hours")"; young="$(ago "$MIN_HOURS hours")"
budget=$((ARTIFACT_BUDGET_MB * 1000000))
n=0; freed=0; left=$total
while IFS=$'\t' read -r id size created run name; do
  grep -qx "$run" "$tmp/keep-runs" && continue
  grep -qx "$id" "$tmp/keep-ids" && continue
  if [[ "$created" < "$old" ]] || { [[ "$created" < "$young" ]] && [ "$left" -gt "$budget" ]; }; then
    echo "  delete artifact $name ($((size / 1000000)) MB, $created, run $run)"
    if ! $delete || gh api -X DELETE "repos/$REPO/actions/artifacts/$id" >/dev/null 2>&1; then
      n=$((n + 1)); freed=$((freed + size)); left=$((left - size))
    else
      echo "::warning::could not delete artifact $id ($name)"
    fi
  fi
done < "$tmp/arts.tsv"
echo "artifacts: $($delete && echo deleted || echo would delete) $n, $((freed / 1000000)) MB; $((left / 1000000)) MB left"
[ "$left" -le $((500 * 1000000)) ] || echo "::warning::artifacts still over 500 MB ($((left / 1000000)) MB): young or protected artifacts"

# ---- caches ----
gh api --paginate "repos/$REPO/actions/caches?per_page=100&sort=last_accessed_at&direction=asc" \
  --jq '.actions_caches[] | [.id, .size_in_bytes, .last_accessed_at, .key] | @tsv' > "$tmp/caches.tsv" # least recently used first
ctotal=$(awk -F'\t' '{s += $2} END {print s + 0}' "$tmp/caches.tsv")
echo "cache before: $(wc -l < "$tmp/caches.tsv") entries, $((ctotal / 1000000)) MB (budget ${CACHE_BUDGET_GB} GB, cap 10 GB)"
idle="$(ago "$CACHE_IDLE_DAYS days")"
cbudget=$((CACHE_BUDGET_GB * 1000000000))
n=0; freed=0; left=$ctotal
while IFS=$'\t' read -r id size used key; do
  if [[ "$used" < "$idle" ]] || [ "$left" -gt "$cbudget" ]; then
    echo "  delete cache $key ($((size / 1000000)) MB, last used $used)"
    if ! $delete || gh api -X DELETE "repos/$REPO/actions/caches/$id" >/dev/null 2>&1; then
      n=$((n + 1)); freed=$((freed + size)); left=$((left - size))
    else
      echo "::warning::could not delete cache $id"
    fi
  fi
done < "$tmp/caches.tsv"
echo "cache: $($delete && echo deleted || echo would delete) $n entries, $((freed / 1000000)) MB; $((left / 1000000)) MB left"
