# android-b3-settings: Settings, notifications, workspace admin (Android)

Branch `rewrite/android-b3-settings` (on `rewrite/native` 0473a4a). Finished by a second worker; CI run id at the bottom.

## Built
By the first worker (12 commits): Settings Appearance (theme, accent colour) and the `AccountController` foundation; Profile (change password, export my data, delete account); Notifications (email reminders, default time, time zone, digest, quiet hours per workspace, calendar feed, test); Connected apps (list, revoke); Keyboard shortcuts; the notification inbox behind the bell (unread badge, list, mark read, mark all, older); New workspace and Workspace settings > General (rename, leave, delete); Trash; Send feedback and About; workspace Activity; Teams and Tags; the `AccountTest` token fix.

By the finishing worker:
- Settings > **Security** (`ui/settings/SecuritySection.kt`, `LockedCalls.kt`, `LockedNotesTest`): locked-notes password create / change (current password sent when one is set), status with Lock now, Forgot it? reset (sign-in password, emailed code, new password). Core: `lockedNotesStatus`, `setLockedNotesPassword`, `lockLockedNotes`, `startLockedNotesReset`, `finishLockedNotesReset`.
- Workspace settings > General > **Backup and import** (`ui/workspace/WorkspaceBackup.kt`, `WorkspaceBackupTest`): Export workspace (owners and admins; shared as a .zip), Import from export… (picked .zip becomes a new workspace, then it opens). Core: `exportWorkspace`, `importWorkspace`.
- Look states for the new screens: `settings-appearance`, `settings-security`, `settings-shortcuts`, `settings-about`, `workspace-general` on the phone, tablet portrait and tablet landscape (`LookData`, `Shots`). None has a web reference screenshot yet, so they are not compared.

## Not done
- Biometric unlock for locked notes, "This device" app lock, locking / unlocking a page from its menu and the lock screen (the editor worker's area; only the Settings side is here).
- Password reset for the sign-in, create account, email confirmation: sign-in screens, not Settings.
- Favourites, the share link dialog, Import from OneNote (opens the web importer): outside this worker's folders.
- Look shots for Notifications, Connected apps, Trash, Activity, Teams, Tags, inbox, New workspace: they need seeded server answers in `LookData`.
- Nothing has run on a device; file sharing (FileProvider) and the .zip picker are untested there.

## Risks
- Shared files touched additively: `Backend.kt` (locked notes, workspace export / import), `AppState`-adjacent `SettingsState.kt` (new `Security` section after Appearance), `LookData.kt` and `Shots.kt` (new states). Expect trivial merge overlaps with the editor and calendar branches.
- `WorkspaceAdminState` gained `data` and `exportFile` fields on its single line.
- Look shots run without an activity: `BackupCard` skips the file picker then (an inert button).
- Locked-notes password minimum is 6 (the web's `MIN`); the server decides the rest.

## Pulled
Nothing.

## CI
Earlier: run 46783736369 green (build + JVM tests) before this worker's changes. The notification-inbox commit f72e9141 failed on two `AccountTest` cases (token expectation); b1447642 fixed it.
This worker: run 46785799596 (`[checks]`): JVM tests and emulator UI tests green, look shots failed on `workspace_general` (no activity result registry in Paparazzi). Fixed in bfb2ba55. Final run 46787278780 at bfb2ba55: android app (build, JVM tests, look shots) and emulator UI tests all green.

CI run id: 46787278780 (green at bfb2ba55)

## PARITY rows to tick (Android column; the manager edits PARITY.md)
- Settings → Profile: name, avatar colour; Change password; Export my data; Delete account (first worker).
- Themes: Light, Dark, Hybrid, System; accent colours (Appearance).
- Settings → Notifications (time zone, default time, email reminders, digest, quiet hours, calendar feed, test notification).
- Settings → Connected apps (list, revoke).
- Settings → Keyboard shortcuts; About; Send feedback.
- Notification inbox (bell, unread, mark read, mark all).
- Workspace settings: General, Teams, Tags, Activity, Trash; New workspace; Leave / Delete.
- Settings → Security → Locked notes: create / change password, reset with sign-in password + code. (Biometrics on/off is **not** done: leave that part unticked.)
- Export workspace; Import from export → new workspace.
