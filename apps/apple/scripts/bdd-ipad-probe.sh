#!/usr/bin/env bash
# For bdd.yml, job apple-ipad, before the 15-minute build: can this Mac's iPad simulator launch an app at all?
# On the Intel Mac the GPU driver crashes compiling the iOS 26.3 system shaders (MTLCompilerService), so SpringBoard cannot
# launch apps and no XCUITest ever starts (scripts/ci/apple-scroll-test.sh has the probe of 2026-12-22). The BDD job then
# built for 15 minutes and waited 85 more for a test runner that never came. This asks the simulator to launch Settings:
#   bash apps/apple/scripts/bdd-ipad-probe.sh <udid> <stamp file, touched before the simulator booted>
# Exit 0: go on (Settings launched, or it is not the known fault: the start watchdog of bdd-limit.sh decides later).
# Exit 1: the known fault. $BDD_OUT/ipad/setup-failed.txt says so, and the summary reports "setup failed", never a pass:
#         only on x86_64, with Settings not launching in two tries and new shader compiler crash reports since the stamp.
set -uo pipefail
udid="${1:?udid}"; stamp="${2:?stamp file}"

# macOS has no `timeout`; a wedged simulator has kept `simctl` from returning for 90 minutes (run 51193272255).
limit() {
  perl -e '$t = shift; $p = fork; die "fork: $!" unless defined $p; if (!$p) { exec @ARGV; exit 127 }
    $SIG{ALRM} = sub { kill 9, $p; waitpid $p, 0; exit 124 }; alarm $t; waitpid $p, 0; exit($? ? (($? >> 8) || 128) : 0)' "$@"
}
reports() { find "$HOME/Library/Logs/DiagnosticReports" -name '*MTLCompilerService*.ips' -newer "$stamp" 2>/dev/null | wc -l | tr -d ' '; }

launched=0
for try in 1 2; do
  if out="$(limit 120 xcrun simctl launch "$udid" com.apple.Preferences 2>&1)"; then launched=1; break; fi
  echo "probe, try $try: Settings did not launch: $(echo "$out" | tail -n 1 | cut -c1-200)"
  sleep 20
done
sleep 5
n="$(reports)"
# A launch that "succeeded" is only believed when the app is still there a moment later.
alive=0
if [ "$launched" = 1 ] && limit 60 xcrun simctl spawn "$udid" launchctl list 2>/dev/null | grep -q "com.apple.Preferences"; then alive=1; fi
limit 60 xcrun simctl terminate "$udid" com.apple.Preferences > /dev/null 2>&1 || true
echo "probe: Settings launched=$launched, still running=$alive, new shader compiler crash reports=$n, host $(uname -m)"

if [ "$alive" = 0 ] && [ "$n" -gt 0 ] && [ "$(uname -m)" = x86_64 ]; then
  msg="the iPad scenarios did NOT run: this Intel Mac's GPU driver crashes compiling the iPad simulator's system shaders (MTLCompilerService, $n new crash reports), so the simulator cannot launch an app (known infrastructure fault; not a pass)"
  mkdir -p "${BDD_OUT:-bdd-out}/ipad"
  echo "$msg" > "${BDD_OUT:-bdd-out}/ipad/setup-failed.txt"
  echo "::error title=iPad BDD scenarios did NOT run (known infrastructure fault)::$msg"
  exit 1
fi
[ "$alive" = 1 ] || echo "::warning::iPad probe: Settings did not launch, but not with the known shader compiler fault: going on (a test must start within the start limit)"
exit 0
