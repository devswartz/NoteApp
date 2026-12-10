# android-b6 (branch `rewrite/android-b6`, from `rewrite/native`)

Four PARITY rows: Trash page read-only with Restore, live collaboration, follow a collaborator, save state. PARITY.md not touched.

## Rows to tick (Android column)

- **Tasks of a page in Trash stay usable; page opens read-only with Restore** (data row 49): tick. Workspace settings > Trash: the name of a page row opens it read-only (`ui/page/TrashedPage.kt`, `Backend.trashedPage` = core `pageDocument` + `readPage`), under the web's banner with Restore (hidden for viewers); a tablet bar leads back to the Trash list, phones use the back key. Restore calls `restoreFromTrash`, shows "Restored" / "Restored to X" and opens the page; the server's refusal (notebook also in the Trash) shows as the toast and the page stays open. Sections and notebooks in the list are not openable (as Apple).
- **Live collaboration: edits, cursors, presence** (row 54): tick. On a live page the app announces the user (`announcePresence`, once the page is synced), polls `presence` / `remoteCursors` (2 s, 0.5 s while someone is here), shows overlapping avatars (3 on phones, 4 on tablets, last "+N") in the page bar with the "On this page now" list (editing / viewing, devices), shares the caret of the edited box (`setLocalCursor` on every selection change, `clearLocalCursor` when editing ends) and draws the others' carets in the edited box (the engine's `setRemoteCursors`, the existing `BoxTextView` caret drawing).
- **Follow a collaborator** (row 55): tick. Follow / Following button in "On this page now", "Following Ann · Stop" chip over the page; the canvas scrolls to the followed person's box when it is out of view (tablet and phone); ends on your scroll, a tap on the canvas, Stop, or when they leave.
- **Save state indicator** (row 56): tick. Saved / Saving… (unsent updates) / Connecting… / Offline in the tablet bar; phones show it only when it is not Saved (the PARITY note "phone hides ✓ when saved").

## Caveats

- Nothing run on a device; two people on one page was not tried. CI only.
- Remote carets are drawn only in the box being edited (the core gives them to an edit session). Boxes you are not editing show no carets, and a followed person's caret is followed to its box (top of the box), not to the exact line.
- Follow scrolls vertically only (not sideways on a wide canvas). Esc does not stop following (no hardware-key hook added).
- The phone bar's avatars and indicator are not compared with a reference screenshot (the look scenes have no presence state); nothing in the look scenes changed (the phone indicator is hidden in preview).
- A restored page is chosen at once (`pageId`) while the tree is read again; the tree read keeps it because the restored page is in the new tree.
- `org.json` added as a JVM test dependency (the presence states are JSON; Android has it, the JVM tests need the library).
- Page Trash banner colours/spacing follow Apple's `TrashedPage.swift` and the web `.trash-banner`; no Paparazzi scene was added.

## Tests

JVM: `TrashTest` (open, back, unreadable, restore, refused restore, viewers), `SaveStateTest`, `PresenceTest`, `FollowTest`.
