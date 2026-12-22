#!/usr/bin/env bash
# bash scripts/ci/public-evidence-test.sh : what public-evidence.sh lets out of the PC.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
fail() { echo "FAIL: $1"; exit 1; }
mkdir -p "$t/shots" "$t/up"
printf 'png' > "$t/shots/a.png"
printf 'x' > "$t/shots/store.sqlite"
cat > "$t/shots/a.png.log" <<'T'
opened C:\Users\Jane Roe\AppData\Local\Temp\Notivelo\1\report.pdf
json "C:\\Users\\Jane Roe\\x" and /c/Users/janeroe/y and file:///C:/USERS/JANEROE/z
at JANEROE on DESK-TOP.1, not on DESK-TOPX1
typed "Hello users of the app"
T
printf '<testsuite hostname="DESK-TOP.1" name="s">' > "$t/shots/junit.xml"
printf 'loose C:\\Users\\janeroe\\q\n' > "$t/notivelo-text.log"
printf 'old' > "$t/up/stale.log"
env -u USER -u HOSTNAME USERNAME=janeroe COMPUTERNAME=DESK-TOP.1 bash "$here/public-evidence.sh" "$t/up" "$t/shots" "$t/notivelo-text.log" "$t/missing" "$t"/none-*.log
[ "$(ls "$t/up" | tr '\n' ' ')" = "a.png a.png.log junit.xml notivelo-text.log " ] || fail "files: $(ls "$t/up")"
! grep -riE 'jane|DESK-TOP\.1' "$t/up" || fail "a personal name is left"
grep -qF 'opened C:\Users\user\AppData\Local\Temp\Notivelo\1\report.pdf' "$t/up/a.png.log" || fail "the rest of the path is kept"
grep -qF 'DESK-TOPX1' "$t/up/a.png.log" || fail "the name is matched literally"
grep -qF 'typed "Hello users of the app"' "$t/up/a.png.log" || fail "ordinary text is kept"
[ "$(cat "$t/up/a.png")" = png ] || fail "pictures are copied"
echo "ok: public-evidence.sh"
