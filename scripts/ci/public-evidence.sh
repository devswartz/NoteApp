#!/usr/bin/env bash
# Copies test evidence into a folder that may be uploaded: the repository's artifacts are public and the runners are real PCs in use.
#   public-evidence.sh <out> <file-or-folder>...
# Pictures (*.png) are copied as they are (the harness only photographs the app under test), text (*.log, *.txt, *.tsv, *.xml) with
# the account name in Users paths, this account's and this computer's names replaced. Any other file stays on the PC. Missing sources are
# skipped. <out> is emptied first, so upload only <out>: when this fails, nothing unredacted is in it.
set -euo pipefail
out="$1"; shift
rm -rf "$out"
mkdir -p "$out"

esc() { printf '%s' "$1" | sed -E 's/[][\.*^$+?(){}|#/]/\\&/g'; }
rules=(-e 's#(users[\\/]+)[^\\/"<>:|]+#\1user#Ig' -e 's/ hostname="[^"]*"//Ig')
for name in "${USERNAME:-}" "${USER:-}" "${COMPUTERNAME:-}" "${HOSTNAME:-}"; do
  # a short name (or "user" itself) would match inside ordinary words
  if [ "${#name}" -ge 4 ] && [ "${name,,}" != user ]; then rules+=(-e "s#\\b$(esc "$name")\\b#user#Ig"); fi
done

one() {
  case "${1,,}" in
    *.png) cp "$1" "$out/" ;;
    *.log|*.txt|*.tsv|*.xml) sed -E "${rules[@]}" "$1" > "$out/$(basename "$1").part" && mv "$out/$(basename "$1").part" "$out/$(basename "$1")" ;;
  esac
}
for src in "$@"; do
  src="${src//\\//}"
  if [ -d "$src" ]; then
    for f in "$src"/*; do if [ -f "$f" ]; then one "$f"; fi; done
  elif [ -f "$src" ]; then one "$src"; fi
done
