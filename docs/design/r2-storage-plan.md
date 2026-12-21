# Plan: file storage on Cloudflare R2, Cloudflare cache for static assets

Status: **plan only** (2026-12-21). No code or prod change is made by this document. The app server and the database
stay at home; only the bytes of uploaded files (and off-site copies of the database dumps) move to Cloudflare.

Related: [file-storage.md](file-storage.md) (the storage backend that already exists), the Postgres cutover runbook
([postgres-cutover-runbook.md](postgres-cutover-runbook.md), *Backups and restore*), [images.md](images.md).

## 1. Summary

- Most of the server work is **already built and running in prod**, but with the disk store. Since v1.5.91 the
  server has a storage interface (`server/storage/objectStore.ts`) with a disk store and an S3/R2 store,
  content-addressed blobs with refcounts and a sweep, presigned direct uploads (presign → PUT → commit), and
  downloads that send a 302 to a presigned GET. The step to R2 is mostly configuration, plus four gaps this plan
  closes:
  1. **The migration script misses the files uploaded since v1.5.91.** `scripts/storage-migrate.ts` moves only rows from
     before migration 042 (`files.sha256` NULL). Anything uploaded since v1.5.91 is already content-addressed **on
     disk** (`$DATA_DIR/files/notivelo/sha256/…`). If prod is on the disk store (expected, §3), switching
     `STORAGE_PROVIDER` to `r2` today would make all of those files 404. A disk → bucket copy of content keys is needed, together with a dual-read window.
  2. **Native apps upload through the server.** `crates/nv-api` (`upload_file`, on `rewrite/native`) only knows
     `POST /workspaces/:id/files`. The web would upload straight to R2 while Apple, Windows and Android send the bytes
     through the home uplink. For parity, the shared Rust core should use the same presign → PUT → commit flow.
  3. **Downloads from R2 can't be cached and break long videos.** Each view of a picture is a 302 (`no-store`) to a
     presigned URL that is new every time and lives 5 minutes. The browser never reuses the bytes, so every view is
     another R2 read. A video longer than 5 minutes can fail on a seek after the URL has expired.
  4. **There is no off-site backup.** The nightly `pg_dump` and the copy of `files/` both stay at home.
- Static assets are **already behind Cloudflare** (through the tunnel). Measured on 2026-12-21: `/assets/*` returns
  `cf-cache-status: HIT` on the second request, `index.html` is `DYNAMIC` (correct). Two settings are wrong (§6): the
  zone's *Browser Cache TTL* rewrites `sw.js` and the `/assets` 404s to `max-age=14400`.
- Cost at today's prices is small: storage is **$0.0185/GB-month** above the 10 GB free tier, and egress is free. See §9.

## 2. How files are stored today (origin/main at 32492029)

### 2.1 Notivelo (pictures, attachments, printouts, imports)

| What | Code | Where the bytes go |
|---|---|---|
| Upload through the server: pictures, attachments, PDF printouts (all one route) | `server/routes/files.ts` `POST /api/workspaces/:id/files`, legacy `POST /api/uploads` | `storeBlob()` → store key `<prefix>sha256/<2 hex>/<hash>` |
| Direct upload (bucket store only) | `files.ts` `/files/storage`, `/workspaces/:id/files/presign`, `/files/commit`; client `src/editor/upload.ts` | presigned PUT to `<prefix>uploads/<id>` (staging), commit = HEAD + server-side copy to the content key + delete staging |
| Disk store's own presigned URLs (dev/self-host) | `serveLocalStorage` at `LOCAL_STORAGE_PATH` (`/api/storage/local`) | `$DATA_DIR/files/<key>` |
| Download | `serveUploads` at `/uploads/<id><ext>?u=&e=&l=&s=` (signed links, `shared/fileLinks.ts`) | disk: `res.sendFile` · bucket: 302 to a presigned GET (5 min) |
| OneNote import | `server/onenote.ts:739` | `storeBlob()` |
| Notebook export / import (zip) | `server/export.ts:134,269` | `readFileBytes()` / `storeBlob()` |
| Account data export | `server/userExport.ts:94` | `readFileBytes()` |
| Templates (copy files into a new page) | `server/data/templates/core.ts:187-188,303` | hashed rows share the blob (refs+1); **legacy rows are copied on disk** |
| Account erasure, org retention | `server/accounts.ts:150,261`, `server/identity/orgRetention.ts:36` | legacy paths deleted on disk; hashed blobs via refs + `sweepBlobs()` |
| Demo content, BDD fixture | `server/demoContent.ts:163`, `server/bddFixture.ts:204` | **written to the legacy disk path** (sha256 NULL) |
| Pre-042 files | `legacyPath()` | `$DATA_DIR/files/<id><ext>` |

