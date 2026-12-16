# Windows unchanged? Check of rewrite/linux-uno (seams) against rewrite/native

Verdict: **Windows unchanged: yes** (CI evidence only; no local builds).

## Runs (windows.yml, workflow_dispatch, run_ui_tests=true)
| Branch | Head | Run | Result |
|---|---|---|---|
| rewrite/linux-uno | 9bb0d6b6 | 49829759155 | attempt 1: UI job failed (1 of 208); attempt 2 (UI job only re-run): success, 208/208 |
| rewrite/native | 9d5bd361 | 49829769638 | attempt 1 success 208/208; attempt 2 (re-run for look shots) success 208/208 |

Build, unit tests (868/868 on linux-uno), arm64, installers + test-signed MSIX: success on both.
apps/windows on native has not changed since the merge-base 77a17263 (native moved only in docs/crates/apple CI files), so native head is a valid baseline.

## Other workflows
`git diff --stat origin/rewrite/native...origin/rewrite/linux-uno` touches only apps/windows, apps/linux, docs, scripts/build-linux.sh and new linux workflows. No `crates/**`, Cargo, apple or android paths, so windows-core.yml, rust.yml, apple-*, android-* path filters do not match and were not run.

## Look shots (artifact windows-look-screenshots, compared per file with Pillow, RGBA exact)
The "Look screenshots" step has a 10 min timeout and the Hybrid test takes about 9-10 min, so each run produces a varying number of shots (84-108). Compared sets, every pair of same-named files:
- linux-uno attempt 1 (108 shots) vs native attempt 1 (98): 98 common, **98 identical (0 differing pixels)**.
- linux-uno attempt 2 (98) vs native attempt 2 (84): 84 common, **84 identical**.
- linux-uno attempt 1 vs attempt 2: 98 common, all identical.
Sizes equal everywhere. The 10 `*-light.png` shots (box-menu, box-selected, canvas-focused, full-width, remote-caret, rule-grid, rule-lines, table, table-menu, table-merged) exist only in linux-uno attempt 1 (native never reached them before the step timeout), so they have no native counterpart; they are not compared. look-log.txt is identical between branches (the same 8 pre-existing "not captured" states: outline, block-menu, picks, block-drop, icon-picker, page-icon, lock-dialog, locked-page, which also fail on native). No differing pairs, so nothing to classify as noise.
Caveat: coverage of the Win2D-heavy "light" shots is not proven by this comparison; the 98 hybrid/other shots cover canvas text, ink, selection, tables-less pages etc.

## UI test flake
Failed in linux-uno attempt 1: `Left22Tests.A_misspelled_word_is_counted_in_the_readout`, `System.TimeoutException: UIA Timeout` (COMException 0x80131505) inside `AppHost.Launch -> Application.GetMainWindow` at app start, i.e. the window was not reachable by UIA in time; no assertion failed, and the test does not touch drawing or text-input code paths beyond launch. Passed on the single re-run (208/208). The arrow-nudge test mentioned earlier did not fail in these runs. On native, recent windows.yml dispatch failures (49695700930: `Left4Tests` outline test, wait-for-text timing; 49688990327) are other tests, so launch/UIA timeouts and timing flakes occur on native too. Assessed as runner flake, not a regression.

## Evidence limits
CI-only; no manual look at a differing pair was needed because none differ. Artifacts were downloaded to tmp/look (not committed) and read only as images.
