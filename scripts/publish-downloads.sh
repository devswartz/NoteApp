#!/usr/bin/env bash
# Publishes a release's downloads to our own download host, https://downloads.notiveloapp.com (docs/DOWNLOADS.md):
# the Cloudflare R2 bucket `notivelo-downloads`, whose public custom domain is downloads.notiveloapp.com.
# Installed apps update from it and the website links to it, so it works whether or not the GitHub repo is public.
#
#   publish-downloads.sh select <version>              stdin: asset names; prints the ones worth mirroring
#   publish-downloads.sh upload <dir> <tag> [--latest]  uploads <dir>/* to releases/<tag>/; with --latest also the
#                                                      stable names under latest/ (latest.json last)
#   publish-downloads.sh check <version>               the public latest/latest.json says <version>
#
# Layout of the bucket:
#   releases/<tag>/<asset>      every mirrored file, as GitHub names it (latest.json's bundle URLs point here)
#   latest/latest.json          the updater feed (Tauri desktop, native Windows / Mac / Android); short cache
#   latest/version.json         {"version", "files": {stable name: bytes}} for the website's download page
#   latest/Notivelo-mac.dmg, Notivelo-windows-setup.exe, Notivelo-windows.msi (Tauri), Notivelo-Setup-x64.exe,
#   Notivelo-Setup-arm64.exe (native Windows), Notivelo.apk     stable names, the newest of each kind
#
# Environment for upload: DOWNLOADS_S3_ENDPOINT (https://<account id>.r2.cloudflarestorage.com), DOWNLOADS_BUCKET
# (default notivelo-downloads), DOWNLOADS_ACCESS_KEY_ID, DOWNLOADS_SECRET_ACCESS_KEY (an R2 token for that bucket),
# DOWNLOADS_BASE_URL (default https://downloads.notiveloapp.com), DRY_RUN=1 (print only).
# Needs curl >= 7.75 (--aws-sigv4) and node (for the JSON; jq isn't on every runner). The signatures (.sig) are never touched: the apps verify every download
# against the minisign key compiled into them, whatever host it comes from.
set -euo pipefail

BASE="${DOWNLOADS_BASE_URL:-https://downloads.notiveloapp.com}"
BASE="${BASE%/}"
BUCKET="${DOWNLOADS_BUCKET:-notivelo-downloads}"

# Versioned kinds: <stable name in latest/>|<regex with the version as group 1>
KINDS=(
  'Notivelo-mac.dmg|^Notivelo_([0-9.]+)_universal\.dmg$'
  'Notivelo-windows-setup.exe|^Notivelo_([0-9.]+)_x64-setup\.exe$'
  'Notivelo-windows.msi|^Notivelo_([0-9.]+)_x64_en-US\.msi$'
  'Notivelo-Setup-x64.exe|^Notivelo-Setup-([0-9.]+)-x64\.exe$'
  'Notivelo-Setup-arm64.exe|^Notivelo-Setup-([0-9.]+)-arm64\.exe$'
)
# Unversioned files, mirrored as they are (Notivelo.apk is also a stable name).
PLAIN='^(latest\.json|Notivelo\.apk|Notivelo\.app\.tar\.gz|Notivelo\.app\.tar\.gz\.sig)$'

# newest <regex> < names: the name with the highest version matching <regex>
newest() { local re="$1" n; while read -r n; do if [[ "$n" =~ $re ]]; then printf '%s %s\n' "${BASH_REMATCH[1]}" "$n"; fi; done | sort -V | tail -1 | cut -d' ' -f2; }

cmd_select() { # select <version>: from the asset names on stdin, the unversioned ones, those of <version>, and the newest of each kind
  local version="$1" names n k f
  names=$(cat)
  {
    grep -E "$PLAIN" <<<"$names" || true
    grep -F -- "$version" <<<"$names" | grep -E "[_-]${version//./\\.}[_-]" || true
    for k in "${KINDS[@]}"; do
      f=$(newest "${k#*|}" <<<"$names")
      if [ -n "$f" ]; then echo "$f"; grep -qxF "$f.sig" <<<"$names" && echo "$f.sig"; fi
    done
  } | grep -v '^$' | sort -u
}

ctype() {
  case "$1" in
    *.json) echo application/json ;; *.dmg) echo application/x-apple-diskimage ;; *.exe) echo application/vnd.microsoft.portable-executable ;;
    *.msi) echo application/x-msi ;; *.apk) echo application/vnd.android.package-archive ;; *.tar.gz) echo application/gzip ;;
    *.sig) echo text/plain ;; *) echo application/octet-stream ;;
  esac
}

# The key pair as a curl config on stdin, so it never appears on a command line.
creds() { printf 'user = "%s:%s"\n' "$DOWNLOADS_ACCESS_KEY_ID" "$DOWNLOADS_SECRET_ACCESS_KEY"; }

