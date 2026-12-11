# Branch cleanup 2026-12-11

Before: 135 remote branches. Deleted: 54. Remaining: 81 (keep-list/open PR/recent 29, unmerged 52).

Rules: deleted only branches fully merged into origin/main or origin/rewrite/native (git branch -r --merged), or whose merged PR head SHA equals the branch head. Never deleted: main, rewrite/native, release/native-merge, open-PR branches, gh-pages, the named parked branches, and anything with a commit in the last 24 h. No force-push.

Restore any deleted branch: `git push origin <sha>:refs/heads/<name>`

## Deleted branches (name, head SHA, last commit, reason)

| Branch | Head SHA | Last commit | Reason |
|---|---|---|---|
| casa/512-native | c329a57b385278ed71329363745ba0304c2e491d | 2026-12-08 | merged-native |
| casa/6d09efcb-native | 9379d712a142433146c9c53b298e9afc82927b64 | 2026-12-09 | merged-native |
| casa/778a9c03-windows-drag-handle-over | 4cd0665202208385521c484f86918393b964a6b3 | 2026-12-10 | merged-native |
| casa/ab8e2416-docs-postgres-backups-re | bfffb446fe70a91e91419d4356d80649c78328db | 2026-12-09 | PR#280 merged (head matches) |
| casa/e8defa96-urgent-stop-old-ios-job | 9b3fbb02476776bd16eff26ddc461db5df5a4c08 | 2026-12-08 | PR#235 merged (head matches) |
| casa/f98cb339-parity-2-0 | b41f0de24ceb58e1d215407f6b351c5932d37d0d | 2026-12-09 | merged-native |
| design/task-model | 27e0e6e7542db1082ca8033236e48bb11f4dbbca | 2026-12-07 | merged-main |
| design/unified-workspaces | 87f46314f38a9730b31a07d10d0961d1e8d55584 | 2026-12-07 | merged-main |
| rewrite/android-catchup | 5c13390ac2900d3b72838ed3f5c771c1d3f590cd | 2026-12-09 | merged-native |
| rewrite/android-clear-notifs | ada2c4b295366ad9d81ab23827c7aff89f146003 | 2026-12-09 | merged-native |
| rewrite/android-narrow-overlap | 25d9fa055c10a218cbe3ea65cd4e25b05eae9802 | 2026-12-09 | merged-native |
| rewrite/android-select-spec | eb5618929d7d7fc760aca48250db27a3566db623 | 2026-12-09 | merged-native |
| rewrite/android-switcher-indent | d638044d126d502942ab746a78f9db5886921466 | 2026-12-09 | merged-native |
| rewrite/android-tasks-inline-persist | f70daa348e8e6e82429404dd2fafe67f1ec2fb38 | 2026-12-09 | merged-native |
| rewrite/apple-2-0-blockers | 64a33438ee24db55103ff970bf5e548566cb7f4b | 2026-12-09 | merged-native |
| rewrite/apple-catchup | fbf63469d4bcf71460575f9073286963cf57d044 | 2026-12-09 | merged-native |
| rewrite/apple-checklists | cf24bc0817ee64fdc6e654a4d42f144939b294fd | 2026-12-08 | merged-native |
| rewrite/apple-clear-notifs | c03a02e87bc8db3d57f0dc309d310aadd6588281 | 2026-12-09 | merged-native |
| rewrite/apple-i18n-tasks | d989bec2258c53e21ee0b5931bf4214c112b9210 | 2026-12-09 | merged-native |
| rewrite/apple-mac-push | c31668c74ff4a4fd5007eaccbb0c835be4a27b2e | 2026-12-09 | merged-native |
| rewrite/apple-narrow-overlap | aa31be5190335e6f44a2effbbea8e28934ee9bda | 2026-12-09 | merged-native |
| rewrite/apple-select-spec | bf9ab11891e5b6942650dd216054f93e141cc553 | 2026-12-09 | merged-native |
| rewrite/apple-signin-import | 1169f79a26be2a3d5e7abd08a142e10c27cee382 | 2026-12-09 | merged-native |
| rewrite/apple-switcher-indent | 707e0ece6f9a1321ca86482fea96b11c4b93db44 | 2026-12-09 | merged-native |
| rewrite/apple-tap-line-end2 | b3802a1f0238bcd41fb81b8006f3e93013065dd3 | 2026-12-09 | merged-native |
| rewrite/apple-tap-line-end3 | f7247f05eee1f5fa98eab7be1c1195a5cfa08049 | 2026-12-09 | merged-native |
| rewrite/apple-task-scroll-cut | 05f90693cd909ef8be0636df3d2c7f7e6ab706b6 | 2026-12-09 | merged-native |
| rewrite/apple-tasks-inline-persist | 250e480d914c3e2d49723f4e6188e439743f9dc5 | 2026-12-09 | merged-native |
| rewrite/checklists-win-android | c62e8bf86ea9f3479bc962922b22f198ce425aad | 2026-12-08 | merged-native |
| rewrite/core-catchup | d9f973364c266fb0590fbd4e04035a10dd1d2afb | 2026-12-09 | merged-native |
| rewrite/iphone-text-select | 30e285f9001d5c85532d6a9ae7c8d0754d8258a6 | 2026-12-08 | merged-native |
| rewrite/mac-task-undo-pointer | 5f645850219bcc050b40a62353fcfea1a27d695b | 2026-12-10 | merged-native |
| rewrite/mention-push-android | 49da18f29428afa617f3a6e17b471e148708bb21 | 2026-12-08 | merged-native |
| rewrite/mention-push-windows | 06309ad40b6dbd407aa874c56474365467ee6f3e | 2026-12-08 | merged-native |
| rewrite/offline-r3r4 | 88ba6d2eff45aa582dd208cb2d8ee61f59ee7dcc | 2026-12-09 | merged-native |
| rewrite/parity-apple | 2a93818698259e5495078afadecf420fffeb82cf | 2026-12-08 | merged-native |
| rewrite/printout-print | f863b7334f02cdf795870ab2de90cad977058ce2 | 2026-12-09 | merged-native |
| rewrite/rescue-offline-edits | 12fe64cbfc5faa76ef38e561fc36c6df4f603c2e | 2026-12-09 | merged-native |
| rewrite/select-mode-polish-android | d243725d03bfecf7fb8ba746e179bb005e272745 | 2026-12-08 | merged-native |
| rewrite/select-mode-polish-apple | 8c11af9e086585726b1684aa771c842381a050c9 | 2026-12-08 | merged-native |
| rewrite/select-mode-polish-windows | 3ebc28df0015a5ca5023532de165639513b17397 | 2026-12-08 | merged-native |
| rewrite/slash-tab | fff1d39403f9ad9add6d58a0c2ec3f0ec017e98a | 2026-12-08 | merged-native |
| rewrite/tap-line-end-fix | 5e99ca67f5c39456fd0aa842fdb58bab70a92668 | 2026-12-08 | merged-native |
| rewrite/task-flash | 24521fb0257b334ac8c5ba21d1e91c79bee2ebdc | 2026-12-10 | merged-native |
| rewrite/tasks-inline-persist-native | 33895c1baa24be4c899863586f39036949df7c97 | 2026-12-09 | merged-native |
| rewrite/universal-welcome | 5332b6d6766f18866c216d42e25a37f8b3652d43 | 2026-12-09 | merged-native |
| rewrite/windows-2-0-blockers | c2a6a2f8d91302f3faf982cc115693c22c74db89 | 2026-12-09 | merged-native |
| rewrite/windows-catchup | efe049feb9927aeddec8dc0f2f96a6174f9412a6 | 2026-12-09 | merged-native |
| rewrite/windows-clear-notifs | f53a5dbc5c85d1876eb227dfe8ed5b6cb980ebe6 | 2026-12-09 | merged-native |
| rewrite/windows-narrow-overlap | 7a8b9534fdba1de986fe753ec02e5b216f5e00f8 | 2026-12-09 | merged-native |
| rewrite/windows-select-spec | 3fdc69ba60e122589f995425e6d9ec6e79e820fa | 2026-12-09 | merged-native |
| rewrite/windows-signin-import | 90e5a79447c1c54fd259121641ad5dcf3f0dbecb | 2026-12-09 | merged-native |
| rewrite/windows-switcher-indent | a66e9f0bdd189a476e946a0283fa67872be0dbb7 | 2026-12-09 | merged-native |
| rewrite/windows-tasks-inline-persist | ca5094b76281975da9b176917f220f1332288d2b | 2026-12-09 | merged-native |

