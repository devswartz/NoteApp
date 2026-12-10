# Windows parity left (2026-12-01, after left21)

Source: the Windows column of `docs/rewrite/PARITY.md` (163 rows). Every tick is "built, compiled, covered by CI offline UI tests"; none was run against a real server or on a real PC.

**Totals** (after left21 ticked 182; 251 was built and pulled): 163 rows; 156 carry a tick, 4 of those partial (66, 180, 236, 259) and counted as not done. So **151 fully done, 12 not fully done**: server 2, Store identity 3, device 2, Devon 5 (the table also lists 181 and 182, ticked in left20 and left21).

| Row (PARITY line) | State | Class | Blocker |
|---|---|---|---|
| New-version prompt (66) | partly ticked | server | the update dialog is built; the feed `latest.json` needs native entries |
| Self-updater (259) | partly ticked | server | same feed entries (and the Tauri minisign key stays); direct-download build only, not the Store package |
| Push reminders with snooze (180) | partly ticked | Store identity | WNS channel built; needs the Entra object id and Microsoft mapping the package family name; server branch `server/windows-push-links` for the registration route |
| App icon badge (182) | ticked in left21 | buildable (done) | the taskbar badge uses `BadgeUpdateManager` in the packaged app (no-op unpackaged); untested on an installed package |
| Share target (251) | not ticked: built in left21, pulled | Store identity | the left21 code (manifest `uap:ShareTarget`, activation, dialog, rules) built in CI but its two UI tests failed twice (dialog not found in the offline test mode), so it was reverted; the code is in commits eb039f6, 971aca8 and fe0f840 on `rewrite/windows-left21` (reverted after). A share target works only for the installed MSIX |
| Home-screen Today widget (252) | not built | Store identity | a Windows widget provider needs a packaged app; also beyond today's Windows app (Devon: wanted?) |
| Spellcheck (125) | partly (system text box only) | device | Windows spell-check API on the custom text view; needs a real PC to judge |
| Opened pages editable offline, sync on reconnect (227) | not ticked | device | save state shows "Offline, changes kept" and cold-start offline works; editing offline and syncing on reconnect needs the core's offline queue checked against a real server and PC |
| OneNote import (236) | partly ticked | Devon | web also says "start from the web app" (sign-in finishes in the browser); decision: keep the link-out as the design? |
| Handwriting / ink (132) | not built | Devon | ink is on hold; returns on native pages (beyond parity) |
| Admin stats (204) | not built | Devon | web-only today; does Windows need it? |
| Windows Hello unlock (218) | not built | Devon | beyond today's Windows app; decide, then a real PC to test |
| App lock with Windows Hello (220) | not built | Devon | same |
| Local notifications (181) | ticked in left20 | buildable (done) | scheduled toasts already exist (`ReminderToasts`) |

**Also true but inside ticked rows**: https `/w/` app links (row 63) wait for the server association file and Store identity; the text PDF and Print dialog were never exercised on a real PC; every UI-covered row ran only on the offline sample.

**How close**: 151 of 163 rows are fully done in code (93 %); the 12 left need server feed entries (2), a Store package (3: push, share target, the Today widget), a real PC (2) or Devon's decisions (5).