**Access checks** happen at download time in `serveUploads`. The link must be signed with the viewer's file key (keys
roll every 6 h, so a link lives at most 12 h, `FILE_KEY_MAX_S`). After that, `canReadFile` checks the viewer's access
through the page, a page share, a template or the workspace. Locked pages need an unlocked key (`l=`). Uploads check
membership and role. A presigned PUT is bound to the file's SHA-256 (`x-amz-checksum-sha256` is signed), and the
commit token is an HMAC that lasts 1 h.

**Safety headers.** Every file is served with `nosniff`, `CSP: sandbox`, and `Content-Disposition: attachment` for
everything except raster images. The type comes from an allow-list of extensions, never from the client. From R2 the
same type, disposition and cache headers are set through `response-*` overrides on the presigned GET, and the bytes
come from the bucket's origin, not ours.

**Range requests and video.** Disk serving goes through Express `sendFile`, so it already answers `Range` with 206.
A presigned R2 GET supports `Range` natively. `.mp4`, `.mov` and `.webm` are on the allow-list but not in
`INLINE_TYPES`, so a video is an **attachment that downloads**. The web app has no inline `<video>` player today.
The upload limit is **25 MB** (`MAX_UPLOAD_BYTES`), so videos are short clips.

**Static assets.** `server/app.ts:78-83`: `/assets` is served with `max-age=1y, immutable` (hashed names), and a missing
asset is a plain 404. Everything else in `dist` gets `max-age=0`, and the SPA falls back to `index.html`. The suite
modules' web code (`@suite-app/*-web`) is bundled into Notivelo's `dist`, so it is served the same way.

### 2.2 Suite apps (Files, Docs, Sheets, Slides)

The suite apps run as their own backends. Their repos were read at the commit each had on 2026-12-17; suite-files and
suite-sheets were read at `origin/main`. **None of them uses S3/R2 yet.** The suite-wide contract
(`suite/docs/combined-app-plan.md` §1.4, `suite-files/docs/storage-contract.md`) says:

- the same `STORAGE_PROVIDER` / `S3_*` / `*_FILE` settings as Notivelo;
- **one R2 bucket per environment, owned by Notivelo, with one prefix per app**;
- Files owns the bytes, and other apps keep only an object reference;
- re-evaluate R2 at about 100 GB.

There is one naming mismatch: the contract spells the disk value `disk`, Notivelo uses `local`. Accept both.

| App | Blobs today | Serving | Range | Limits | Work to move |
|---|---|---|---|---|---|
| **Files** | Disk under `BLOB_ROOT`. Keys `<tenant>/<aa>/<bb>/<sha256>`, thumbnails `<tenant>/thumbs/…`, `staging/<uuid>`. Refcounted `file_blobs`. A `BlobStore` interface exists (`bff/src/files/blobstore.ts`); `FsBlobStore` is the only implementation. | All bytes through the server: authenticated download, HMAC-signed URLs (≤ 1 h), public share links, zip download, thumbnails, MCP. ETag = sha256. Pinned versions `immutable`, latest `no-cache`. CSP sandbox, nosniff, inline allow-list. | **Yes** (206/416): video seeking works | simple upload 8 MiB, **tus resumable** chunks up to 50 MiB, files up to 5 GiB, 10 GiB quota per workspace | the biggest job: an `S3BlobStore` (range GET, multipart for tus, copy-on-commit), presigned GET for downloads and signed URLs, thumbnails in the same keyspace, GC/purge/erasure as deletes |
| **Docs** | Pictures on disk: `<ASSET_DIR>/<workspace>/<assetId>`, table `assets` (`storage` column defaults to `'volume'`). Document bodies and versions are Yjs `bytea` in Postgres. | through the server with auth, ETag revalidation, attachment, sandbox CSP | no | images 10 MiB (cap 50), imports 20 MiB | an R2 `AssetStore` behind the existing `storage` column; bodies stay in Postgres |
| **Sheets** | Pictures in **Postgres** (`doc_images.bytes`, 5 MiB each, ≤ 100 MiB per workbook). Bodies and versions are Yjs `bytea`. | auth, immutable, ETag | no | 5 MiB per picture | optional; covered by `pg_dump` today |
| **Slides** | Pictures in **Postgres** (`assets.bytes`, 10 MiB). Bodies are Yjs; snapshots are JSON. | auth, immutable, attachment | no | 10 MiB | optional; covered by `pg_dump` today |