put() { # put <file> <key> <cache-control>
  local file="$1" key="$2" cache="$3"
  if [ -n "${DRY_RUN:-}" ]; then echo "[dry run] $key <- $file ($cache)"; return; fi
  creds | curl -sS --fail-with-body --retry 3 --retry-all-errors -K - \
    --aws-sigv4 "aws:amz:auto:s3" -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
    -H "Content-Type: $(ctype "$key")" -H "Cache-Control: $cache" -T "$file" "${DOWNLOADS_S3_ENDPOINT%/}/$BUCKET/$key" >/dev/null
  echo "uploaded $key"
}

exists() { # exists <key>: HEAD through the S3 API (not the public host, which may cache)
  [ -n "${DRY_RUN:-}" ] && return 0
  creds | curl -sS -o /dev/null --fail -I -K - \
    --aws-sigv4 "aws:amz:auto:s3" -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" "${DOWNLOADS_S3_ENDPOINT%/}/$BUCKET/$1"
}

cmd_upload() { # upload <dir> <tag> [--latest]
  local dir="$1" tag="$2" latest="${3:-}" f name k stable src manifest
  [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "tag '$tag' is not vX.Y.Z" >&2; exit 2; }
  if [ -z "${DRY_RUN:-}" ]; then
    : "${DOWNLOADS_S3_ENDPOINT:?}" "${DOWNLOADS_ACCESS_KEY_ID:?}" "${DOWNLOADS_SECRET_ACCESS_KEY:?}"
  fi
  # latest.json: bundle URLs still on GitHub (a release from before the move, carried over) are pointed at the same file
  # here. Only the address changes; the signatures stay as they are and are checked by the apps.
  if [ -f "$dir/latest.json" ]; then
    node -e '
      const fs = require("fs"), [file, base] = process.argv.slice(1), m = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const p of Object.values(m.platforms || {}))
        p.url = p.url.replace(/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//, base + "/releases/");
      fs.writeFileSync(file, JSON.stringify(m, null, 2) + "\n");' "$dir/latest.json" "$BASE"
  fi
  # 1. Every file under releases/<tag>/ (a re-run overwrites with the same bytes).
  for f in "$dir"/*; do
    [ -f "$f" ] || continue
    put "$f" "releases/$tag/$(basename "$f")" "public, max-age=86400"
  done
  # Every file latest.json names must be on the host before the feed goes out.
  if [ -f "$dir/latest.json" ]; then
    while read -r u; do
      [[ "$u" == "$BASE/releases/"* ]] || { echo "latest.json names a file outside $BASE: $u" >&2; exit 1; }
      exists "${u#"$BASE/"}" || { echo "latest.json names $u, which is not in the bucket" >&2; exit 1; }
    done < <(node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      for (const p of Object.values(m.platforms || {})) console.log(p.url)' "$dir/latest.json" | tr -d '\r' | sort -u)
  fi
  [ "$latest" = --latest ] || return 0
  # 2. Stable names under latest/, the newest of each kind among the files given.
  local names sizes=''
  names=$(cd "$dir" && ls -1)
  for k in "${KINDS[@]}"; do
    stable="${k%%|*}"
    src=$(newest "${k#*|}" <<<"$names")
    [ -n "$src" ] || continue
    put "$dir/$src" "latest/$stable" "public, max-age=300"
    sizes+="$stable=$(wc -c <"$dir/$src" | tr -d ' ')"$'\n'
  done
  if [ -f "$dir/Notivelo.apk" ]; then
    put "$dir/Notivelo.apk" latest/Notivelo.apk "public, max-age=300"
    sizes+="Notivelo.apk=$(wc -c <"$dir/Notivelo.apk" | tr -d ' ')"$'\n'
  fi
  local vj
  vj=$(mktemp)
  printf '%s' "$sizes" | node -e '
    const files = {};
    for (const l of require("fs").readFileSync(0, "utf8").split(/\r?\n/)) { const i = l.indexOf("="); if (i > 0) files[l.slice(0, i)] = Number(l.slice(i + 1)); }
    process.stdout.write(JSON.stringify({ version: process.argv[1], files }, null, 2) + "\n");' "${tag#v}" > "$vj"
  put "$vj" latest/version.json "public, max-age=60"
  rm -f "$vj"
  # 3. The updater feed last, so it never names a file that isn't there yet.
  if [ -f "$dir/latest.json" ]; then put "$dir/latest.json" latest/latest.json "public, max-age=60"; fi
}

cmd_check() { # check <version>: the public feed answers with <version> (the custom domain works end to end)
  local v
  v=$(curl -sS --fail --retry 5 --retry-all-errors --retry-delay 10 -H 'Cache-Control: no-cache' "$BASE/latest/latest.json?check=$(date +%s)" | node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(0, "utf8")).version))')
  [ "$v" = "$1" ] || { echo "$BASE/latest/latest.json says version '$v', expected '$1'" >&2; exit 1; }
  echo "$BASE/latest/latest.json is $v"
}

case "${1:-}" in
  select) shift; cmd_select "$@" ;;
  upload) shift; cmd_upload "$@" ;;
  check) shift; cmd_check "$@" ;;
  *) sed -n '2,12p' "$0" >&2; exit 2 ;;
esac
