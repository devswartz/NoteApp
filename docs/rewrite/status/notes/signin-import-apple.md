# Sign-in import on Apple (final-release-plan §5.1, §5.2, §5.4; risk R1)

Users updating from the old app (Capacitor 1.5.x on iOS, Tauri 1.5.x from the Mac App Store) stay signed in.

## What runs

`SessionModel.restore()` → no native token (`Keychain`, service `com.devswartz.notivelo.native`, account = server URL) →
`importLegacySignIn()` (`apps/apple/Sources/Shared/LegacySignIn.swift`):

1. Look for the old token (first hit wins, values never logged):

   | # | Where | `kSecAttrService` | `kSecAttrAccount` | Only for |
   |---|---|---|---|---|
   | 1 | iOS Capacitor (`@aparajita/capacitor-secure-storage` 8.0.1 → KeychainSwift) | none (not set by KeychainSwift; query matches any) | `capacitor-storage_noteapp.refreshToken` | production server |
   | 2 | same, unprefixed variant | none | `noteapp.refreshToken` | production server |
   | 3 | Mac Tauri (`keyring` 3, `apple-native`, login keychain) | `com.devswartz.notivelo` | `noteapp.refreshToken@https://app.notiveloapp.com` | server = that URL |
   | 4 | same, trailing slash | `com.devswartz.notivelo` | `noteapp.refreshToken@https://app.notiveloapp.com/` | |
   | 5 | same, dev build with no server | `com.devswartz.notivelo` | `noteapp.refreshToken` | |

   All are `kSecClassGenericPassword`. The Capacitor queries add `kSecAttrSynchronizable = Any` (KeychainSwift only sets
   the attribute when syncing). The value is the raw token as UTF-8 (`setItem`); a JSON-quoted string (the plugin's `set`)
   is unwrapped. Format checked against the plugin's source (`ios/Sources/SecureStoragePlugin/Plugin.swift`,
   `dist/esm/base.js`: default prefix `capacitor-storage_`; the old app never calls `setKeyPrefix`) and
   `apps/desktop/src-tauri/src/secure.rs` on main. The Capacitor item is not namespaced by server and the store app only
   used production, so it is never tried against staging (a staging 401 would delete it).
   No access group is given: the old app had no `keychain-access-groups`, so its items are in the default group
   `<TEAM>.com.devswartz.notivelo`, which the native app (same bundle id and team) also has.
2. `Core.importSession(oldRefreshToken:)` → `POST /api/auth/fork` → a new token family; the old family is untouched. The
   core's `TokenListener` (`TokenKeeper` → `TokenWriter.rotated`, synchronous) stores the new token in the native keychain
   before the call returns.
3. Outcome:
   - success, and `Keychain.read(account:)` now returns a token → delete the old item, open signed in;
   - `CoreError.SignedOut` (the server's JSON 401: invalid, expired, revoked, rotated > 60 s ago) → delete the old item,
     show the normal sign-in with no message;
   - anything else (no network, 429, 5xx, a proxy's page) → keep the old item, show the sign-in; the next launch tries
     again (as long as no native token exists by then).

While it runs the app shows "Signing in…" (`phase = .restoring`).

## Not imported: Face ID for locked pages (R10)

Skipped. The old device secret (`noteapp.lockedNotes.<userId>`, `{deviceId, secret}`) is bound on the server
(`server/locks.ts` `checkDevice(userId, sid, installId, …)`) to the old sign-in's session id, which the fork replaces, and to
the old app's `installId`, which lives in WKWebView localStorage, not the keychain; the native app has its own install id, so the
secret would be refused. (Also, 1.5.x stored it through the plugin's `set`, which JSON-encodes the JSON again, and reads it
back with `getItem`, so the old read path likely never worked.) Users turn "Use Face ID for locked notes" on again after
one password unlock. Say so in What's New.

## Mac caveats (check on a real Mac)

- The Tauri item is in the file-based login keychain; native reads it with `SecItemCopyMatching` without
  `kSecUseDataProtectionKeychain`, so the same keychain is searched.
- Its ACL trusts the Tauri app's designated requirement. The native MAS build has the same bundle id and team and is
  Apple-signed, so it should match with no prompt. If the DR differs, macOS shows "Notivelo wants to use your confidential
  information…"; "Allow" imports, "Deny" leaves the sign-in screen (the old item stays, and is tried again next launch).
- A direct-download Tauri install (not MAS) is a different signature: the item may not be readable; then the user signs in.

## Tests

- Core (`crates/nv-core/tests/import_session.rs`, fake server; from the Windows import, merged in 4c22f2a3): `import_forks_the_old_token_into_a_new_family`, `both_apps_keep_refreshing_after_an_import`, `a_rejected_old_token_is_signed_out`, `a_proxy_401_page_is_not_a_sign_out`, `no_network_or_a_rate_limit_can_be_retried_later`.
- Apple (`apps/apple/UnitTests/LegacySignInTests.swift`): the flow (store-then-delete order, 401 deletes, offline keeps,
  native token present → nothing), the candidate list and value parsing, and a planted Capacitor keychain item (written as
  KeychainSwift writes it) that is found, forked and deleted, or kept when offline.
- Apple UI (`apps/apple/UITests/LegacySignInProbeTests.swift`): the app, launched with `-legacyImportProbe YES` (DEBUG only),
  plants a Capacitor-format and a Tauri-format item in its own keychain and runs the import with a stand-in fork.
- **Limit:** CI builds and tests with `CODE_SIGNING_ALLOWED=NO`, so neither the hostless unit bundle nor the unsigned app has a
  keychain (`errSecMissingEntitlement`, -34018): the planted-item tests skip there (CI run 48462276032 showed exactly that).
  They run when signed (Xcode on a Mac with the team, or a device). The flow tests and the core tests run in CI; the real
  old-item read is proven only by the device script below.

## Device test script (Devon)

iPhone or iPad:
1. Delete Notivelo if installed. Install **1.5.13** from the App Store (or the last Capacitor TestFlight build).
2. Sign in to production. Open a page so you know it works. Force-quit the app.
3. Install the native RC from TestFlight over it (do not delete the app first).
4. Open it. Expected: a short "Signing in…", then your notebooks, **without** the sign-in form.
5. Force-quit and reopen: still signed in (the native token is used now).
6. On the web (Settings → sessions/devices, if shown) the old app's session is still listed; it is untouched by the import.
7. Negative check (optional): repeat 1–2, then turn on Airplane Mode, install the RC, open it → sign-in form. Turn
   Airplane Mode off, force-quit, reopen → signed in (the old item was kept for the retry).

Mac (Mac App Store):
1. Install Notivelo 1.5.13 from the Mac App Store, sign in, quit.
2. Install the native RC from TestFlight (same bundle id; it replaces the app).
3. Open it. Expected: signed in, no form. If a keychain prompt appears, note its exact text, click Allow, and report it.
4. Quit and reopen: still signed in. In Keychain Access, the `com.devswartz.notivelo` item for
   `noteapp.refreshToken@https://app.notiveloapp.com` is gone, and `com.devswartz.notivelo.native` exists.
