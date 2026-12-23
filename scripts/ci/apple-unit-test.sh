#!/usr/bin/env bash
# The Swift unit tests (apps/apple/UnitTests) as a macOS bundle (target NotiveloMacUnitTests): compiled and run on the build
# Mac itself, no simulator (on the Intel Mac a simulator boot takes many minutes and can fail before any test runs). Run by
# job `apple` of .github/workflows/apple-native.yml after XcodeGen, on every build and before a TestFlight upload.
#   bash scripts/ci/apple-unit-test.sh <derived data dir>
# Fails when the build fails, a test fails, or no test ran.
set -uo pipefail
DD="${1:?derived data dir}"
cd "$(dirname "$0")/../../apps/apple" || exit 1
mkdir -p "$DD"

if ! xcodebuild build-for-testing -project Notivelo.xcodeproj -scheme NotiveloMacUnitTests -configuration Debug \
     -destination 'platform=macOS' -derivedDataPath "$DD" CODE_SIGNING_ALLOWED=NO >"$DD/build.log" 2>&1; then
  grep -E "error:" "$DD/build.log" | sort -u | head -n 80
  tail -n 30 "$DD/build.log"
  echo "::error::the Swift unit tests did not build"
  exit 1
fi

# xctest itself runs the bundle (there is no app host). Bounded: a hung test must not hold the only Mac.
BUNDLE="$DD/Build/Products/Debug/NotiveloMacUnitTests.xctest"
perl -e 'alarm shift; exec @ARGV; exit 127' 600 xcrun xctest "$BUNDLE" >"$DD/test.log" 2>&1
rc=$?
grep -E "error:|Test Case .*(failed|skipped)|Executed [0-9]+ test" "$DD/test.log" | head -n 80
if [ "$rc" != 0 ]; then
  tail -n 60 "$DD/test.log"
  echo "::error::Swift unit tests failed (exit $rc)"
  exit 1
fi
if ! grep -qE "Executed [1-9][0-9]* tests?" "$DD/test.log"; then
  tail -n 40 "$DD/test.log"
  echo "::error::no Swift unit test ran"
  exit 1
fi
summary="Swift unit tests passed: $(grep -E "Executed [1-9][0-9]* tests?" "$DD/test.log" | tail -n 1 | sed 's/^[[:space:]]*//')"
echo "$summary"
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "- $summary" >>"$GITHUB_STEP_SUMMARY"
