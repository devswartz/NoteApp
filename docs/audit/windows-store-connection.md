# Microsoft Store (Partner Center) API connection

Checked 2026-12-06 on branch `rewrite/windows-store-api`. App: **Notivelo**, Store ID `9P4N50QX0D51`,
identity `DevonSwartzentruber.Notivelo`, publisher `CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C`,
Package Family Name `DevonSwartzentruber.Notivelo_1vp57cdxtr902`. Entra app (client id) `6ec00bbb-87b2-4a4c-8ad3-a5e7fe074c45`,
tenant `bb7c0ae9-7fc0-4695-8216-1c9a3f68de25`.

## Pieces

- `.github/workflows/microsoft-store.yml`: manual workflow (`workflow_dispatch`) on `ubuntu-latest`, input `action`:
  - `status` (default, read-only): Entra token, the application, current and pending submission (status, status details,
    packages with version and architecture, listing languages), package flights.
  - `list-flights` (read-only): flights with their last published / pending flight submissions in detail.
  - `prepare-draft`: makes a **draft** submission. Not run yet (see below).
  - A push to `rewrite/windows-store-api` touching the workflow or script only registers the file (so
    `gh workflow run microsoft-store.yml --ref rewrite/windows-store-api -f action=status` works before it is on `main`);
    a commit whose message contains `[store-status]` also runs `status`. Nothing else runs on push.
- `scripts/ms-store.py`: the API client (Python stdlib, CI only). Direct REST calls: token from
  `https://login.microsoftonline.com/<tenant>/oauth2/token` (client credentials, resource `https://manage.devcenter.microsoft.com`),
  then `https://manage.devcenter.microsoft.com/v1.0/my/applications/...`.

## Secrets (GitHub Actions, names only)

| Secret | Meaning |
|---|---|
| `MS_STORE_TENANT_ID` | Entra tenant id |
| `MS_STORE_CLIENT_ID` | Entra app (client) id |
| `MS_STORE_CLIENT_SECRET` | Entra client secret value |
| `MS_STORE_APP_ID` | Store ID of the app (script falls back to `9P4N50QX0D51`) |

No seller id secret exists; the submission API does not need one. No GitHub variables are used. The secret and the token are
masked with `::add-mask::`; values that come from secrets (app id, tenant, client id) show as `***` in logs. The blob upload
URL of a submission (it carries a SAS token) is masked and never printed.

## What the API said (status run 47711488693, list-flights run 47711527830, both green)

```
AUTH OK: Entra token for https://manage.devcenter.microsoft.com (expires in 3599 s)
=== application ===
  id:                            ***            (the Store ID, masked because it is a secret)
  primaryName:                   Notivelo
  packageFamilyName:             None
  packageIdentityName:           DevonSwartzentruber.Notivelo
  publisherName:                 CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C
  firstPublishedDate:            1601-01-01T00:00:00.0000000Z   (= never published)
  hasAdvancedListingPermission:  True
  lastPublishedApplicationSubmission: (none)
  pendingApplicationSubmission:  (none)
  NO SUBMISSION EXISTS YET.
=== package flights: 0 ===
```

So: authentication works, the Entra app is associated with the Partner Center account with enough rights to read the app,
and the identity matches `apps/windows/Notivelo.Identity.props`. **No submission exists**, and no package flights.

## What the API cannot do

- **Create the first submission.** Microsoft requires the first submission of an app to be made in the Partner Center website.
  Until then `POST .../submissions` fails; the API can only clone an existing (published or in-progress) submission.
- **Pricing and availability, markets, age rating (IARC questionnaire), category / properties, Store listing languages:**
  these must be set in Partner Center for the first submission. Later the API can carry them over and change some
  (pricing tier, visibility, listing text), but the age rating questionnaire is website-only.
- **Flight groups** (known customer groups) cannot be listed or created via the API; flights themselves are created in Partner
  Center (the API reads them and can make flight submissions).
- **Commit / submit**: possible in the API (`POST .../commit`) but deliberately not implemented; `ms-store.py` refuses any
  `/commit` URL. Submitting for certification stays a manual click in Partner Center, with Devon's OK.

## prepare-draft (written, not run)

Inputs: `run_id` (a successful `windows.yml` "Windows native" run), `artifacts` (comma list of its artifact names, empty =
all), `flight_id` (empty = app submission, else a flight submission), `remove_old_packages`, `reuse_pending`.

1. Downloads the run's artifacts and keeps `.msix/.msixbundle/.msixupload/.appx*` files.
2. Checks every package's Identity `Name`/`Publisher` against `apps/windows/Notivelo.Identity.props` and refuses a mismatch.
3. Refuses if a pending submission exists (only one may), unless `reuse_pending=true` and it is still `PendingCommit`.
4. Creates the draft (`POST .../submissions`, a clone of the last one), adds the packages as `PendingUpload`, and for an app
   submission updates listing text from `docs/store/windows-listing.md` if that file exists (only languages the submission
   already has). Then `PUT`s the submission and uploads the ZIP to its blob URL. **No commit.**

Listing file format (`docs/store/windows-listing.md`, not created yet): `## en-us`, then `### <field>` blocks; fields
`description`, `shortDescription`, `releaseNotes`, `copyrightAndTrademarkInfo`, `websiteUrl`, `supportContact`,
`privacyPolicy` (text) and `features`, `keywords` (`- item` lines). The title is the reserved name and is not changed.

**Blocker for prepare-draft besides the first submission:** `windows.yml` only builds *unsigned sideload* MSIX, whose Publisher
has the extra `OID.2.25...` part (`-p:NvUnsignedSideload=true`). The Store rejects those and `prepare-draft` refuses them.
A Store build (same project without `NvUnsignedSideload`, packaged as `.msixupload` or per-arch `.msix`, unsigned is fine: the
Store signs) needs to be added to `windows.yml` before a draft can carry packages.

## Left for Devon (Partner Center website)

1. Create the **first submission** for Notivelo by hand: Pricing and availability (markets, free, visibility; "Private
   audience" or hidden if it should not be public yet), Properties (category Productivity, privacy policy URL
   `https://app.notiveloapp.com/privacy` (the URL the App Store listing uses)), Age ratings (IARC questionnaire), Packages (a Store MSIX, see above), Store listing
   (en-us at least: description, screenshots), Submission options. Saving it as an in-progress draft is enough for the API to
   see it; submitting it for certification is Devon's call.
2. Optionally create a **package flight** (Packages > Package flights) with a known customer group of testers, so later builds
   can go to testers via `prepare-draft` with `flight_id` before the public listing.
3. After that, tell the manager; `status` will then show the submission, and `prepare-draft` can be tried (still draft-only).
