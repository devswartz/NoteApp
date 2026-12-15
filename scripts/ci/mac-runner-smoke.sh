#!/bin/bash
# Smoke test of the self-hosted test Mac (docs/ci/mac-runner.md). Prints what the Apple BDD suite needs; fails on a hard gap.
set -u
fail=0
sum() { [ -n "${GITHUB_STEP_SUMMARY:-}" ] && printf '%s\n' "$*" >> "$GITHUB_STEP_SUMMARY"; return 0; }
echo "== host"; sw_vers; uname -m; echo "user: $(id -un)"
echo "== xcodebuild"; xcode-select -p; xcodebuild -version || fail=1
echo "== simulators (available)"; xcrun simctl list devices available || fail=1
echo "== runtimes"; xcrun simctl list runtimes available || fail=1
echo "== GUI session (XCUITest needs a logged-in console user)"
console="$(stat -f%Su /dev/console)"; echo "console user: $console"
[ "$console" = "$(id -un)" ] || { echo "::error::the runner user is not the logged-in GUI user"; fail=1; }
echo "== sleep"; pmset -g | grep -E "^ *(sleep|displaysleep|disksleep|womp|autorestart)" || true
echo "== disk"; df -h / | tail -1
echo "== tools"; for t in node git jq xcodegen cargo rustup; do printf '%s: ' "$t"; command -v "$t" || echo "MISSING"; done
command -v jq >/dev/null || fail=1
sum "### Mac runner smoke test"
sum "- $(sw_vers -productVersion), $(uname -m)"
sum "- $(xcodebuild -version | tr '\n' ' ')"
sum "- iPad simulators: $(xcrun simctl list devices available | grep -c iPad)"
sum "- disk free: $(df -h / | awk 'NR==2{print $4}')"
[ "$fail" = 0 ] && echo "OK" || { echo "::error::the Mac is not ready (see above)"; exit 1; }
