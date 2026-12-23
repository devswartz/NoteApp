#!/usr/bin/env bash
# The verdicts of apple-scroll-test.sh, with stand-ins for xcodebuild, simctl (xcrun), jq and the Mac's tools: no Mac or
# simulator needed. A leg must not pass unless a test ran.   bash scripts/ci/apple-scroll-test-test.sh
set -uo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)/apple-scroll-test.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/repo/scripts/ci" "$T/bin" "$T/dd/Build/Products"
cp "$SRC" "$T/repo/scripts/ci/"   # outside this checkout, so its head commit's [only ...] plays no part
: > "$T/dd/Build/Products/x_iphonesimulator.xctestrun"
mkdir -p "$T/repo/apps/apple/UITests"; : > "$T/repo/apps/apple/UITests/ScrollTests.swift"   # for [only ScrollTests]

stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" > "$T/bin/$1"; chmod +x "$T/bin/$1"; }
stub xcrun 'exit 0'
# Every jq question: a device id, its name, or (".state") Booted.
stub jq 'cat >/dev/null; case "$*" in *.state*) echo Booted ;; *) echo stub ;; esac'
stub git 'echo "${FAKE_MESSAGE:-a commit}"'
stub sysctl 'case "$*" in *ncpu*) echo 4 ;; *) echo "{ 1.00 1.00 1.00 }" ;; esac'
stub uname 'echo "${FAKE_ARCH:-x86_64}"'
stub sleep 'exec /bin/sleep 0.05'
# Prints the case's test output, optionally leaves a shader compiler crash report, exits as told.
stub xcodebuild 'printf "%s\n" "Testing started" "${FAKE_OUTPUT:-}"
if [ -n "${FAKE_CRASH:-}" ]; then /bin/sleep 1; : > "$HOME/Library/Logs/DiagnosticReports/MTLCompilerService-x.ips"; fi
exit "${FAKE_EXIT:-0}"'

PASSED="Test Case '-[NotiveloUITests.ScrollTests testA]' passed (1.0 seconds)."
PASSED_NEW="Test case 'ScrollTests.testA()' passed on 'iPad' (1.0 seconds)"
failures=0
# check <name> <expected exit> <expected text> <leg> [VAR=value ...]
check() {
  local name="$1" want="$2" text="$3" leg="$4" got out; shift 4
  rm -rf "$T/home"; mkdir -p "$T/home/Library/Logs/DiagnosticReports"
  out="$(env -u GITHUB_STEP_SUMMARY PATH="$T/bin:$PATH" HOME="$T/home" NV_SCROLL_LIMIT=100000 NV_SCROLL_START_LIMIT=100000 "$@" \
    bash "$T/repo/scripts/ci/apple-scroll-test.sh" "$T/dd" "$T/out" "$leg" 2>&1)"
  got=$?
  if [ "$got" = "$want" ] && grep -qF -- "$text" <<<"$out"; then echo "ok   $name"; return; fi
  echo "FAIL $name: exit $got (expected $want), expected text: $text"; tail -n 20 <<<"$out"; failures=$((failures + 1))
}

check "iPad: tests passed"                  0 "UI tests ok on the ipad"  ipad FAKE_OUTPUT="$PASSED"
check "iPad: tests passed (Xcode 15 form)"  0 "UI tests ok on the ipad"  ipad FAKE_OUTPUT="$PASSED_NEW"
check "iPad: success without any test"      1 "no test ran on the ipad"  ipad FAKE_OUTPUT="** TEST EXECUTE SUCCEEDED **"
check "iPad: every test skipped"            1 "no test ran on the ipad"  ipad FAKE_OUTPUT="Test Case '-[NotiveloUITests.ScrollTests testA]' skipped (0.0 seconds)."
check "iPad: shader compiler fault"         1 "UI tests did NOT run"     ipad FAKE_EXIT=65 FAKE_CRASH=1
check "iPad: a UI test failed"              1 "a UI test failed"         ipad FAKE_EXIT=65
check "iPhone: tests passed"                0 "UI tests ok on the iphone" iphone FAKE_OUTPUT="$PASSED"
check "iPhone: success without any test"    1 "no test ran on the iphone" iphone
check "[only] skips the iPad, and says so"  0 "SKIPPED (not passed)"     ipad FAKE_MESSAGE="x [only ScrollTests]" FAKE_OUTPUT="$PASSED"

[ "$failures" = 0 ] || { echo "$failures case(s) failed"; exit 1; }
