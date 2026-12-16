#!/usr/bin/env bash
# Puts Selawik (Microsoft's open, Segoe UI metric-compatible font, SIL OFL 1.1) into apps/linux/Notivelo.Linux/Fonts/, where the build copies it
# next to the app and Linux/Fonts.cs registers it. Not kept in git. Pinned release + checksum of the zip.
set -euo pipefail
cd "$(dirname "$0")/Notivelo.Linux"
URL=https://github.com/microsoft/Selawik/releases/download/1.01/Selawik_Release.zip
mkdir -p Fonts
if ls Fonts/*.ttf >/dev/null 2>&1; then echo "fonts present"; ls Fonts; exit 0; fi
tmp=$(mktemp -d)
curl -fsSL -o "$tmp/s.zip" "$URL"
sha256sum "$tmp/s.zip"
unzip -q -o "$tmp/s.zip" -d "$tmp/x"
find "$tmp/x" -iname '*.ttf' -exec cp {} Fonts/ \;
find "$tmp/x" -iname '*license*' -exec cp {} Fonts/SELAWIK-LICENSE.txt \; 2>/dev/null || true
rm -rf "$tmp"
ls -l Fonts
