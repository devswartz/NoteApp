#!/bin/bash
# undoc.sh <pr> : move the PR's parity-gaps.md row out of the branch (docs-only commit) so it merges cleanly; row saved for the follow-up docs PR
set -e; R=devswartz/NoteApp; n=$1
b=$(gh pr view $n -R $R --json headRefName --jq .headRefName)
git fetch -q origin; mb=$(git merge-base origin/rewrite/native origin/$b)
git checkout -q --detach origin/$b
git diff $mb HEAD -- docs/parity-gaps.md | grep '^+|' | cut -c2- > /tmp/shep/rows/pr$n.txt
[ -s /tmp/shep/rows/pr$n.txt ] || { echo "no row change"; exit 1; }
git checkout -q $mb -- docs/parity-gaps.md
git commit -q -m "docs: move the parity-gaps row to a follow-up docs PR (avoids a row conflict on merge)

The row text is unchanged and lands in the follow-up docs PR; this commit changes docs only.

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
git push -q origin HEAD:refs/heads/$b && echo "pushed $(git rev-parse --short HEAD) to $b; rows saved: $(wc -l < /tmp/shep/rows/pr$n.txt)"
git merge-tree --write-tree --name-only origin/rewrite/native HEAD >/dev/null && echo "merges clean" || echo "STILL CONFLICTS"
