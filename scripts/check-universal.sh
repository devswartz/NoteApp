#!/usr/bin/env bash
# Fails unless the Mac app's executable has both the arm64 and the x86_64 slice (Intel Macs keep getting updates).
#   bash scripts/check-universal.sh <Notivelo.app>      (apple-native.yml: the Debug build, the archive and the exported .pkg)
set -euo pipefail
APP="$1"
BIN="$APP/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Contents/Info.plist")"
INFO="$(lipo -info "$BIN")"
echo "lipo -info: $INFO"
ARCHS="$(lipo -archs "$BIN")"
for a in arm64 x86_64; do
  case " $ARCHS " in
    *" $a "*) ;;
    *) echo "::error::the Mac app is not universal: no $a slice in $BIN ($ARCHS)"; exit 1 ;;
  esac
done
echo "::notice::Mac app is universal: $ARCHS"
