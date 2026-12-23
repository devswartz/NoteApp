#!/usr/bin/env bash
# Checks scripts/ci/release-tag.sh with a fake gh (no network): creates the tag, accepts one already on the commit, and
# fails on a tag elsewhere or a refused creation.
#   bash scripts/ci/release-tag-test.sh
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
fails=0

# Fake gh: FAKE_REF is "<type> <sha>" of the existing tag ref (empty = 404), FAKE_PEEL the commit of an annotated one,
# FAKE_REFUSE=1 makes creating the ref fail like the 403. Creations are logged to $FAKE_LOG.
cat > "$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$*" in
  *"-X POST"*"/git/tags"*) echo tagobject ;;
  *"-X POST"*"/git/refs"*)
    [ -z "${FAKE_REFUSE:-}" ] || { echo '{"message":"Resource not accessible by integration"}'; exit 1; }
    echo "$*" >> "$FAKE_LOG" ;;
  *"/git/ref/tags/"*) [ -n "${FAKE_REF:-}" ] || { echo '{"message":"Not Found"}'; exit 1; }; echo "$FAKE_REF" ;;
  *"/git/tags/"*) echo "$FAKE_PEEL" ;;
  *) exit 2 ;;
esac
GH
chmod +x "$tmp/bin/gh"

W=$(printf 'a%.0s' $(seq 40))
O=$(printf 'b%.0s' $(seq 40))

# run <name> <expected exit> <expected tags created> [env assignments...]
run() {
  local name=$1 want=$2 created=$3 code=0 log n
  shift 3
  : > "$tmp/created"
  log=$(env PATH="$tmp/bin:$PATH" FAKE_LOG="$tmp/created" TAG=v1.2.3 SHA="$W" GITHUB_REPOSITORY=owner/repo "$@" \
    bash scripts/ci/release-tag.sh 2>&1) || code=$?
  n=$(wc -l < "$tmp/created" | tr -d ' ')
  if [ "$code" = "$want" ] && [ "$n" = "$created" ] && { [ "$want" = 0 ] || grep -qF '::error::' <<< "$log"; }; then
    echo "ok   $name"
  else
    echo "FAIL $name (exit $code, expected $want; created $n, expected $created)"
    echo "$log"
    fails=1
  fi
}

run 'no tag yet: created' 0 1
run 'lightweight tag on the commit: fine' 0 0 FAKE_REF="commit $W"
run 'annotated tag on the commit: fine' 0 0 FAKE_REF="tag tagobject" FAKE_PEEL="$W"
run 'tag on another commit: red' 1 0 FAKE_REF="tag tagobject" FAKE_PEEL="$O"
run 'creation refused (403): red' 1 0 FAKE_REFUSE=1

if [ "$fails" = 0 ]; then echo 'all release-tag checks passed'; else echo 'release-tag checks FAILED'; fi
exit "$fails"
