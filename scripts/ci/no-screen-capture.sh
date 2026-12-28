#!/usr/bin/env bash
# CI never captures a Mac's screen. The self-hosted Macs are real machines with other apps on them, and this repository's
# artifacts are public: a whole-screen picture can show anything that happens to be open. Pictures of the Mac app are drawn by
# the app itself (-NVSnapshot, apps/apple/Sources/Shared/ShotArgs.swift), which can only show its own windows.
#
#   bash scripts/ci/no-screen-capture.sh        exit 1 and a list when a workflow, a script or the Apple code would capture
#                                               the screen; exit 0 otherwise
#
# What it refuses (comment lines are skipped):
#   - the `screencapture` tool, anywhere in .github/workflows, scripts/ or apps/apple;
#   - XCUITest screen pictures in the test code the Mac compiles (apps/apple/BddTests): XCUIScreen, and .screenshot()
#     outside `#if !os(macOS)` (on a Mac an element's screenshot is that part of the SCREEN, other apps included);
#   - a Mac result bundle (mac.xcresult) left in a folder that is uploaded: it holds XCUITest's automatic screen pictures.
# Run by apple-native.yml, apple-checks.yml and bdd.yml before the Mac app or its tests start. Simulator pictures (simctl io) are not screen captures.
set -u
cd "$(dirname "$0")/../.."
bad=0
code() { grep -vE '^[^:]+:[0-9]+:[[:space:]]*(#|//)' || true; } # drops comment lines from grep -n output

hits="$(grep -rnE '(^|[^[:alnum:]_./-])screencapture([^[:alnum:]_]|$)' .github/workflows scripts apps/apple \
  --include='*.yml' --include='*.yaml' --include='*.sh' --include='*.mjs' --include='*.js' --include='*.py' --include='*.swift' 2>/dev/null \
  | grep -v '^scripts/ci/no-screen-capture.sh:' | code)"
if [ -n "$hits" ]; then echo "screencapture (captures the whole screen):"; echo "$hits"; bad=1; fi

hits="$(grep -rnE 'XCUIScreen([^[:alnum:]_]|$)' apps/apple/BddTests --include='*.swift' 2>/dev/null | code)"
if [ -n "$hits" ]; then echo "XCUIScreen in the tests the Mac compiles:"; echo "$hits"; bad=1; fi

# .screenshot() in the Mac-compiled tests must sit inside `#if !os(macOS)` … `#endif`.
for f in $(grep -rlE '\.screenshot\(\)' apps/apple/BddTests --include='*.swift' 2>/dev/null); do
  out="$(awk '
    /^[[:space:]]*#if[[:space:]]+!os\(macOS\)/ { depth++; next }
    /^[[:space:]]*#endif/ { if (depth > 0) depth--; next }
    /^[[:space:]]*\/\// { next }
    /\.screenshot\(\)/ && depth == 0 { printf "%s:%d:%s\n", FILENAME, FNR, $0 }' "$f")"
  if [ -n "$out" ]; then echo "an XCUITest screenshot the Mac would take (wrap it in #if !os(macOS)):"; echo "$out"; bad=1; fi
done

# bdd.yml uploads bdd-out/: the Mac result bundle must be removed before the upload, or left out of it (!bdd-out/*.xcresult).
if grep -q 'mac\.xcresult' .github/workflows/bdd.yml 2>/dev/null \
   && ! grep -qE 'rm -rf[^#]*mac\.xcresult' .github/workflows/bdd.yml \
   && ! grep -qE '^[[:space:]]*!bdd-out/\*\.xcresult/\*\*' .github/workflows/bdd.yml; then
  echo ".github/workflows/bdd.yml: mac.xcresult is written into the uploaded folder and never removed"; bad=1
fi

if [ "$bad" = 0 ]; then echo "no screen capture: ok"; fi
exit "$bad"
