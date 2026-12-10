# Sign-in import on Windows (Tauri → native), final-release-plan §5.3–5.4, R1/R5

## What it does
- On launch, when the native app has no token in PasswordVault ("Notivelo refresh token") for the server, it reads the old
  Tauri app's token from Windows Credential Manager and forks it: `Core::import_session(old_refresh_token)` → POST
  `/api/auth/fork`. The server starts a **new** token family for the native app; the Tauri app's family is untouched.
- The new token is written to PasswordVault by the token listener (`TokenKeeper`) before it is used.
- The Tauri credential is **never deleted or changed** (R5: the old app may still run, and both keep working).
- Result handling (`Data/SignInImport.cs`):
  - imported: signed in; a one-time toast "You’re signed in. You can uninstall the old Notivelo app."
  - 401 from our server (expired, revoked, rotated over 60 s ago): the normal sign-in; never tried again.
  - no network, timeout, 429, proxy page, anything else: the normal sign-in; tried again next launch.
- Never tried again for a server once the person has signed in on the native app (so a later sign-out doesn't
  re-import the Tauri sign-in), and never in preview/test/sample modes. Tokens are never logged.

## The Tauri credential (checked in keyring 3.6.3 source, `src/windows.rs`)
- Tauri: `keyring::Entry::new("com.devswartz.notivelo", "noteapp.refreshToken@https://app.notiveloapp.com")`
  (`apps/desktop/src-tauri/src/secure.rs`; release builds are locked to that server).
- keyring stores a GENERIC credential with target name `"{user}.{service}"`, i.e.
  `noteapp.refreshToken@https://app.notiveloapp.com.com.devswartz.notivelo`, blob = the token in UTF-16LE.
- Read with `CredReadW` in `Data/TauriCredential.cs`.

## Core API (shared with Apple)
`Core::import_session(&self, old_refresh_token: String) -> Result<SignedIn, CoreError>` (`crates/nv-core/src/client.rs`,
`nv_api::Client::fork`). Errors: `SignedOut` = rejected; `Network` = retry later; `Server { status: 429 }` = retry later.
Tests: `crates/nv-core/tests/import_session.rs`; Windows: `apps/windows/Notivelo.Windows.Tests/SignInImportTests.cs`
(plants a keyring-style credential with the same target-name format, forks against a local fake server, checks the
credential is still there).

## Device test script for Devon (a real Windows PC)
1. Install the old Tauri Notivelo (1.5.x, from the release page) if it isn't installed, open it, sign in, open a page.
2. Optional check: Control Panel → Credential Manager → Windows Credentials → Generic Credentials shows
   `noteapp.refreshToken@https://app.notiveloapp.com.com.devswartz.notivelo`.
3. If the native app was ever signed in on this PC: sign out of it (or remove its "Notivelo refresh token" entry), and
   delete `ImportSettled` from `%LOCALAPPDATA%\Notivelo\settings.json`. Close the native app.
4. Install and open the native app (RC). Expected: no sign-in screen; the notes open; a toast says
   "You’re signed in. You can uninstall the old Notivelo app." The toast does not come back on the next launch.
5. Keep **both** apps open for over 2 minutes, edit a page in each, then close and reopen each one. Expected: both stay
   signed in (none of them shows "You were signed out").
6. Next day (after the 15-minute access token has expired many times): open both again. Both still signed in.
7. Uninstall the old app. The native app stays signed in.
8. Offline case: sign out of native, clear `ImportSettled` as in step 3, disconnect the network, open native.
   Expected: the normal sign-in screen. Reconnect, restart native: it imports (step 4).
9. Expired case (optional): if the old app hasn't been opened for over 30 days, opening native shows the normal sign-in
   and does not try again on later launches.
