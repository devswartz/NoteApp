# Handoff report from worker d332dd80 (2026-12-26)

Status: blocked (time cap). This is the final report, verbatim.

## Summary

Handoff at the time cap. 25 PRs were squash-merged earlier (list below); the 11-PR Apple batch is built but not merged, because its Apple run only just started and its Android run is still queued. Nothing from the batch has been merged. Both runs are left going, and my watchers are stopped.

**Merged by me (PR → squash commit on rewrite/native)**
#579 5959813e, #594 a7465a0b, #588 0b31b344, #596 2fd50aff, #587 19af49c5, #586 c5e6382f, #595 63d6d200, #567 695ef7f4, #569 18318bde, #578 1c82e6c3, #583 cd609028, #564 d290f06d, #584 2e0758c9, #581 56d2fdb7, #566 21edda7e, #574 6c56930b, #593 c35029b9, #570 bcf788aa, #602 24a68370, #597 ff6d6287, #590 190fbe47, #600 042c38b3, #608 20dc79c6, #573 549b8c35, #611 71cbd649.

**TestFlight (all three succeeded, iOS and Mac listed VALID)**
- Run 51772982258: 1.99.847, build 435.847, at 617e9e06.
- Run 51898059667: 1.99.917, build 435.917, at 2e0758c9.
- Run 51934642615: 1.99.934, build 436.934, at 8da653c3 (has my first 23 merges; not #573, #611).

**Batch branches**
- batch/apple-2026-12-26 at b9c8d9d2 = rewrite/native 71cbd649 + the 11 PR heads, one merge commit each, all clean. Leave it untouched.
- batch/android-2026-12-26 at 1da89d30 = b9c8d9d2 + #626's android-native.yml heap change + merges of the base up to df13c4b5 (has #624, #625, #626, #628, #632). docs/parity-gaps.md there was taken from the base; app code is otherwise batch + base.
- rewrite/native is at df13c4b5.

**Runs**
- Apple 51952267125 on b9c8d9d2: in progress.
- Android 51961102791 on 1da89d30: queued. This is the batch's Android result.
- Windows 51952273881 on b9c8d9d2: success.
- Android 51952270346 on b9c8d9d2: failed twice with Kotlin compiler OutOfMemoryError at the 1g heap (not code).

**The 11 PRs in merge order (current head = head to merge)**
1. #557 casa/399e7d14-gap14-bulk-promote 76d6b0db
2. #571 casa/0cb50fdf-gap53-invite-teams-notebooks d908c63a
3. #572 casa/0cb50fdf-gap52-request-access 18ab2c49
4. #589 casa/9c781cb8-gap36-paste-other-account 85e833e2
5. #591 casa/99a6b51f-gap23-favourites-per-device 687b31ce
6. #592 casa/99a6b51f-gap22-recent-visited 040eae13
7. #610 fix/tab-subtask-skips-hidden-native bca9077f
8. #617 casa/dbf49a1c-win-settings-shortcuts 495f1780
9. #618 casa/dbf49a1c-gap15-linger-apple fcae38ca
10. #620 casa/dbf49a1c-win-rename-in-place 40b3c169
11. #621 casa/dbf49a1c-gap28-mac-title 07dbd6f1

Only #557 moved after the Apple batch was built: 9dfaf316 → 76d6b0db, a docs-only commit that takes its row 14 out of docs/parity-gaps.md (it collided with #632's row 15). The builds still count because `git diff 9dfaf316 76d6b0db` touches only docs. #592 (now 040eae13, with #591's head merged in) and #610 (now bca9077f, project.yml line moved two lines) were changed before the batch was built, so the batch contains exactly those heads.

**Before merging**
- I did not re-check `gh pr checks` after the last pushes. #557, #589, #592 and #610 had checks pending or newly triggered; confirm all 11 are done with no failure.
- Confirm each head still equals the list above.

**Semantic-clash checks**
- The Android run on 1da89d30 is the compile check of the batch against #624 and #625.
- The one risk I found: #625 calls `actions.pages.toggleFavourite(id)` and `moveFavourite(id, target, false)` in the Android tree drag, and #591 changes favourites to one list per device and reworks `moveFavourite` in PagesController.kt / Favourites.kt. #592 and #625 both touch SidebarGroups.kt. If Android is red there, look at #591/#592 first.
- #557, #589 and #610 all touch TaskModelOps.kt / TaskModel.swift; they compiled together on Windows, and Apple and Android will show the rest.
- If the batch is red: find the culprit, drop it, rebuild without it.

**Merge mechanics**
- After #591 squash-merges, #592 will conflict with the base. Merge rewrite/native into #592 and resolve to #592's side; the resulting diff against the new base must equal what `git diff 5a2ed9d7 bead1d96` shows on the batch branch.
- After each merge, re-test the remaining heads with `git merge-tree --write-tree origin/rewrite/native origin/<head>`.
- A parity-gaps row conflict is solved with handoff-d332dd80/undoc.sh <pr> (docs-only commit; the row goes to #623).
- After the last merge, dispatch one Android build on rewrite/native: `gh workflow run android-native.yml --ref rewrite/native -f run_ui_tests=false`.
- Out-of-memory stop rule (yours): if Android still runs out of memory at 2g, stop and report the `free -m` numbers from the log. Do not merge on Apple + Windows alone.

**Docs PR #623 (casa/d332dd80-parity-rows, 9e2015ad, now CONFLICTING)**
1. Merge rewrite/native into it first (#632 changed rows 8, 15, 39, 43, beside its rows 42 and 44). Keep each gap's own row.
2. After the batch merges, add rows 14 (#557), 53 (#571) and 36 (#589) from handoff-d332dd80/rows/pr557.txt, pr571.txt, pr589.txt with `python handoff-d332dd80/rows.py <files>`. Check each State cell first: these are the PR authors' rows.
3. Add dbf49a1c's rows: gap 15 Apple done (#618); gap 28 Mac task title done (#621), noting that with text selected in the title Cmd+K still opens the link editor; P4 "Windows renames in a dialog" fixed (#620); P4 "Windows Settings still has no shortcuts section" done (#617).
4. Refresh the State column for every gap whose PRs are now all merged. Rows 52 (#572), 23 (#591) and 22 (#592) arrive with their own PRs; check them against the base afterwards.
5. Merge #623 on green checks (docs only, no builds needed).

**Other PRs open and not mine**
#612, #629, #630.

## Files changed

- handoff-d332dd80/ (rows/pr557.txt, rows/pr571.txt, rows/pr589.txt, batch1.txt, undoc.sh, rows.py, move.sh, and this HANDOFF.md) on branch casa/d332dd80-pr-shepherd-merge-green, pushed; working files, not for merging.
- PR branches changed this session (pushed): #557 (base merge, PlaceTo.workspace_id in crates/nv-core/src/task_model.rs, docs row moved out), #571 (docs row), #573 (SearchPalette.cs merge), #589 (TaskModelOps.kt, TaskModelRules.cs, TaskModelRulesTests.cs, TaskModel.swift merges), #591 (PhoneFavourites.kt, PhoneFavouritesTest.kt), #592 (merge of #591's head), #610 (apps/apple/project.yml line move).
- New branches: batch/apple-2026-12-26 (b9c8d9d2), batch/android-2026-12-26 (1da89d30), casa/d332dd80-parity-rows (PR #623).

## Tests

No local builds or tests were run; everything rests on CI. The 25 merged PRs each had PR checks complete with no failure, plus green Apple, Android and Windows builds as required, on the head or on a commit differing only in docs. Batch: Windows 51952273881 success; Android 51952270346 failed twice (Kotlin compiler out of memory at 1g); Android 51961102791 (2g, batch + newest base) queued; Apple 51952267125 in progress.

## Notes

**Traps**
- android-native.yml cancels an in-progress run on the same branch when a new one is dispatched (it cancelled my 51958931356). Don't dispatch a second Android run on batch/android-2026-12-26 while 51961102791 is alive.
- Never cancel or re-dispatch the Apple run; it goes to the back of the single-Mac queue.
- An Apple run can show "cancelled" overall when only the side job "core / publish" was cancelled; look at the Apple build job itself (this happened on #573).
- The job logs API needs `gh api --allow-escape-sequences repos/<repo>/actions/jobs/<id>/logs`; `gh run view --log-failed` is empty while a run is still going.
- Git Bash mangles `rev:path` arguments; check the file out instead. Files may be CRLF, so edit with Python and `newline=''`.
- Clashes git does not flag have happened three times after merges: duplicate `makeSubtasks` (#590), `PlaceTo.workspace_id` (#557), and the 4-argument `say()` shape. A clean merge-tree is not enough; a build on the combined code is the only real check.
- My base-merge resolutions on PR branches were checked only by CI.
- Six bash loops from 12-25 (not mine; PIDs 43324/39880, 19696/45140, 71720/50788 before the runner update) were polling finished run 51772982258. I did not kill another session's processes; check whether they survived the update.

**Still unverified**
- #570 merged with UI tests off, so its BDD scenario was compiled, not run.
- #573 merged on a run whose overall status is "cancelled" but whose Apple build job succeeded.

**Device checks for Devon (already merged)**
- #584: Shift+Return and Esc in the iPad find field; whether the find bar covers the phone's back and "…" buttons.
- #586: notebook drag reorder on iPhone and iPad.
- #579: touch drag before / inside / after a row.
- #581: Favourites on the phone.
- #593: favourite drag on iPad and Mac.
- #574: pages panel on an Android tablet.
- #573: Windows search palette chips with workspace icons.

**Device checks once the batch merges**
- #591: favourites are one list per device; reorder on Android.
- #589: paste tasks from another account, then Undo, on Apple and Android.
- #557: promote several picked subtasks.
- #592: Recent lists the pages last opened (Windows, Android).
- #618: a ticked task keeps its row for 1.4 s on Apple.
- #621: Cmd+K in a Mac task title with only a caret.
- #617 and #620: Windows Settings shortcuts section; rename in the tree row.

Product questions on gaps 13, 35 and 40 were sent earlier and are still open.
