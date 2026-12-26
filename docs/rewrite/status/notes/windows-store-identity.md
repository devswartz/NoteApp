# Windows app identity, app links and push (server side)

Branch `server/windows-push-links`. Written 2026-12-01.

## 0. Update 2026-12-06: Partner Center reservation done

Devon reserved the app. Values (identifiers, not secrets):

| | |
| --- | --- |
| Package Identity Name | `DevonSwartzentruber.Notivelo` |
| Publisher | `CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C` |
| Publisher display name | `Devon Swartzentruber` |
| Package family name | `DevonSwartzentruber.Notivelo_1vp57cdxtr902` (equals the PFN computed here: no constant changes) |
| Microsoft Store ID | `9P4N50QX0D51` |
| Entra Directory (tenant) ID | `bb7c0ae9-7fc0-4695-8216-1c9a3f68de25` -> `WNS_TENANT_ID` |
| Entra Application (client) ID | `6ec00bbb-87b2-4a4c-8ad3-a5e7fe074c45` -> `WNS_CLIENT_ID` |
| Entra service principal Object ID | `56a10d01-de2a-4d38-9542-02ec9295723a` (the Windows app only) |

Branch `server/windows-pfn-links` pins the PFN in `tests/windows.test.ts`. Staging already serves the file; production does once main is deployed with a tag.
Still missing on the server: only `WNS_CLIENT_SECRET` (plus setting the two ids above as env values). The Windows side: `docs/audit/windows-store-setup.md` on `rewrite/windows-store-identity`.

## 1. What the server side needs (summary)

1. Devon: create an Entra app registration (multi-tenant), note its Application (client) ID, Directory (tenant) ID and Object ID, and create a client secret (section 3).
2. Devon: set `WNS_TENANT_ID`, `WNS_CLIENT_ID`, `WNS_CLIENT_SECRET` on prod and on staging (section 4). With none set, Windows sending is off and logged once.
3. Devon: email Microsoft the package family name (PFN) to Azure AppId mapping request (section 3, step 4). Weekly turnaround, so do this first. Partner Center is NOT used for this flow.
4. The Windows app (not edited here): declares the `uap3:AppUriHandler` host, uses the Entra Object ID to request the channel, and POSTs the channel URI to the server on every launch (sections 5 and 6).
5. Nothing else: the `/.well-known/windows-app-web-link` file is already served from code and the database migration is automatic.

## 2. The package family name (PFN)

```
Name       DevonSwartzentruber.Notivelo
Publisher  CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C
PFN        DevonSwartzentruber.Notivelo_1vp57cdxtr902
```

Algorithm: SHA-256 of the UTF-16LE publisher string, first 8 bytes, Crockford base32 (lowercase, `0123456789abcdefghjkmnpqrstvwxyz`), 13 characters; PFN is `Name_publisherId`.

The PFN lives in ONE place: `WINDOWS_PACKAGE_NAME`, `WINDOWS_PUBLISHER` and the derived `WINDOWS_PFN` in `server/wellKnown.ts`. If the Name or Publisher in the Windows app's `Package.appxmanifest` ever changes (for example, Partner Center assigns different values when the app name is reserved), change those two constants and the file follows.

Important: the Microsoft Store REPLACES the Publisher with its own value when it signs the package. The PFN that matters for app links and WNS is the one shown in Partner Center under Product identity (Package/Identity/Name, Package/Identity/Publisher, Package family name). Check that it equals the value above once the app name is reserved; if it differs, update the constants.

How it was verified:
- Unit test (`tests/windows.test.ts`): Microsoft's own publisher string `CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US` produces `8wekyb3d8bbwe`, giving `Microsoft.WindowsCalculator_8wekyb3d8bbwe`.
- Cross-check on this Windows machine: for 6 different installed packages, `Get-AppxPackage` PublisherId equals the algorithm's output for that package's Publisher (6 of 6 match, including `8wekyb3d8bbwe`, `cw5n1h2txyewy`, `8j3eq9eme6ctt`).
- `makeappx` was not used (not on PATH); the app is not built into a package here, so the PFN for the actual Name and Publisher is computed, not read from a built package. Confirm against Partner Center / the built MSIX.