Consequences for this plan:

- The plan applies directly to **Notivelo, Files and Docs** (bytes on disk). Sheets and Slides keep their pictures in
  Postgres. They are covered by the off-site dumps (§7.1), and moving them is a later, optional step: only if their
  `bytea` makes the dumps large.
- **Files has the large files and the video** (up to 5 GiB with tus). So the range, video and Stream questions in
  §4.2 and §10 matter most there, not in Notivelo, which caps at 25 MB.
- Files keeps its own access checks and signed URLs. The same pattern applies: check at home, then 302 to a
  presigned R2 GET.

## 3. Current prod usage

The Work PC can't reach the homelab: its SSH gateway allows other sites, not Notivelo. Nothing was measured from
here. The read-only commands for the homelab executor are in **Appendix A**. They report sizes and counts only: no
file names, ids or users. Fill in the table once they have run:

| Measure | Value |
|---|---|
| `STORAGE_PROVIDER` in prod | _pending_ (expected `local`) |
| Files (rows) / blobs (distinct objects) | _pending_ |
| Logical bytes (sum of `files.size`) / stored bytes (sum of `file_blobs.size`) | _pending_ |
| Legacy rows (sha256 NULL) / hashed rows | _pending_ |
| Bytes on disk under `files/` (`du`) | _pending_ |
| Largest 10 blobs (MB) | _pending_ |
| Size buckets (<100 KB, <1 MB, <5 MB, <25 MB, ≥25 MB) | _pending_ |
| Video share (`.mp4/.mov/.webm`) of bytes and count | _pending_ |
| Latest `pg_dump -Fc` size; nightly archive size | _pending_ |
| Suite apps' blob totals | _pending_ |

Until then the cost table (§9) uses the requested tiers, and the "now" row assumes prod is under the 10 GB free tier.
It is a small-user-count app with a 25 MB cap, so that is likely, but not measured.

## 4. Target design

```
             metadata, auth, 302s            bytes (PUT / GET, Range)
 client ───────────────────────────► home server          client ─────────────────────────► R2 bucket (private)
   │   presign / commit / /uploads/…      │  HEAD, COPY, DELETE, sweep ─────────────────────────►│
   │                                      └─ Postgres (home) ── nightly pg_dump (encrypted) ────►│ backup bucket
   └── /assets/* ◄── Cloudflare edge cache ◄── home server (origin, once per POP per build)
```

### 4.1 Uploads: direct to R2 with presigned PUT (exists for web, add for native)

Keep the existing flow (file-storage.md, *Uploads*). The access check happens in `presign`: editor or above, or edit
rights on the page; 404 for non-members, 403 for viewers, 413 over the limit. The checksum is signed, so R2 refuses any
other bytes. `commit` checks access again, then size and hash, then promotes the staging object. Changes:

- **Native (all three platforms, one implementation):** add `presign_upload` / `commit_upload` to `crates/nv-api`, and
  make `upload_file` use them when `GET /files/storage` says `direct`. It falls back to the server upload on any
  network or 4xx error from the bucket, as `src/editor/upload.ts` does. The PUT goes through the platform transport
  without a bearer token, and the presigned query is the only credential.
