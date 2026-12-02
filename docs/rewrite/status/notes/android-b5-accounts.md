# android-b5-accounts

Branch `rewrite/android-b5-accounts` (from `origin/rewrite/native` e1164532). Account, sign-up, invite and locked-page rows for the native Android app. Nothing was run on a device or an emulator; there is no JDK or core build on this PC, so CI is the gate.

## Built

1. **Create account (row 7)** (`ui/SignInScreen.kt`, `ui/auth/AuthController.kt`, `AuthState.kt`): the sign-in card has the web's "Create your account" mode (Name, Email, Password; 8 to 72 characters as the web), terms line with Terms / Privacy links, "Already have an account? Sign in". It calls core `register`, then enters the app like a sign-in. The server's refusals (sign-ups closed, address taken) show in the card. `AuthTest`.
2. **Email confirmation (row 8)** (`ui/auth/CheckEmailScreen.kt`): a signed-in user whose `emailVerified` is false sees "Check your email" instead of the app (Root): "I've verified, continue" (core `profile`, then the app loads), "Resend email" (core `resendVerification`, 60 s countdown that also starts on a refusal), "Wrong address? Sign out". An already-confirmed answer to Resend continues straight in. `AuthTest`.
3. **Forgot password (row 9)**: "Forgot password?" opens the web's reset form in the browser (`<server>/login?mode=forgot&email=...`), like Apple; the emailed link opens the web `ResetPassword`. The core has no call for `POST /auth/forgot`, so the in-app form is not built (see Not done).
4. **Release lock / hidden Change server (row 11)**: the server field (long-press the app name) only exists in debuggable builds; release builds always use `https://app.notiveloapp.com` whatever was typed. Terms / Privacy / Support in the card now open the web.
5. **Error reporting (row 43)** (`ui/auth/ErrorReports.kt`, hook in `NotiveloApp`): an uncaught exception is written to `files/crash-reports/` (newest five kept), and after the next sign-in (and at launch restore) the files go through core `reportClientError` (kind `error`, thread as source, app version, a user agent with the Android SDK), oldest first, deleted when sent, kept on failure. Only crashes (no unhandled-rejection equivalent on Android). `ErrorReportsTest`.
6. **Roles / remove member (row 138)** (`WorkspaceMembersScreen.kt`, `MemberRules`): owners and admins get a role button on other members' rows (Owner only for an owner; an admin cannot touch an owner) and a Remove button with the web's confirm; your own row has Leave workspace. Core `setMemberRole`, `removeMember`, `leaveWorkspace`. `MemberRolesTest`.
7. **Join with invite link (row 18)** (`ui/workspace/JoinInvite.kt`, `ExtrasController`): workspace menu (phone drawer, tablet account menu) > "Join with invite link": paste the link or token, see who invited you and the role (or the shared page), Join / Open the page; expired invites say so. Core `inviteInfo`, `acceptInvite` (workspace list refreshes, page invites open the page). `ExtrasTest`.
8. **Shared with me (row 92)**: group on the phone's Notes screen and in the tablet sidebar (only when there are any): title, workspace name when it is another one, remove (confirm, your own share ends, core `removePageShare`). Loaded at sign-in through core `sharedPages`. `ExtrasTest`.
9. **One password / auto-lock for locked pages (row 143)** (`LockedPageGate.kt`, `PageScreen` one line, `AppViewModel.openPageHandle`): a locked page shows the lock screen (title, password, tries left, the pause). The status is read first, so an already-unlocked sign-in opens it at once. Unlocking opens the page live (read-only here, see Not done); a keepalive goes every minute while a locked page is on screen; the app going to the background locks again (core `lockLockedNotes`); "Lock now" in Settings drops the unlocked flag. `LockedGateTest`.
10. **Access changes immediate (row 139)**: half. Role changes and removals are written at once and the people list is read again; an open page that loses access already shows "You no longer have access" (core live status). Your own role change in the workspace list is not re-read in the open Members screen.
11. Rows **22 Create workspace** and **136 Rename / delete workspace** were already built in `rewrite/android-b3-settings` (New workspace dialog; Workspace settings > General rename, delete with typed name, leave) but not ticked.

Look states: `AuthShots` (Paparazzi: Create account, Check your email, phone, light). Not compared with references (none exist for these).

## Not done

- In-app "Forgot password" form (needs a core call for `POST /auth/forgot`; browser hand-off only). Sign-up-open check (`/auth/config`, also needs a core call): Create account is always offered, the server refuses when sign-ups are closed.
- Invite deep links (`https://.../invite/<token>`, `notivelo://invite/...`) are not routed (DeepLink.kt and the manifest are not in this branch's files); the token can be pasted in the dialog. `ExtrasActions.openJoin(token)` is ready for it.
- Editing a locked page (the canvas guards `!meta.locked` in the editor files stay), comments / backlinks on locked pages, biometric unlock, idle detection by touch (the lapse is the server's, kept alive only while a locked page is on screen).
- Shared with me is not inside the notebook picker menu as on the web (own group instead).
- Unhandled-exception reporting for non-fatal errors.

## Risks

- Everything is compiled and unit tested in CI only; no screen has been seen. Look of the new auth buttons (40 / 44 high), the lock screen and the Shared with me rows are from LOOK.md and the web CSS, not compared.
- Shared files touched additively: `AppState` (`auth`, `extras`, `setMemberRole`, `removeMember`), `AppViewModel` (two controllers, two overrides, `enter` calls `flushReports` and `loadShared`, the locked guard), `Backend` (register, resendVerification, profile, reportClientError, setMemberRole, removeMember, inviteInfo, acceptInvite, sharedPages, keepLockedNotesUnlocked), `Root` (CheckEmail branch, two hosts, register wiring), `PhoneDrawer`, `TabletShell`, `PhoneNotes`, `TabletNotes` (one menu row / group each), `PageScreen` (one line), `LockedCalls` (one line), `NotiveloApp` (crash handler). Expect trivial merge conflicts where the other branches also append to these.
- A role change or removal while the Members screen is busy is ignored (one write at a time).

## Pulled

Nothing.

## CI run id

Full run (build, JVM tests, shots, emulator tests) **46810837781 green** on the branch head (docs commit on top of 1f5c1187). Earlier runs: 46808331086 (auth, error reports, roles) and 46809773219 (head before docs) green.

## PARITY rows to tick (Android column)

7 Create account, 8 Email confirmation, 9 Forgot / reset password (half: browser hand-off), 11 Release builds locked / hidden Change server, 18 Invite link (half: no deep link), 22 Create workspace (built earlier), 43 Error reporting (half: crashes only), 92 Shared with me, 136 Rename / delete workspace (built earlier), 138 Roles / remove member, 139 Access changes (half), 143 One password / keepalive (half: view only, no editing, no biometrics).
