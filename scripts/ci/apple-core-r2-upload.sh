#!/usr/bin/env bash
# Uploads a prebuilt Apple core (apple-core.yml, job `publish`) to the downloads host, so Xcode Cloud can fetch it without a
# GitHub token once the repository is private (docs/ci/self-hosted-rewrite.md, "Private flip: Xcode Cloud core fetch"):
#
#   bash scripts/ci/apple-core-r2-upload.sh <dir> <key>
#     <dir>/NotiveloCore-<key>.tar.gz and <dir>/NotiveloCore-<key>.sha256  ->  core/<key>/ in the R2 bucket
#     (public as https://downloads.notiveloapp.com/core/<key>/NotiveloCore-<key>.tar.gz and .sha256)
#
# Same bucket, credentials and upload method as scripts/publish-downloads.sh (docs/DOWNLOADS.md):
#   DOWNLOADS_S3_ENDPOINT (repo variable, https://<account id>.r2.cloudflarestorage.com), DOWNLOADS_ACCESS_KEY_ID,
#   DOWNLOADS_SECRET_ACCESS_KEY (repo secrets: an R2 token with Object Read & Write on notivelo-downloads only),
#   DOWNLOADS_BUCKET (default notivelo-downloads), DOWNLOADS_BASE_URL (default https://downloads.notiveloapp.com), DRY_RUN=1.
# Any of the three credentials missing: prints a notice and exits 0 (the upload is optional until they are set).
# The key is content-addressed (scripts/ci/apple-core-key.sh), so a re-upload writes the same bytes; the .sha256 goes last,
# so a reader that finds it finds a complete .tar.gz. Needs curl >= 7.75 (--aws-sigv4).
set -euo pipefail

dir="${1:?usage: apple-core-r2-upload.sh <dir> <key>}"
key="${2:?usage: apple-core-r2-upload.sh <dir> <key>}"
[[ "$key" =~ ^nvcore[0-9]+-[0-9a-f]+$ ]] || { echo "apple-core-r2-upload: '$key' is not a core key" >&2; exit 2; }
tar="$dir/NotiveloCore-$key.tar.gz"; sha="$dir/NotiveloCore-$key.sha256"
[ -f "$tar" ] && [ -f "$sha" ] || { echo "apple-core-r2-upload: $tar or $sha missing" >&2; exit 1; }

BUCKET="${DOWNLOADS_BUCKET:-notivelo-downloads}"
BASE="${DOWNLOADS_BASE_URL:-https://downloads.notiveloapp.com}"; BASE="${BASE%/}"

if [ -z "${DRY_RUN:-}" ] && { [ -z "${DOWNLOADS_S3_ENDPOINT:-}" ] || [ -z "${DOWNLOADS_ACCESS_KEY_ID:-}" ] || [ -z "${DOWNLOADS_SECRET_ACCESS_KEY:-}" ]; }; then
  echo "::notice::apple core $key not uploaded to the downloads host: DOWNLOADS_S3_ENDPOINT / DOWNLOADS_ACCESS_KEY_ID / DOWNLOADS_SECRET_ACCESS_KEY not set (docs/DOWNLOADS.md)"
  exit 0
fi

# The key pair as a curl config on stdin, so it never appears on a command line.
creds() { printf 'user = "%s:%s"\n' "$DOWNLOADS_ACCESS_KEY_ID" "$DOWNLOADS_SECRET_ACCESS_KEY"; }
put() { # put <file> <object key> <content type>
  if [ -n "${DRY_RUN:-}" ]; then echo "[dry run] $2 <- $1"; return; fi
  creds | curl -sS --fail-with-body --retry 3 --retry-all-errors -K - \
    --aws-sigv4 "aws:amz:auto:s3" -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
    -H "Content-Type: $3" -H "Cache-Control: public, max-age=31536000, immutable" -T "$1" "${DOWNLOADS_S3_ENDPOINT%/}/$BUCKET/$2" >/dev/null
  echo "uploaded $2"
}

put "$tar" "core/$key/NotiveloCore-$key.tar.gz" application/gzip
put "$sha" "core/$key/NotiveloCore-$key.sha256" text/plain
echo "apple core $key on the downloads host: $BASE/core/$key/NotiveloCore-$key.tar.gz"
