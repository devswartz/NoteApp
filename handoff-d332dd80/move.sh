#!/bin/bash
# move.sh <pr> <own source path> <anchor source path>: merge rewrite/native into the PR branch and put the PR's unit-test source line after <anchor>
R=devswartz/NoteApp; n=$1; own=$2; anchor=$3
b=$(gh pr view $n -R $R --json headRefName --jq .headRefName); git fetch -q origin
git checkout -q --detach origin/$b; git merge -q --no-commit origin/rewrite/native >/dev/null 2>&1
u=$(git diff --name-only --diff-filter=U | grep -v '^apps/apple/project.yml$')
[ -n "$u" ] && { echo "UNRESOLVED $u"; git merge --abort; exit 1; }
git checkout -q origin/rewrite/native -- apps/apple/project.yml
grep -q "path: $own\$" apps/apple/project.yml && { echo "own line already in base?"; exit 1; }
python - "$own" "$anchor" <<'PY'
import sys,io
own,anchor=sys.argv[1],sys.argv[2]; p='apps/apple/project.yml'
s=io.open(p,encoding='utf-8',newline='').read(); nl='\r\n' if '\r\n' in s else '\n'
a='      - path: '+anchor+nl; assert s.count(a)==1, s.count(a)
io.open(p,'w',encoding='utf-8',newline='').write(s.replace(a,a+'      - path: '+own+nl))
PY
[ $? = 0 ] || exit 1
git add apps/apple/project.yml
git commit -q -m "Merge rewrite/native into the PR branch; the unit-test source line moves in project.yml

The line for $own now sits after $anchor, so PRs that add a test source no longer collide on the same line.

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>" || exit 1
[ -n "$(git diff origin/rewrite/native HEAD -- apps/apple/project.yml | grep '^[-+] ' | grep -v "$own")" ] && { echo "unexpected project.yml diff"; exit 1; }
git push -q origin HEAD:refs/heads/$b || exit 1
echo "#$n pushed $(git rev-parse --short HEAD) $b"
gh workflow run apple-native.yml -R $R --ref $b -f testflight=false -f run_ui_tests=false >/dev/null && echo " apple dispatched"
f=$(git diff --name-only origin/rewrite/native HEAD)
grep -q '^apps/android-native/.*\.kts\?$' <<<"$f" && gh workflow run android-native.yml -R $R --ref $b -f run_ui_tests=false >/dev/null && echo " android dispatched"
grep -q '^apps/windows/.*\.\(cs\|xaml\)$' <<<"$f" && gh workflow run windows.yml -R $R --ref $b >/dev/null && echo " windows dispatched"
exit 0