- **Bigger files later (not in this plan's first phases):** one presigned PUT to R2 can take up to 5 GiB, so raising
  the 25 MB cap needs no multipart upload at first. Resumable uploads for phones (S3 multipart: presign each part,
  `CompleteMultipartUpload` at commit) come in only together with a cap above about 100 MB. The cap stays a product
  decision for Devon, because of quota and abuse.

### 4.2 Downloads: keep per-user checks at home, bytes from R2

`/uploads/<id><ext>?…` stays the only link format in documents, so nothing stored in pages changes. The home server
checks the signature and `canReadFile`, then redirects to R2. Changes to the redirect:

1. **Stable presigned URLs, so the browser can cache.** Sign with `X-Amz-Date` rounded down to the start of the
   current hour and `X-Amz-Expires` = 2 h. The 302 target is then the same URL for the whole hour.
   - Send the 302 with `Cache-Control: private, max-age=<seconds until the URL expires, at most 3600>`. That is never
     longer than the signed link's own `e`, and never cached by a shared cache.
   - The presigned GET's `response-cache-control` gets the same `private, max-age`.
   - Pictures on a page then cost one R2 read per viewer per hour, not one per render.
   - Access revocation still takes effect at the next 302. A removed member can still use a 302 their browser already
     holds until it expires: at most 1 h, compared with up to 12 h today for the signed link itself.
2. **Videos and other large files:** in a media element, a seek is a new `Range` request to the same URL. With the
   stable URL from 1. and 2 h of validity, a video stays playable for at least an hour after the page opens. If inline
   video playback is added, the player re-asks `/uploads/…` on a 403 (one retry). R2 answers `Range` with 206 and
   `Accept-Ranges: bytes`, which `tests/helpers/mockS3.ts` should start covering.
3. **Same safety headers as today:** `response-content-type`, `response-content-disposition`. R2 can't add CSP or
   nosniff to a presigned response, which is acceptable because the bytes are on the bucket's origin and never on
   ours (file-storage.md). The bucket has **no public access** and **no r2.dev URL**: presigned URLs only.
4. **Inline video (optional, product decision):** to play clips in the page, add `.mp4`/`.webm` to `INLINE_TYPES`
   (served `inline`) and allow the R2 origin in `media-src` (already `https:`). `.mov` (HEVC) doesn't play in every
   browser and stays an attachment.

**Rejected for now: a Cloudflare Worker that serves R2 behind a custom domain and checks the signed link itself.**
It would save the 302 round trip and could use the edge cache. But `canReadFile` needs the database, which stays at
home. The Worker would only see the link signature, which lives 12 h and can't be revoked. Revisit only if the 302
latency shows up in measurements.

### 4.3 Storage abstraction: disk still works for dev and self-hosting

It already exists (`ObjectStore`, with `DiskStore` and `S3Store`, picked by `STORAGE_PROVIDER`; disk is the default).
Keep it, and add:

- **`FallbackStore(primary, secondary)`**, used only during the migration window (§5):
  - `get`/`head`/`presignGet` try the primary first and fall back to the secondary when the object is missing;
  - writes go to the primary only;
  - `delete` goes to both.
  - `serveUploads` gets a third branch: if the object isn't in R2 yet, serve it from disk as today.
  - Enabled with `STORAGE_FALLBACK=local` and off by default. It is removed after cutover.
- **Make demo content and the BDD fixture use `storeBlob()`** so that no new legacy rows are written. Then only the
  pre-042 migration path still knows `legacyPath`.
- Disk stays the default with no new variables. Self-hosters keep `STORAGE_PROVIDER=local`, and MinIO, S3 and B2 keep
  working through the same `S3Store`.

## 5. Migrating existing blobs

Order: staging first, then prod after a week on staging. Each step is read-only or idempotent unless it says otherwise.

1. **Prepare (no user-visible change).**
   - Create the prod bucket (private, location hint near home).
   - Create an R2 token scoped to that bucket, **Object Read & Write**.
   - Put the key files in place (file-storage.md, *Deploying*).
   - Set CORS (the prod web origin, plus `tauri://localhost`, `capacitor://localhost` and `https://localhost`
     for the shells).
   - Add the lifecycle rule `notivelo/uploads/` → delete after 1 day.
2. **Copy (server still on disk).**
   - Run a new `scripts/storage-migrate.ts --copy-to r2` mode. It reads the **disk** store and writes every content key
     (`<prefix>sha256/…`) to R2. It uses the existing `objectMatches()` check (R2's SHA-256 checksum, or the bytes
     hashed again) and also covers pre-042 rows.
   - It is idempotent: a key that is already present and matches is skipped. It can run several times while users
     keep uploading.
   - Output ends `PASS copied=N skipped=N bytes=…` or `FAIL …`.
3. **Verify.**
   - Run `--verify-only` against R2: every `file_blobs` row (refs > 0) must have an object with the right SHA-256.
   - Compare the counts: `file_blobs` rows = objects listed under `<prefix>sha256/` in R2.
4. **Dual-read window (about 7 days).**
   - Set `STORAGE_PROVIDER=r2` with `STORAGE_FALLBACK=local`, then restart.
   - New uploads go to R2 (direct for web). Reads that miss in R2 are served from disk, and every fallback hit is
     logged as a count (no file ids).
   - Run the copy again just before the switch and once after it, to catch uploads made in between.
   - Exit criterion: no fallback hits for 72 h, and `--verify-only` passes.
5. **Cutover.**
   - Remove `STORAGE_FALLBACK`.
   - Keep `$DATA_DIR/files` read-only and untouched for 30 days, then delete it after a backup cycle (Devon's OK).
6. **Rollback (at any point).**
   - Before step 5: set `STORAGE_PROVIDER=local` again and restart. Then run `--copy-to local` (the same tool in
     reverse, R2 → disk) for the objects uploaded during the window. No data is lost, because disk still has
     everything older.
   - After step 5: the nightly R2 → home mirror (§7.2) uses the same key layout. Rollback is: copy what is newer than
     the mirror, then `STORAGE_PROVIDER=local` with `DATA_DIR/files` pointing at the mirror.
   - Signed links don't change in any case. Only the 302 starts or stops.

The sweep is safe during the window. It deletes `refs <= 0` blobs from the primary store, and `FallbackStore.delete`
also removes the disk copy, so an erased file is gone from both.

## 6. Cloudflare cache for static assets

Prod already runs through Cloudflare. What is still needed:

1. **Browser Cache TTL → "Respect existing headers"** (zone setting). Today the zone rewrites cacheable responses
   that have a low or missing max-age to `max-age=14400`: `sw.js` and `/assets` 404s were measured with it. A cached
   404 for a chunk during a deploy can break the app for 4 h in that browser.
2. **App change:** the `/assets` 404 handler sends `Cache-Control: no-store`. `sw.js`, `index.html` and the manifest
   send `no-cache` explicitly instead of relying on `max-age=0`.
3. **Cache Rules (explicit, so a dashboard change can't make them drift):**
   - `/assets/*`: eligible for cache, edge TTL "use origin" (1 y immutable);
   - bypass cache for `/api/*`, `/uploads/*`, `/collab/*`, `/mcp*`, `/oauth/*`, `/s/*`, `/auth/*`, `/.well-known/*`.
4. **Tiered Cache** (free, Smart topology) cuts the origin hits after each deploy to roughly one per upper-tier POP.
   No Cache Reserve: the assets are small.
5. **Deploys need no purge:** names are hashed. Old chunks stay on disk for one release
   (existing behaviour), so tabs open across a deploy still load their lazy chunks.

The suite apps' own web hosts follow the same rules if they are served separately (§2.2).

## 7. Backups

### 7.1 Nightly Postgres dumps to R2 (off-site)

- **Bucket:** a separate `notivelo-backups` bucket, not the files bucket. Its token can read and write only that bucket.
  If the account has R2 bucket locks, add a retention lock of 14 days so that a leaked token can't delete recent
  dumps. Check that this is available on the account before relying on it.
- **Job:** extend the existing nightly backup job, which already runs `pg_dump -Fc -n notivelo`. After the local archive:
  1. encrypt the dump with `age` to a public key; the private key is kept offline in Devon's vault, not on the host;
  2. upload it with `rclone copyto` or `aws s3 cp` (endpoint = R2) to `pg/daily/<date>.dump.age`, and on Sundays also
     to `pg/weekly/`;
  3. HEAD it back and compare the size; write the SHA-256 next to it.
- **Retention:** R2 lifecycle rules delete `pg/daily/` after 15 days and `pg/weekly/` after 60 days, matching the
  14 daily / 8 weekly kept locally. Use Standard storage: Infrequent Access has a 30-day minimum, longer than the
  daily retention.
- **Restore test:** monthly. Download the latest dump, decrypt it, then `pg_restore` into a scratch database and check
  the row counts. This follows the existing weekly restore test of the local dump.
- **What leaves the house:** encrypted dumps only. Cloudflare never sees a readable dump.

### 7.2 Files after the move

Once the bytes are in R2, the copy of `files/` in the local archive stops growing and is replaced by a **nightly
mirror from R2 to home disk**: `rclone copy`, which never deletes. A second pass deletes mirror objects that have been
gone from R2 for 30 days.

The mirror is the off-R2 copy of the files, and also the rollback store from §5, since it uses the same key layout.
Deleted files then stay in backups for up to 30 days, which is shorter than today's 8 weekly archives. The privacy
policy already covers that backup retention, but check its wording.

## 8. Native app impact (Apple, Windows, Android: the same behaviour)

| Area | Today | After | Work |
|---|---|---|---|
| Upload | server upload (`nv-api::upload_file`) | direct when `direct`, server upload as fallback | one change in the shared Rust core plus tests (`crates/nv-api/tests/files.rs`). The three platform transports need a PUT without a bearer, with exact headers. |
| Download | GET signed `/uploads/…` | the same request, now answered with 302 to R2 | **each platform transport must follow a cross-host 302 and must not forward `Authorization`**. Downloads carry no bearer today, which is good. Check URLSession (Apple), HttpClient (Windows) and the Android transport in the BDD suites with an R2-backed staging. |
| Picture cache | Apple `MediaCache` keys on the `/uploads/…` path; Windows/Android `Media` | unchanged: keyed on the stable `/uploads` path, not on the presigned URL | none, but no platform may store the presigned URL as a cache key |
| Tauri / Capacitor shells (shipping now) | web code | direct PUT if the CORS rule lists their origin, otherwise the existing fallback | add the origins to CORS (§5 step 1) |
| Offline | files cached locally | unchanged | none |
| App Store privacy | | Cloudflare holds file contents (a processor) | update `legal/privacy.md` and the App Privacy answers if they list processors (Devon approves the wording) |

Per the parity rule, ship the native direct upload in the same release train as the prod switch. The server upload stays
the fallback, so an older native build keeps working; it just costs home bandwidth.

## 9. Costs

R2 prices, from Cloudflare's R2 pricing page, checked 2026-12-21:

- **Storage:** Standard **$0.0185/GB-month**. It was $0.015: pay-as-you-go accounts that started before 2027-01-01
  keep $0.015 until 2027-03-15.
- **Operations:** Class A (writes, lists, copies) **$4.50/million**; Class B (reads, HEAD) **$0.36/million**.
- **Free every month:** 10 GB-month of storage, 1 M Class A, 10 M Class B.
- **Egress:** free. Deletes are free.
- **Infrequent Access:** $0.01/GB-month, $0.01/GB retrieval, 30-day minimum. Not used here.

Assumptions for the operations, so they can be redone once Appendix A has run:

- an average file of 2 MB;
- monthly uploads = 10 % of stored objects, each costing 2 Class A (PUT, COPY) and 2 Class B (HEAD);
- 20 views per upload per month, each 1 Class B with the 1-hour stable URLs (§4.2).

Backups are about 22 dump copies; the line assumes a 1 GB dump, so about 22 GB.

| Stored files | Objects | Storage | Class A | Class B | Backups (≈22 GB) | **Total / month** |
|---|---|---|---|---|---|---|
| Now (assumed under 10 GB; pending §3) | < 5 k | $0 (free tier) | $0 | $0 | ≤ $0.41 (files + dumps above the free 10 GB) | **≈ $0.25–0.45** |
| 50 GB | 25 k | 40 GB × 0.0185 = $0.74 | 5 k: $0 | 55 k: $0 | $0.41 | **≈ $1.15** |
| 500 GB | 250 k | 490 GB × 0.0185 = $9.07 | 50 k: $0 | 0.55 M: $0 | $0.41 | **≈ $9.50** |
| 5 TB (5,000 GB) | 2.5 M | 4,990 GB × 0.0185 = $92.32 | 0.5 M: $0 | 5.5 M: $0 | $0.41 | **≈ $93** |

- **Without the stable URLs** of §4.2, every render is a read. At 5 TB with, for example, 50 M reads a month, that is
  $14.40 more. Still small, but this is the main reason for fix 3 in §1.
- **Cloudflare cache, Tiered Cache, Cache Rules:** $0 on the current plan.
- **Saved:** home upload bandwidth for every file byte. Today every picture view and every attachment download leaves
  through the home uplink.
- The suite contract set a review point at about 100 GB stored. At the prices above, 100 GB is about $1.70/month,
  so cost alone doesn't argue against R2 at that size.
- At 5 TB, storage is about 99 % of the bill. Moving rarely opened blobs to Infrequent Access only pays off for files
  untouched for more than about 2 months and opened less than once a month. Leave it out until there is data.

## 10. When Cloudflare Stream would be worth adding

Stream costs **$5 per 1,000 minutes stored per month** (prepaid), **$1 per 1,000 minutes delivered**, and ingest and
encoding are free. Plain MP4 on R2 costs only storage: for example, 1 hour of 1080p at about 4 Mb/s is about 1.8 GB,
about $0.03/month. The same hour on Stream is 60 minutes stored, $0.30/month, plus delivery.

Add Stream only when **all** of these are true:

1. there is inline video playback in pages (§4.2 item 4) and people actually watch, not just download;
2. the upload cap is raised well above 25 MB, so phone recordings of minutes or more are allowed;
3. the playback problems Stream fixes show up:
   - HEVC `.mov` files that don't play on Windows or Android;
   - full-size files that are slow on mobile data and need adaptive bitrate;
   - no poster frames or thumbnails;
4. video is a noticeable share of stored bytes or of support complaints. Rough trigger: more than 10 % of bytes, or more
   than about 2,000 minutes of video (about $10/month on Stream).

Until then, MP4/WebM from R2 with `Range` is enough. If Stream is added:

- keep the original in R2 (it is the source of truth and the export);
- send only videos to Stream, with **signed playback tokens** issued by the home server after `canReadFile`, so the
  access model is unchanged;
- show Stream's player or HLS in all three native apps as well (parity).

## 11. Risks

| Risk | Mitigation |
|---|---|
| Switching to R2 without copying the content keys added since v1.5.91 makes those files 404 | §5 copy + `FallbackStore` + verify gate. Never set `STORAGE_PROVIDER=r2` alone. |
| R2 or Cloudflare outage: files unreadable (the app still works) | the nightly mirror at home; rollback = env flip (§5.6). The app already shows a broken-image placeholder. |
| Leaked R2 token | one token per bucket and environment, in 0400 files (never env values or chat); rotate on suspicion; the backup bucket has its own token and, if available, a retention lock |
| The **suite contract shares one bucket** per environment across apps, so one app's token can delete another app's objects (R2 tokens are per bucket, not per prefix) | proposed: **one bucket per app per environment** (buckets are free up to 100 k). This changes the suite storage contract and is Devon's decision; until then, keep the shared bucket and per-app prefixes. |
| A presigned URL is forwarded to someone else | valid at most 2 h, served `private`; the same exposure as forwarding a signed `/uploads` link today, which lasts up to 12 h |
| Erasure: deleted files survive in the mirror and the backups | erased from R2 within about 2 h (existing sweep); the mirror prunes after 30 days; check the privacy policy wording |
| Price change ($0.015 → $0.0185) or future changes | costs are dominated by storage and stay small up to 500 GB; the S3 abstraction allows a move to B2 or S3 |
| Data location: files now sit with Cloudflare | use a location hint near home (or an EU jurisdiction if Devon wants one); add Cloudflare as a processor in the privacy policy |
| Browser Cache TTL keeps a broken 404 or old `sw.js` for 4 h | §6 items 1 and 2 |
| Native transport sends a bearer to R2 on redirect, or doesn't follow the redirect | downloads carry no bearer; BDD check on each platform against R2-backed staging before prod |
| CORS missing for a shell origin | the server-upload fallback already handles it (it is slower, not broken) |
| Cloudflare's CDN terms on video | video is served from R2 presigned URLs (not through the cached zone); for heavy video use Stream (§10) |

## 12. Phased PR list

Each PR is small, keeps disk as the default, and leaves prod unchanged until P7.

| # | PR | Scope | Prod effect |
|---|---|---|---|
| P1 | This plan | docs | none |
| P2 | Cache headers | `/assets` 404 → `no-store`; `sw.js`, `index.html`, manifest → `no-cache`; test in `tests/` | none visible |
| P3 | Stable presigned GETs | hour-aligned `X-Amz-Date`, 2 h expiry, 302 cacheable `private` up to the URL's expiry; `mockS3` Range/206 test | none until R2 |
| P4 | Copy tool + FallbackStore | `storage-migrate.ts --copy-to r2|local`, `STORAGE_FALLBACK`, fallback-hit counter, demo/BDD through `storeBlob()`; tests with the mock S3 | none (off by default) |
| P5 | Native direct upload | `crates/nv-api` presign/PUT/commit with fallback; transport PUT without bearer; redirect checks in the Apple/Windows/Android BDD | ships to TestFlight/builds; inert until R2 |
| P6 | Backups to R2 | script and runbook in `deploy/` and the cutover runbook (age-encrypted dump, upload, verify, lifecycle, monthly restore test) | homelab change, run by the executor |
| P7 | Staging cutover runbook | file-storage.md: the §5 steps, CORS with shell origins, rollback; run on staging | staging on R2 |
| P8 | Prod cutover | the same runbook on prod after a week on staging; Devon's OK | prod files on R2 |
| P9 | Cleanup | remove `FallbackStore` after 30 days; delete the disk copy (Devon's OK); R2 → home mirror on a timer | — |
| P10 | Cloudflare dashboard | Browser Cache TTL, Cache Rules, Tiered Cache (§6), recorded in `deploy/README.md` | edge caching settings |
| P11 (later) | Inline video / bigger files | `INLINE_TYPES` for mp4/webm, player retry, cap above 25 MB with multipart; Stream only past §10's triggers | product decision |

The suite apps follow in their own repos (§2.2), after P8 has proven the pattern:

| # | Repo | Scope |
|---|---|---|
| S1 | suite-files | `S3BlobStore` behind `BlobStore`: range GET, presigned GET for downloads and signed URLs, S3 multipart for tus, copy-on-commit, thumbnails, GC/purge/erasure as deletes; the same copy → verify → dual-read → cutover runbook |
| S2 | suite-docs | an R2 `AssetStore` (the `assets.storage` column already allows a second backend) |
| S3 | suite (contract) | accept `local` and `disk`; decide on one bucket per app or a shared one (§11) |
| S4 | suite-sheets, suite-slides | nothing until their picture `bytea` makes the dumps heavy |

## Appendix A. Read-only measurement (homelab executor)

Run on the prod app host, in the prod deploy directory. Nothing below writes. The output is sizes and counts only.
Paste back only the numbers.

```sh
cd /opt/noteapp/prod

# 1. Which store is configured (prints names and non-secret values only)
grep -E '^(STORAGE_PROVIDER|S3_REGION|S3_PREFIX)=' .env || echo "STORAGE_PROVIDER unset (local)"

# 2. Bytes and files on disk
du -sb data/files | cut -f1
find data/files -type f | wc -l
find data/files -type f -printf '%s\n' | sort -n | tail -10 | awk '{printf "%.1f MB\n", $1/1048576}'

# 3. Database figures (read-only session)
PGURL="$(cat /etc/notivelo/pg-prod.url)"
psql "$PGURL" -v ON_ERROR_STOP=1 -X -A -F ' | ' <<'SQL'
SET default_transaction_read_only = on;
SET search_path = notivelo;
SELECT 'rows', count(*), pg_size_pretty(sum(size)::bigint) FROM files;
SELECT 'legacy rows', count(*), pg_size_pretty(coalesce(sum(size),0)::bigint) FROM files WHERE sha256 IS NULL;
SELECT 'blobs', count(*), pg_size_pretty(sum(size)::bigint) FROM file_blobs WHERE refs > 0;
SELECT 'largest MB', round(size/1048576.0, 1) FROM file_blobs ORDER BY size DESC LIMIT 10;
SELECT 'bucket', CASE WHEN size < 102400 THEN '<100KB' WHEN size < 1048576 THEN '<1MB' WHEN size < 5242880 THEN '<5MB'
       WHEN size < 26214400 THEN '<25MB' ELSE '>=25MB' END AS b, count(*), pg_size_pretty(sum(size)::bigint)
  FROM files GROUP BY b ORDER BY b;
SELECT 'by kind', CASE WHEN ext IN ('.mp4','.mov','.webm') THEN 'video'
       WHEN ext IN ('.png','.jpg','.jpeg','.gif','.webp','.avif','.heic') THEN 'image'
       WHEN ext = '.pdf' THEN 'pdf' ELSE 'other' END AS k, count(*), pg_size_pretty(sum(size)::bigint),
       round(100.0 * sum(size) / (SELECT sum(size) FROM files), 1) AS pct_bytes
  FROM files GROUP BY k ORDER BY k;
SELECT 'uploads last 30 days', count(*), pg_size_pretty(coalesce(sum(size),0)::bigint) FROM files
  WHERE created_at >= to_char(now() - interval '30 days', 'YYYY-MM-DD');
SQL

# 4. Backup sizes
ls -l /mnt/noteapp-backups/prod/daily/ | tail -3 | awk '{print $5}'
```

### Suite apps (run on their host, in each app's deploy directory)

```sh
# Set BLOB_ROOT, ASSET_DIR and PGURL from each app's own .env / compose file first (paths only, no secrets printed).
# Files: blob totals, count, largest 10
du -sb "$BLOB_ROOT"/blobs "$BLOB_ROOT"/staging 2>/dev/null | cut -f1
find "$BLOB_ROOT"/blobs -type f | wc -l
find "$BLOB_ROOT"/blobs -type f -printf '%s\n' | sort -n | tail -10 | awk '{printf "%.1f MB\n", $1/1048576}'
# Docs: picture directory
du -sb "$ASSET_DIR" | cut -f1; find "$ASSET_DIR" -type f | wc -l
# Sheets / Slides: picture bytes held in Postgres
psql "$PGURL" -X -A -c "SET default_transaction_read_only=on; SELECT pg_size_pretty(sum(octet_length(bytes))::bigint), count(*) FROM suite_sheets.doc_images;"
psql "$PGURL" -X -A -c "SET default_transaction_read_only=on; SELECT pg_size_pretty(sum(octet_length(bytes))::bigint), count(*) FROM suite_slides.assets;"
```

Video share for Files: count and sum the sizes of rows whose MIME type starts with `video/`, from the Files metadata
table (name it from the Files schema; read-only session as above).