## 3. What Devon must do (Microsoft side)

Docs used:
- Push quickstart (Entra registration, secret, PFN mapping, token and toast request): https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/push-quickstart
- Web-to-app linking (JSON file, manifest): https://learn.microsoft.com/en-us/windows/apps/develop/launch/web-to-app-linking

Steps (from the push quickstart, "Configure your app's identity in Microsoft Entra ID"):
1. Azure portal > Microsoft Entra ID > App registrations > New registration. Name it, choose the multi-tenant option (required for push), Register.
2. Note the Application (client) ID (the "Azure AppId") and the Directory (tenant) ID.
3. Find the Object ID: on the registration's Essentials page click the app name under "Managed application in local directory"; the Object ID on THAT page (the service principal) is the one the app needs, not the one on the registration's own Essentials. If no service principal exists, create one (Microsoft's portal guide linked in the quickstart).
4. Certificates & secrets > New client secret. Copy the value immediately (shown once). Note the expiry date and set a reminder to rotate it.
5. Email Win_App_SDK_Push@microsoft.com, subject `Windows App SDK Push Notifications Mapping Request`, body with `PFN: DevonSwartzentruber.Notivelo_1vp57cdxtr902` (or the Partner Center value if different), `AppId: <client id>`, `ObjectId: <object id>`. Microsoft processes these weekly and replies when done. Push will not work for the packaged app until then. Microsoft states Windows App SDK push is not supported with Partner Center, so there is no Partner Center step for WNS.

## 4. Server env values Devon sets (prod and staging)

| Name | Value |
| --- | --- |
| `WNS_TENANT_ID` | Directory (tenant) ID, a GUID |
| `WNS_CLIENT_ID` | Application (client) ID |
| `WNS_CLIENT_SECRET` | the client secret value |

All three are needed; with any missing, Windows sending is off and the server logs `WNS not configured ... Windows push reminders are off` once. Nothing was added to `deploy/.env.example` or any deploy config in this branch. After setting them, restart the server.

## 5. Where the app's Entra id goes (Windows app, not edited here)

The Windows app needs the Entra Application (client) ID in two places, both of which it reads from its own config:
- `Package.appxmanifest`: `<com:Class Id="<Application (client) ID>" .../>` inside the `windows.comServer` extension (COM activator, from the quickstart, step 3).
- A config value for the push channel request: `PushNotificationManager.Default.CreateChannelAsync(<Object ID>)` takes the Entra Object ID (service principal), not the client id.

Suggested config keys for the Windows app (name them as you like): `wnsEntraAppId` (client ID) and `wnsEntraObjectId` (object ID). Neither is secret; the client SECRET never goes in the app.

Also in the manifest, for app links (web-to-app doc): add, inside `<Application><Extensions>`:

```xml
<uap3:Extension Category="windows.appUriHandler">
  <uap3:AppUriHandler>
    <uap3:Host Name="app.notiveloapp.com" />
    <uap3:Host Name="staging.notiveloapp.com" />  <!-- if staging links should open the app -->
  </uap3:AppUriHandler>
</uap3:Extension>
```

(`xmlns:uap3="http://schemas.microsoft.com/appx/manifest/uap/windows10/3"` and add `uap3` to `IgnorableNamespaces` if used.) Each host in the manifest needs the file served at that host; list every host separately (www and apex are different hosts). The app handles the activation (`ActivationKind.Protocol`) and routes `/w/...` paths. Microsoft: changes to the JSON file take effect for users within 1 to 8 days. The doc's local check: `AppHostRegistrationVerifier.exe <host> <PFN> <path to file>`.

## 6. What the server now exposes

**App links.** `GET /.well-known/windows-app-web-link` (no `.json` suffix, per Microsoft), `application/json`, public, no redirects, served on every host the server answers for (production, staging):

```json
[{"packageFamilyName":"DevonSwartzentruber.Notivelo_1vp57cdxtr902","paths":["/w/*"],"excludePaths":[]}]
```

Only `/w/*` is claimed, the same scope as the iOS and Android links. Code: `server/wellKnown.ts`.

**Device registration.** `POST /api/notifications/devices` with `{ "platform": "windows", "token": "<WNS channel URI>" }` (authenticated). The URI must be `https://<something>.notify.windows.com/...` with no port or credentials, at most 2048 chars; anything else is a 400 (the server POSTs to this URL, so the host is checked strictly, again at send time). It is an upsert on the URI: re-posting is a no-op, and if another account registers the same URI it moves to that account. Channels expire after about 30 days, so the app should request a fresh channel and POST it on every launch (the quickstart says the same). `DELETE /api/notifications/devices` with `{ "token": "<uri>" }` removes it (sign-out). Storage reuses `device_tokens` (the URI is in `token`); migration `024-device-tokens-windows.sql` widens the platform check to include `windows` (table rebuilt, existing rows copied unchanged).

**Reminders.** Reminders now also send a toast through WNS (`server/reminders/wns.ts`, wired into `defaultChannels()` in `scheduler.ts`; APNs, FCM and web push are untouched). Token: `POST https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token`, `client_credentials`, scope `https://wns.windows.com/.default`, cached until a minute before expiry. Send: `POST <channel URI>` with `Authorization: Bearer`, `X-WNS-Type: wns/toast`, `Content-Type: text/xml`, `X-WNS-TTL: 43200`. A 401 refreshes the token once and retries; 404 or 410 deletes the device; other errors are logged and the device is kept.

**Toast contents (what the Windows app must handle).** The toast body click has `launch="action=open&url=<in-app path>&taskId=<id>"`. Three buttons (`activationType="background"`): "Snooze 10 minutes", "Snooze 1 hour", "Tomorrow morning", with arguments `action=snooze&option=10m|1h|tomorrow&snoozeToken=<token>`. On a snooze activation the app calls `POST /api/reminders/snooze` with `{ "token": "<snoozeToken>", "option": "<option>" }`; no session or access token is needed, the token is single-purpose and valid 7 days. Arguments are URL-encoded query strings.

## 7. How to verify

Server (done in CI): `tests/windows.test.ts` covers the file's content type and body, the channel URI host checks, registration and upsert, the toast XML, and the sender against a mocked token endpoint and mocked WNS (401 refresh, 404 and 410 drop, 500 keeps the device, non-WNS host never called, off without credentials).

Manual, after Devon has set the env values and the Windows app registers a channel (staging first):
1. Sign in on the Windows app; it POSTs its channel URI. Confirm: `POST /api/notifications/devices` returns 200 in the logs.
2. Create a task with a reminder a minute or two out (or use the existing "send a test notification" action, `POST /api/notifications/test`). A toast with the three snooze buttons should appear.
3. Click "Snooze 10 minutes": the app should call the snooze route (200) and the task gets a snooze reminder 10 minutes later.
4. Links: with the app installed, paste `https://app.notiveloapp.com/w/<id>` in Win+R; the app should open. If not, run `AppHostRegistrationVerifier.exe app.notiveloapp.com <PFN> <saved copy of the file>`.
5. To send a toast by hand without the app: get a token with the client credentials request above, then POST toast XML to the channel URI with the headers above (Microsoft's quickstart shows the exact HTTP).

## 8. Risks and open points

- The PFN is derived from the Name and Publisher in the repo's manifest; the Store re-signs with its own publisher, so confirm in Partner Center (section 2).
- Push for a packaged app does not work until Microsoft completes the weekly mapping email (section 3, step 5).
- The client secret expires (Entra enforces a maximum lifetime); a lapsed secret shows as `WNS auth failed` warnings in the log. Rotate it by setting the new value and restarting.
- The toast action argument format above is this server's contract with the Windows app; the app must parse it as written.