## Kept (protected, open PR or recent)

| Branch | Head SHA | Last commit | Why |
|---|---|---|---|
| ci/zero-minutes-plan | b15cfdbec5dd91151710716a12555ced0858705b | 2026-12-10 | keep-list |
| docs/invite-audit | 4e240a495bd90a748e1645a3989b40cc3608a0a2 | 2026-12-10 | keep-list |
| docs/mac-audit | 7b7d57c37e47fab238d1e2778db58f00b255dd74 | 2026-12-10 | keep-list |
| docs/windows-one-build | bd5b9d90ba9bf5db71979eb41d45927644c0ded6 | 2026-12-10 | keep-list |
| fix/sign-windows-payload | 1f0a20468bf49682b25e80df15a675a06b1f0cc2 | 2026-12-10 | keep-list |
| fix/sign-windows-payload-native | fc7c574fcd2f7bcd95633ca6acca0e37c1492a7f | 2026-12-10 | commit <24h |
| main | 5708bb7dd6d91820240e9980b1f5ba226988a000 | 2026-12-11 | keep-list |
| release/native-merge | 220cb67bb41d748c163fe4c083211888bc8fc8f6 | 2026-12-09 | keep-list |
| rewrite/bulkbar-fit | 18674e2be929ab0095db66ebb869e8ae737b12b1 | 2026-12-10 | commit <24h |
| rewrite/locked-page-menu | cd31832c8f8841e72d76be68208c83dc775a05c0 | 2026-12-11 | commit <24h |
| rewrite/mac-audit-editor | 35019d441839b9e8bcb7e00f7d84ec7328b41f41 | 2026-12-11 | commit <24h |
| rewrite/mac-audit-menus | 54f51bb90bb9f61551fd98ab4346857562d6c336 | 2026-12-11 | commit <24h |
| rewrite/mac-audit-shell | 978d9e35fef0123f12df7bb660807c1a08ccda3b | 2026-12-11 | commit <24h |
| rewrite/mac-cursor-fix | 58d732397fc7a37e6c37ab1b8f42d7726f8dc13a | 2026-12-10 | commit <24h |
| rewrite/mac-dropdown-hit | 4712575843826a4cba8ba9589386ff5786a9f939 | 2026-12-10 | commit <24h |
| rewrite/mac-grid-resize | 9141b1c381145bfe3717994eeef10f5e19e93b9b | 2026-12-10 | commit <24h |
| rewrite/mac-print | 3e6704041ce1c34e81807fb08fb107491549ba19 | 2026-12-10 | commit <24h |
| rewrite/mac-rule-lines | d6524324d6598d99e291e8d53867e906624383ec | 2026-12-10 | commit <24h |
| rewrite/mac-rule-lines-2 | f4649feac590e3feb9e76d80b83e13fd0239f170 | 2026-12-11 | commit <24h |
| rewrite/mac-shot-support | 68d96cc46f988adf0a9ae6063d93bf7468f16539 | 2026-12-10 | commit <24h |
| rewrite/native | 8d4ab3940b1ce5035f694c7fe226e043b9ddb3f7 | 2026-12-11 | keep-list |
| rewrite/native-invites | bd93d539543e15b192d598a43c894a364fe8e55c | 2026-12-10 | commit <24h |
| rewrite/ribbon-tooltips | 334e34da8fdac21e71135c54d8e7b9de367cfe80 | 2026-12-10 | commit <24h |
| rewrite/sidebar-expansion | acb468b21d9d504e68d17714c05869ebf8b4f259 | 2026-12-10 | commit <24h |
| rewrite/task-row-spec | 6e4355a9c87ee754bb284e60e377bb0c3ca70f4c | 2026-12-10 | commit <24h |
| rewrite/undo-caret | cedaa96ee7b5419e813d84ecbd60e4634378f66f | 2026-12-10 | commit <24h |
| rewrite/windows-scroll-fix | c9d3a7b57b70427b4f0609face3cf3aafc2359e1 | 2026-12-10 | commit <24h |
| rewrite/xcode-cloud | 399efcad96bcb76c2d9665b6a88290b15292cf59 | 2026-12-10 | keep-list |
| server/windows-pfn-links | 94021ee97a551f03d897622414247219750004a1 | 2026-12-06 | open PR #200 |

