# Windows Store setup (Notivelo)

Written 2026-12-06 after Devon reserved the app in Partner Center. Branches: `rewrite/windows-store-identity` (the app and CI) and
`server/windows-pfn-links` (draft PR #200, server test only). Nothing is merged, tagged or uploaded.

## 1. The values

None of these is a secret.

| What | Value | Where it is used |
| --- | --- | --- |
| Package Identity Name | `DevonSwartzentruber.Notivelo` | `apps/windows/Notivelo.Identity.props` `NvStoreIdentityName`; `server/wellKnown.ts` |
| Package Identity Publisher | `CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C` | `NvStorePublisher`; `server/wellKnown.ts` |
| Publisher display name | `Devon Swartzentruber` | `NvStorePublisherDisplayName` |
| Package family name (PFN) | `DevonSwartzentruber.Notivelo_1vp57cdxtr902` | `/.well-known/windows-app-web-link` (computed by the server from Name + Publisher; the test pins it); `NvStorePackageFamilyName` is a reference copy only |
| Microsoft Store ID | `9P4N50QX0D51` | `NvStoreProductId` (reference; the app has no Store link yet). Store page: `https://apps.microsoft.com/detail/9P4N50QX0D51` |
| Entra Directory (tenant) ID | `bb7c0ae9-7fc0-4695-8216-1c9a3f68de25` | server env `WNS_TENANT_ID` |
| Entra Application (client) ID | `6ec00bbb-87b2-4a4c-8ad3-a5e7fe074c45` | server env `WNS_CLIENT_ID`; the push COM class id in the Store manifest (`NvWnsEntraAppId`) |
| Entra service principal Object ID | `56a10d01-de2a-4d38-9542-02ec9295723a` | the app's `WnsEntraObjectId` (`CreateChannelAsync`), Store build only |
| Toast activator COM class (Store) | `d76555d0-ea0e-41d7-900b-85ba30c507a8` | random, generated 2026-12-06; manifest only (`NvStoreToastClsid`) |

## 2. What is now wired (branch `rewrite/windows-store-identity`)

**Two identities, chosen by one switch.** `apps/windows/Notivelo.Identity.props` holds both:

| Build | Switch | Identity | Publisher | Start menu name | Push |
| --- | --- | --- | --- | --- | --- |
| Store submission (`windows-store` job, by hand) | `-p:NvStoreBuild=true` | `DevonSwartzentruber.Notivelo` | `CN=47C1457D-...` exactly | Notivelo | on |
| Unsigned sideload MSIX (CI, every push) | `-p:NvUnsignedSideload=true` | `Notivelo.Test` | `CN=Notivelo Test, OID.2.25...=1` | Notivelo (test) | off |
| Test-signed MSIX (CI, every push) | none | `Notivelo.Test` | `CN=Notivelo Test` (throwaway cert's subject) | Notivelo (test) | off |
| Portable zip (CI, every push) | `-p:WindowsPackageType=None` | none (unpackaged) | none | n/a | off |
| Local Visual Studio deploy | none | `Notivelo.Test` | `CN=Notivelo Test` | Notivelo (test) | off |

The default is the test identity, so only a build that explicitly asks for the Store gets it. The build refuses `NvStoreBuild` together with
`NvUnsignedSideload` and any template token left unfilled. CI checks every test `.msix` carries `Notivelo.Test` and every Store `.msix` carries the exact
Store Name, Publisher, version and the Entra application id. A test package and the Store app can be installed side by side (different name, different
COM class ids).

**Manifest (`Package.appxmanifest.template`).** Following Microsoft's quickstarts (push, app notifications):
- Push: `com:ExeServer Arguments="----WindowsAppRuntimePushServer:"` with `com:Class Id` = the Entra **Application (client) ID** for the Store build. The old
  placeholder `5b1d0c1e-...` is gone. Microsoft's push quickstart requires this exact id here (it is how WNS finds the COM server), so it is not a random GUID.
- App notifications (local reminder toasts and the server's push toasts, their Snooze buttons): new `desktop:ToastNotificationActivation` plus a
  `com:Class` with the same fresh random GUID (`----AppNotificationActivated:`). Before this the manifest had no toast activator, so clicks on toasts may not
  have reached the app in a packaged build.
- Test builds get their own random GUIDs for both classes.
- `Version` comes from `NvPackageVersion` (0.0.1.0 for test builds; the Store job passes its input).

**App code.** `PushRegistration.ConfiguredObjectId` reads the assembly metadata `WnsEntraObjectId`, which is now
`56a10d01-de2a-4d38-9542-02ec9295723a` in the Store build and empty otherwise (no channel requested). `NOTIVELO_WNS_OBJECT_ID` still overrides it for a
trial. No code holds a COM class id: `AppNotificationManager.Register()` and the push platform read them from the manifest.

**CI (`.github/workflows/windows.yml`).**
- On every push: the same artifacts as before (portable zip, unsigned MSIX, test-signed MSIX + `.cer`), all with the test identity.
- By hand: `gh workflow run windows.yml --ref rewrite/windows-store-identity -f store_package=true -f store_version=1.0.0.0` (or Actions > Windows
  native > Run workflow, tick "store_package"). Job `windows-store` builds x64 and arm64 with `-p:NvStoreBuild=true -p:UapAppxPackageBuildMode=StoreUpload`,
  unsigned, checks the identity and uploads artifact `notivelo-windows-store-submission-<version>` (30 days). It holds two unsigned `.msix` files
  (`Notivelo.Windows_<version>_x64.msix`, `..._arm64.msix`, about 75 MB each; they sit in folders named `..._Test`, which is only MSBuild's folder name).
  `dotnet build` produced no `.msixupload` (that needs a bundle build); Partner Center takes the `.msix` files directly. The test jobs are skipped in that run.
  Verified in run 47709216259 (store_version 1.0.0.0): both packages `DevonSwartzentruber.Notivelo / CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C / 1.0.0.0`,
  display name Devon Swartzentruber, push object id compiled in. The test packages of push run 47709199894 all read `Notivelo.Test / CN=Notivelo Test`
  (the unsigned ones with the OID), and the throwaway certificate's subject was `CN=Notivelo Test`.

**Server.** Already on `main` since PR #198 (staging serves it, production does after the next tagged deploy):
`GET /.well-known/windows-app-web-link` returns
`[{"packageFamilyName":"DevonSwartzentruber.Notivelo_1vp57cdxtr902","paths":["/w/*"],"excludePaths":[]}]`. The Partner Center PFN equals the value the
server computes, so no server code changes. Draft PR #200 (`server/windows-pfn-links`) only pins the exact value in `tests/windows.test.ts` and records the ids.

## 3. Signing: what the Store package needs

- The Store signs it. Do NOT sign it with any certificate and do NOT add the unsigned OID: the manifest Publisher must equal Partner Center's
  `CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C` exactly, and the Name `DevonSwartzentruber.Notivelo`. The `windows-store` job does exactly this.
- Partner Center accepts `.msix`, `.msixbundle`, `.msixupload`. Upload the two `.msix` files from the artifact (x64 and arm64) in the same submission.
- Version: a.b.c.0 (last part 0), higher than every earlier submission. The job checks the format.
- The repo's test-signed packages can never be used for the Store (different identity, throwaway certificate).

## 4. What is still missing for WNS push on the server

The server code is done (`server/reminders/wns.ts`, on `main`). It reads three env vars; with any missing it logs
`WNS not configured (WNS_TENANT_ID / WNS_CLIENT_ID / WNS_CLIENT_SECRET): Windows push reminders are off` once and sends nothing.

| Env var | Value | Status |
| --- | --- | --- |
| `WNS_TENANT_ID` | `bb7c0ae9-7fc0-4695-8216-1c9a3f68de25` | known, not set on the servers yet |
| `WNS_CLIENT_ID` | `6ec00bbb-87b2-4a4c-8ad3-a5e7fe074c45` | known, not set on the servers yet |
| `WNS_CLIENT_SECRET` | a client secret of that Entra app registration | **does not exist yet**: Devon creates it |

Where: `/opt/noteapp/staging/.env` and `/opt/noteapp/prod/.env` on the homelab app container (the app container, `deploy/README.md`), then restart the service. Those
`.env` files are reached through the homelab's own Claude session (Devon forwards a brief), not from here. `deploy/.env.example` already lists the three
names (commented out).

There is NO "package SID" or Partner Center client secret in this flow: Windows App SDK push authenticates with the Entra app (OAuth client credentials,
scope `https://wns.windows.com/.default`). Microsoft states this push is not supported through Partner Center's WNS credentials.

Microsoft must also map the PFN to the Entra app before any channel works (see 5, step 2).

## 5. What Devon must do next

1. **Entra client secret.** Azure portal > Microsoft Entra ID > App registrations > the Notivelo app (`6ec00bbb-...`) > Certificates & secrets > New client
   secret. Copy the Value (shown once) and note the expiry. Give it only through the safe channel (straight into the server `.env` via the homelab session,
   or a password manager), never in chat, a commit or a PR.
2. **PFN mapping email to Microsoft** (if not sent yet): to `Win_App_SDK_Push@microsoft.com`, subject `Windows App SDK Push Notifications Mapping Request`,
   body:
   ```
   PFN: DevonSwartzentruber.Notivelo_1vp57cdxtr902
   AppId: 6ec00bbb-87b2-4a4c-8ad3-a5e7fe074c45
   ObjectId: 56a10d01-de2a-4d38-9542-02ec9295723a
   ```
   Microsoft handles these weekly. Push channels fail until it is done. Also confirm the app registration is multi-tenant (push requires it).
3. **Server env** (staging first, then prod): set `WNS_TENANT_ID`, `WNS_CLIENT_ID`, `WNS_CLIENT_SECRET` as in section 4, restart, and check the log no
   longer says "WNS not configured".
4. **Production well-known file**: `https://app.notiveloapp.com/.well-known/windows-app-web-link` returns 404 today (staging returns the right file).
   It appears once `main` (PR #198, already merged) is deployed with a tag. Devon's OK.
5. **Store package**: run the `windows-store` job (section 2) from the branch that will ship (after `rewrite/windows-store-identity` is merged into
   `rewrite/native`, from there), download `notivelo-windows-store-submission-<version>`.
6. **Partner Center submission** (Devon only): Apps and games > Notivelo > Start submission. Packages: upload the two `.msix` files.
   Also needed: Pricing and availability, Properties (category, the same privacy policy URL as the App Store listing), Age ratings
   questionnaire, Store listing (description, at least one screenshot 1366x768 or larger, logo), Submission options. The manifest declares `runFullTrust`
   (a restricted capability): Partner Center asks for a short justification, e.g. "Desktop app built with Windows App SDK (WinUI 3); full trust is required
   for a packaged desktop app."
7. **After certification**: install from the Store, check that a `/w/` link opens the app (Win+R, paste `https://app.notiveloapp.com/w/<id>`) and that a
   reminder arrives as a push toast with working Snooze buttons (needs steps 1 to 3).

## 6. Not verified

- No build or install was run on this PC (policy). The Store job and the manifest changes are verified only by CI (runs above): the packages build and
  carry the right identity. Nobody has installed either identity or uploaded the Store package to Partner Center yet, so Partner Center's package
  validation (and whether the toast activator now makes toast clicks reach the app) is still open.
- Push itself cannot be tested until steps 1 to 3 and the Store install are done.