## Unmerged, not deleted: for Devon to decide

Ahead/behind are vs origin/main and origin/rewrite/native. "Unique" = commits not patch-equivalent in rewrite/native.

| Branch | Head SHA | Last | Ahead/behind main | Ahead/behind native | Unique vs native | Tip commit | Recommendation |
|---|---|---|---|---|---|---|---|
| casa/27f8c1b2-github-branch-cleanup-me | dfb7755163 | 2026-12-09 | +752/-452 | +1/-712 | 1 | Record remote branches to delete, and unmerged list for review | safe to delete |
| casa/578ff486-find-who-killed-node-exe | d1ad71d54f | 2026-12-09 | +752/-452 | +1/-712 | 1 | Add node.exe kill search findings from transcripts | safe to delete |
| casa/653e607c-native-parity-sweep-appl | 0d17072738 | 2026-12-08 | +1232/-452 | +1/-232 | 1 | Apple tasks: compact flag without didSet under @Observable; parity-sweep checkli | keep (unmerged feature work; decide after 2.0 merge) |
| casa/65fc71a6-review-22-unmerged-branc | 0e5a444efd | 2026-12-09 | +753/-452 | +2/-712 | 2 | Branch review: record the 2 merged branches and the temp CI branch before deleti | safe to delete |
| casa/6d09efcb-core-auth-native | 4421de0cff | 2026-12-09 | +1233/-452 | +6/-236 | 6 | nv-api: core (OIDC) single-flight test: N parallel requests and socket re-auths, | keep (unmerged feature work; decide after 2.0 merge) |
| casa/a4db583e-tasks-make-today-upcomin | acc31344ea | 2026-12-09 | +1/-68 | +385/-1463 | 245 | docs: tasks-page Â§4.1-4.3 per view in detail, with screenshots of Today, Upcomi | archive (design/docs on old main base; not in main or native) |
| casa/a75261fd-build-core-storage-adr-0 | 1904b01f15 | 2026-12-08 | +2/-226 | +228/-1463 | 160 | docs(design): core-storage adoption: SeaweedFS selection and bucket rules | archive (design/docs on old main base; not in main or native) |
| casa/b3e4eb27-c-drive-full-breakdown-r | b08b218b41 | 2026-12-09 | +753/-452 | +2/-712 | 2 | Full C: drive breakdown | safe to delete |
| casa/be9ac2d1-latest-windows-build-to | 9685ba0229 | 2026-12-06 | +752/-452 | +1/-712 | 1 | docs: Windows test build guide (run 47698381492, unsigned MSIX) | safe to delete |
| casa/d303420d-select-mode-polish-task | 878cb4b94e | 2026-12-08 | +5/-189 | +268/-1463 | 187 | Merge origin/main; release as v1.5.57 | archive (design/docs on old main base; not in main or native) |
| casa/dbf1e4e0-android-b3-calendar-and | e1d166a791 | 2026-12-01 | +822/-452 | +1/-642 | 0 | WIP rescue: Today stats card productivity (streak, week bars) | safe to delete |
| casa/f8af9ed9-gather-runner-crash-logs | 17a9a6b369 | 2026-12-09 | +752/-452 | +1/-712 | 1 | Add runner crash diagnostics for 2026-12-08 22:41 exit | safe to delete |
| design/catch-up-plan | e35d9c9734 | 2026-12-08 | +1/-189 | +264/-1463 | 185 | docs: implementation plan for catch up (migration 036, server, web, native, phas | archive (design/docs on old main base; not in main or native) |
| design/catch-up-review | 7080e380ae | 2026-12-08 | +1/-189 | +264/-1463 | 185 | docs: review of the proposed catch-up feature (follow levels, panel, highlights) | archive (design/docs on old main base; not in main or native) |
| design/core-adr-answers | b27e5d8ce6 | 2026-12-08 | +2/-223 | +231/-1463 | 162 | docs(design): ADR-070 answers: core owner's storage decisions, cross-org embed a | archive (design/docs on old main base; not in main or native) |
| design/postgres-and-template | 51674a5304 | 2026-12-08 | +1/-238 | +215/-1463 | 153 | docs(design): Postgres migration plan and suite app template | archive (design/docs on old main base; not in main or native) |
| design/tasks-page | b7c3704a85 | 2026-12-08 | +1/-327 | +126/-1463 | 96 | docs: Tasks page redesign (design only) with HTML mockup and screenshots | archive (design/docs on old main base; not in main or native) |
| rescue/073e04c1-20261209 | 8d7329af60 | 2026-12-09 | +752/-452 | +1/-712 | 1 | rescue: uncommitted work from 073e04c1 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/22f2af16-20261209 | dc028a9af4 | 2026-12-09 | +1/-188 | +265/-1463 | 186 | rescue: uncommitted work from 22f2af16 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/47763628-20261209 | 40d31e542e | 2026-12-09 | +1/-174 | +279/-1463 | 192 | rescue: uncommitted work from 47763628 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/49163a30-20261209 | eb8769a026 | 2026-12-09 | +1/-241 | +212/-1463 | 151 | WIP: PDF printout fixes (blank box, print/export sheets, Import PDF, page titles | archive (rescue of uncommitted work; skim, then delete) |
| rescue/544c5f28-20261209 | d0e0020381 | 2026-12-09 | +1208/-452 | +1/-256 | 1 | rescue: uncommitted work from 544c5f28 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/54e88dac-20261209 | c67086e4ba | 2026-12-09 | +5/-223 | +234/-1463 | 165 | rescue: uncommitted work from 54e88dac | archive (rescue of uncommitted work; skim, then delete) |
| rescue/58fa9e02-20261209 | 5b9ae56291 | 2026-12-09 | +4/-211 | +245/-1463 | 174 | rescue: uncommitted work from 58fa9e02 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/69326fe9-20261209 | d4fdb037eb | 2026-12-09 | +1/-369 | +84/-1463 | 69 | rescue: uncommitted work from 69326fe9 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/72f42a31-20261209 | 57cbc4df19 | 2026-12-09 | +1/-169 | +284/-1463 | 194 | rescue: uncommitted work from 72f42a31 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/a1a99b22-20261209 | d46b0f7cec | 2026-12-09 | +1228/-452 | +3/-238 | 3 | rescue: uncommitted work from a1a99b22 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/agent-a2abed8373b119756-20261209 | b3e590541a | 2026-12-09 | +1234/-452 | +3/-232 | 2 | rescue: uncommitted work from agent-a2abed8373b119756 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/agent-a2ffcbb4b226c1e16-20261209 | 848203dbfa | 2026-12-09 | +1/-543 | +1/-1554 | 1 | rescue: uncommitted work from agent-a2ffcbb4b226c1e16 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/agent-a4295fad1c772a950-20261209 | c47823bbbd | 2026-12-09 | +1232/-452 | +2/-233 | 2 | rescue: uncommitted work from agent-a4295fad1c772a950 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/agent-a44ee146360ba9a2c-20261209 | 21ef5b50da | 2026-12-09 | +1226/-452 | +1/-238 | 1 | rescue: uncommitted work from agent-a44ee146360ba9a2c | archive (rescue of uncommitted work; skim, then delete) |
| rescue/agent-a59817998b5ecde6c-20261209 | c81145da95 | 2026-12-09 | +1/-546 | +1/-1557 | 1 | rescue: uncommitted work from agent-a59817998b5ecde6c | archive (rescue of uncommitted work; skim, then delete) |
| rescue/agent-a64075b1a36967705-20261209 | da830e9e22 | 2026-12-09 | +1226/-452 | +1/-238 | 1 | rescue: uncommitted work from agent-a64075b1a36967705 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/agent-acd40a6298d4939bc-20261209 | 83eb83907a | 2026-12-09 | +1/-547 | +1/-1558 | 1 | rescue: uncommitted work from agent-acd40a6298d4939bc | archive (rescue of uncommitted work; skim, then delete) |
| rescue/agent-af9c1362050fe5793-20261209 | 2a94a77fbf | 2026-12-09 | +800/-452 | +1/-664 | 1 | rescue: uncommitted work from agent-af9c1362050fe5793 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/b76d2c54-20261209 | f38c2a19fa | 2026-12-03 | +968/-452 | +1/-496 | 0 | Merge rewrite/ink-uniffi into rewrite/native | safe to delete |
| rescue/bbd6eea1-20261209 | 56c71d6012 | 2026-12-09 | +786/-452 | +1/-678 | 1 | rescue: uncommitted work from bbd6eea1 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/c09bcaf0-20261209 | 97bafea249 | 2026-12-01 | +873/-452 | +3/-593 | 0 | WIP rescue: android-b4-editor notes draft | safe to delete |
| rescue/d75de719-20261209 | 6235771d90 | 2026-12-01 | +1/-449 | +4/-1463 | 3 | CI: run the iOS (mobile.yml) and Mac App Store (mac-app-store.yml) jobs on the x | safe to delete |
| rescue/defa7ba8-20261209 | a925a4326e | 2026-12-07 | +1120/-452 | +1/-344 | 1 | apple status: TestFlight 1.99.386 with unified workspaces [skip ci] | archive (rescue of uncommitted work; skim, then delete) |
| rescue/f6a1a57e-20261209 | 36a58cb67c | 2026-12-09 | +1/-83 | +370/-1463 | 237 | rescue: uncommitted work from f6a1a57e | archive (rescue of uncommitted work; skim, then delete) |
| rescue/fe11fd66-20261209 | 0fc22bcc26 | 2026-12-09 | +1/-79 | +374/-1463 | 240 | rescue: uncommitted work from fe11fd66 | archive (rescue of uncommitted work; skim, then delete) |
| rescue/ink-i2-61c006-20261209 | a94c8dc47e | 2026-12-09 | +493/-452 | +1/-971 | 1 | rescue: uncommitted work from ink-i2-61c006 | archive (rescue of uncommitted work; skim, then delete) |
| rewrite/apple-clear-notifs-shot | d56c7db08d | 2026-12-09 | +1329/-452 | +1/-135 | 1 | Throwaway: shoot only the iPhone bell sheet [looks] | safe to delete |
| rewrite/asc-fix | 7cad622917 | 2026-12-09 | +756/-452 | +5/-712 | 4 | asc-fix: dump build details | safe to delete |
| rewrite/core-auth-native | 4421de0cff | 2026-12-09 | +1233/-452 | +6/-236 | 6 | nv-api: core (OIDC) single-flight test: N parallel requests and socket re-auths, | keep (unmerged feature work; decide after 2.0 merge) |
| rewrite/core-workspace-extras | f9d4ded7cc | 2026-12-08 | +1227/-452 | +2/-238 | 2 | Core: insert, move and remove PDF printouts (new LivePage calls), printouts in t | keep (unmerged feature work; decide after 2.0 merge) |
| rewrite/gaps | 620fe05fd4 | 2026-12-06 | +1002/-452 | +1/-462 | 1 | docs: rewrite parity gap list (missing features per platform, cutover path) | keep (unmerged feature work; decide after 2.0 merge) |
| rewrite/mention-push | 5a62a5cc8d | 2026-12-08 | +1212/-452 | +1/-252 | 1 | apple: missed @mention notice on open/foreground (mentionCatchUp), ?thread= open | safe to delete |
| rewrite/mention-push-apple | 5a62a5cc8d | 2026-12-08 | +1212/-452 | +1/-252 | 1 | apple: missed @mention notice on open/foreground (mentionCatchUp), ?thread= open | keep (unmerged feature work; decide after 2.0 merge) |
| rewrite/phase0-cheap | 5c7a72a072 | 2026-12-08 | +1211/-452 | +1/-253 | 1 | Apple: Settings > About > Third-party notices; SwiftPM check and notices before  | keep (unmerged feature work; decide after 2.0 merge) |
| rewrite/select-mode-polish | 6651ba15e9 | 2026-12-08 | +1234/-452 | +2/-231 | 0 | Merge rewrite/select-mode-polish-android | safe to delete |

## Part 2 (2026-12-11): unmerged branches

Devon approved deleting the 14 "safe to delete" and the "archive" branches above, and reviewing the "keep" ones. Each was checked with `git cherry` against origin/rewrite/native and origin/main, and its changed files compared with both tips. Design docs not in main or native were copied to `docs/archive/` on branch **docs/archive-designs** (924a296e) before deletion. Held back (not deleted): anything with PDF printout / Import PDF work (being reused now) and rescue branches with real code that is not in native. Untouched: fix/sign-windows-payload-native and everything pushed in the last 24 h.

Restore any branch: `git push origin <sha>:refs/heads/<name>`

### Deleted in part 2 (42)

| Branch | Head SHA | Why |
|---|---|---|
| casa/27f8c1b2-github-branch-cleanup-me | dfb77551635657abe082872d87b63fccd2273977 | safe: .casa-out branch list only |
| casa/578ff486-find-who-killed-node-exe | d1ad71d54f1f3e370525bd1c01cf56b997422cf5 | safe: .casa-out notes only |
| casa/65fc71a6-review-22-unmerged-branc | 0e5a444efd6b8db45303b8ddf728c1c102c448de | safe: .casa-out branch list only |
| casa/b3e4eb27-c-drive-full-breakdown-r | b08b218b41808526c423e2baccc22f1d1811aaf8 | safe: .casa-out disk report only |
| casa/be9ac2d1-latest-windows-build-to | 9685ba0229335250cd1a3baccbb82b034c264c2c | safe: old Windows test guide; native has a newer docs/rewrite/status/windows-test-guide.md |
| casa/dbf1e4e0-android-b3-calendar-and | e1d166a791e59fb833a7064be1c4d1ae8a4228de | safe: 0 commits unique vs native (patch-equivalent) |
| casa/f8af9ed9-gather-runner-crash-logs | 17a9a6b3690a02675d0b74c582bbe4a7fafde6f0 | safe: .casa-out crash notes only |
| rescue/b76d2c54-20261209 | f38c2a19fa8a986411ce392667f4a4b6948c404b | safe: 0 commits unique vs native |
| rescue/c09bcaf0-20261209 | 97bafea2495a99e3b54a01c921e13d64cec491cd | safe: 0 commits unique vs native |
| rescue/d75de719-20261209 | 6235771d90d6de580595a25dc7c06548ba679cb5 | safe: old main-era mobile.yml / mac-app-store.yml CI tweak, obsolete |
| rewrite/apple-clear-notifs-shot | d56c7db08d460c59a09c5d62de75877a7d58beb3 | safe: throwaway look-shots script |
| rewrite/asc-fix | 7cad6229171cd8db88f863f06f81c1b0b40aafb4 | safe: throwaway asc-fix workflow |
| rewrite/mention-push | 5a62a5cc8d10b05939bff89eca0aa80bd28f87b3 | safe: same head as rewrite/mention-push-apple (kept) |
| rewrite/select-mode-polish | 6651ba15e98e9dac945722e5a1c03be9fc38fd32 | safe: 0 commits unique vs native |
| casa/a4db583e-tasks-make-today-upcomin | acc31344eaf4229505543445d23988774c3dbb49 | archive: tasks-page.md rev + 3 screenshots copied to docs/archive (docs/archive-designs) |
| casa/a75261fd-build-core-storage-adr-0 | 1904b01f15a0dfee1317ecf670bfcb0a18fae46b | archive: core-storage-adoption.md copied to docs/archive |
| casa/d303420d-select-mode-polish-task | 878cb4b94ef08f5ebee22b0387b61b654a960a24 | archive: web select mode/manual order, superseded on main (0f5c0e37, 839cba79) |
| design/catch-up-plan | e35d9c9734656a6973c71a729cc8ab8fdbff2d63 | archive: copied to docs/archive |
| design/catch-up-review | 7080e380ae455abf967e3454feed1d8a5aae53f2 | archive: copied to docs/archive |
| design/core-adr-answers | b27e5d8ce642bb6e80eeeb92db5b71403c260a7d | archive: copied to docs/archive |
| design/postgres-and-template | 51674a530429fa5a9cb21ad456596d4761a82bb9 | archive: both docs copied to docs/archive |
| design/tasks-page | b7c3704a85a529ddf207d2f58b8e15a2e0b45aee | archive: tasks-page.md is an older draft of the one on main |
| rescue/073e04c1-20261209 | 8d7329af6020a59166ac397907c270110e0dac6f | archive: .casa-out raw text only |
| rescue/22f2af16-20261209 | dc028a9af4741fecd690c4e15441b588898a646a | archive: Postgres cutover WIP (12-08); main has scripts/pg-cutover and the finished cutover |
| rescue/47763628-20261209 | 40d31e542eeb617b2c34b21265a00431610a04c5 | archive: Postgres oauth-domain port WIP; finished on main (no runSync left) |
| rescue/544c5f28-20261209 | d0e0020381257542a8b9d69e01176cfeac9b91e2 | archive: Flow screenshots only |
| rescue/54e88dac-20261209 | c67086e4ba8146f82ea46dd97db56701f3a73a62 | archive: Postgres domain port WIP; superseded by main's finished port |
| rescue/58fa9e02-20261209 | 5b9ae5629194fde5a041538304d1fa198e624921 | archive: Postgres tasks/teams port WIP; superseded by main |
| rescue/69326fe9-20261209 | d4fdb037eba09858dc9a132c925fe6d676fbd7cb | archive: Flow screenshots only |
| rescue/72f42a31-20261209 | 57cbc4df191e353de4ae45f7dc43f35177d7bb60 | archive: Postgres activity port WIP; superseded by main (no runSync left) |
| rescue/agent-a2ffcbb4b226c1e16-20261209 | 848203dbfa346d28755827f49b7086ddb5d8f0f8 | archive: task-children screenshots only |
| rescue/agent-a59817998b5ecde6c-20261209 | c81145da95c37603420f6ea15fdcd2601cd9ad12 | archive: due-calendar screenshots + shoot spec only |
| rescue/agent-acd40a6298d4939bc-20261209 | 83eb83907a0da2dfdb714d98ef0d47ccaf0a2a33 | archive: locked-pages screenshots only |
| rescue/agent-af9c1362050fe5793-20261209 | 2a94a77fbfa128273d20bed92d65e845d0c18602 | archive: Kotlin compiler error log only |
| rescue/bbd6eea1-20261209 | 56c71d6012faf8759a29d328d602e0c8f6f1ff37 | archive: old docs/rewrite/status/apple.md edit |
| rescue/defa7ba8-20261209 | a925a4326efca4450527ab2eaf83c4c4e571203b | archive: old docs/rewrite/status/apple.md edit |
| rescue/f6a1a57e-20261209 | 36a58cb67cef1bb1e48878d438f4a4faaff2d52d | archive: .casa-out banner screenshots/scratch only |
| rescue/fe11fd66-20261209 | 0fc22bcc2605f05e2aa5879fa94dbca6df8f7f1f | archive: .casa-out catch-up screenshots only |
| rescue/ink-i2-61c006-20261209 | a94c8dc47ef22a630e931d911be05908c0c190a9 | archive: out-ui/ Windows build output only (453 binaries) |
| casa/6d09efcb-core-auth-native | 4421de0cffc319b00f8772e314ff41a21ec1c379 | keep-review: same head as rewrite/core-auth-native (kept) |
| rewrite/phase0-cheap | 5c7a72a0729240710c6872b8490ca5ac0cb04cd6 | keep-review: superseded; Apple Third-party notices are in native (eb75a3e8, 64a33438), notices built by build-xcframework.sh |
| rewrite/gaps | 620fe05fd4de4b663049d7fb3274ddce60536046 | keep-review: GAPS.md copied to docs/archive; superseded by docs/rewrite/PARITY.md |

### Held back from the delete list (moved to review)

| Branch | Head SHA | Contains | Why held |
|---|---|---|---|
| rescue/a1a99b22-20261209 | d46b0f7cecd98d4a3c43b7aa30280c6658dfe620 | parity-sweep.md on top of rewrite/core-workspace-extras (PDF printouts in core) | PDF printout lineage, in reuse |
| rescue/agent-a4295fad1c772a950-20261209 | c47823bbbde23c47c411a893bf46dd753e6cf452 | core: PDF printouts as page undo steps, blank-page insert (0c76c4cc) + Apple canvas/box wiring for printouts | PDF printout work, in reuse |
| rescue/agent-a2abed8373b119756-20261209 | b3e590541a6534f5863d32c32bca0f2c6ef1d682 | workspace icons (lucide assets, workspace_extras in nv-api/nv-core/nv-store) on a merge of rewrite/core-workspace-extras | same lineage as core-workspace-extras (PDF); workspace icons not in native |
| rescue/agent-a44ee146360ba9a2c-20261209 | 21ef5b50da311f7cd19f5305ae6708287a95c7fd | Android Tasks page redesign port, uncommitted: ViewRules.kt (empty states, view groups, Completed by day, saved-view order), SavedViews/TaskView/BulkBar (~530 lines) | real code not in native (ViewRules.kt absent) |
| rescue/agent-a64075b1a36967705-20261209 | da830e9e2213cfb6c49c6d98a9528b65c136cd25 | Windows Tasks page redesign port, uncommitted: Data/TaskPage.cs (view model, n of m, Reset, groups, empty looks), TasksView.Filters rework (~800 lines) | real code not in native (TaskPage.cs absent) |

### Review of the "keep" branches

| Branch | Head SHA | Contains | Superseded? | Merge effort / risk | Recommendation |
|---|---|---|---|---|---|
| rewrite/core-auth-native | 4421de0cffc319b00f8772e314ff41a21ec1c379 | Universal Core sign-in (OIDC code + PKCE) in nv-api/nv-core (oidc.rs, uniffi), 'Sign in with <core>' button on Apple/Android/Windows, core refresh single-flight + OIDC single-flight test (6 commits, ~1.9k lines) | No. Native has the Notivelo single-flight (9379d712) but no OIDC/PKCE and not this test | Medium: 12 conflicting files (Android MainActivity/Backend/Root/AuthState, strings, Windows/Apple sign-in shells); crate code merges cleanly. Risk medium (sign-in paths) | Keep; merge when core sign-in is wanted in the native apps (server side is on main) |
| casa/6d09efcb-core-auth-native | 4421de0cffc319b00f8772e314ff41a21ec1c379 | Same head as rewrite/core-auth-native | Duplicate | - | Deleted (duplicate) |
| rewrite/core-workspace-extras | f9d4ded7cc1962964d07999b4093325f87135a1d | Core: workspace icons, account workspace order, notebook access requests; insert/move/remove PDF printouts as LivePage calls with undo (2 commits) | No | Low: 1 conflict (crates/nv-store/src/lib.rs) | Keep; PDF printout work being reused now (manager) |
| rescue/49163a30-20261209 | eb8769a02693b9658899cd0937994e2f3ab7fa31 | Web (main) WIP: PDF printout fixes, print/export sheets, Import PDF, page-titles setting, e2e 73-printout-print (20 files, ~700 lines) | No (1 commit unique vs main) | Low-medium: web code on a 12-09 main base | Keep; PDF/Import PDF work being reused now (manager) |
| rewrite/mention-push-apple | 5a62a5cc8d10b05939bff89eca0aa80bd28f87b3 | Apple: missed @mention notice on open/foreground (mentionCatchUp), ?thread= opens the comment thread (MentionNotice.swift, ~110 lines) | No. Android has mentionCatchUp in native; Apple does not | Low: 2 conflicts (Inbox.swift, status/apple.md) | Keep; merge soon (small, closes an Apple parity gap) |
| rewrite/phase0-cheap | 5c7a72a0729240710c6872b8490ca5ac0cb04cd6 | Apple Settings > About > Third-party notices + SwiftPM notices step in apple-native.yml | Yes: notices are in native (eb75a3e8, 64a33438), JSON built by build-xcframework.sh | - | Deleted (superseded) |
| rewrite/gaps | 620fe05fd4de4b663049d7fb3274ddce60536046 | docs/rewrite/GAPS.md parity gap list (2026-12-06) | Yes: tracked in docs/rewrite/PARITY.md and status notes | - | Deleted; doc archived in docs/archive/rewrite/GAPS.md |
| casa/653e607c-native-parity-sweep-appl | 0d17072738c91dcc2715c9fb3d3917a40ec53034 | Apple tasks: compact flag as computed property instead of didSet under @Observable; Due.days(day) ?? 99; docs/rewrite/status/parity-sweep.md checklist | No: native still has the didSet and no parity-sweep.md | Trivial: merges cleanly, 3 files | Keep; cherry-pick 0d170727 into native |
| fix/sign-windows-payload-native | fc7c574fcd2f7bcd95633ca6acca0e37c1492a7f | Windows payload signing (active/parked, pushed 2026-12-10) | - | - | Left alone |

Result: 84 remote branches before part 2 (including the new docs/archive-designs), 42 deleted; 43 remaining after the deletes (another worker pushed a new branch meanwhile).

## Addendum: leftover merges (2026-12-11)

Both pieces were brought into `rewrite/native` (merge d30f06fb, via `rewrite/merge-leftovers`, apple-native CI green) and the remote branches deleted. Tips before deletion:

| Branch | SHA | Result |
|---|---|---|
| rewrite/mention-push-apple | 5a62a5cc8d10b05939bff89eca0aa80bd28f87b3 | Merged (2 conflicts resolved: Inbox.swift, status/apple.md); deleted |
| casa/653e607c-native-parity-sweep-appl | 0d17072738c91dcc2715c9fb3d3917a40ec53034 | Cherry-picked (73643e2a, incl. parity-sweep.md); deleted |
