# File storage: disk or S3-compatible (Cloudflare R2)

Uploaded files (pictures and attachments) are stored either on the server's data volume (default) or in an
S3-compatible bucket: Cloudflare R2 for prod and staging, but AWS S3 and Backblaze B2 work the same way. Disk stays
the default, so local and self-hosted deployments change nothing.

Code: `server/storage/objectStore.ts` (the store interface, `DiskStore`, `S3Store` and its SigV4 signer),
`server/storage/files.ts` (keys, refcounts, the sweep), `server/storage/migrate.ts` and `scripts/storage-migrate.ts`
(moving old files), `server/routes/files.ts` (upload, direct upload, download), `src/editor/upload.ts` (web client),
migration `042-file-storage.sql` plus its PG twin `pg/042-file-storage.sql`.

## Configuration

These follow the suite-wide storage contract shared by all the apps.

| Variable | Default | Meaning |
|---|---|---|
| `STORAGE_PROVIDER` | `local` | `local` = disk under `$DATA_DIR/files`. `r2`, `s3`, `b2` = an S3-compatible bucket (they all use the same code; the name only documents which service it is). |
| `S3_ENDPOINT` | (required for buckets) | e.g. `https://<account id>.r2.cloudflarestorage.com` |
| `S3_REGION` | `auto` | R2 uses `auto`; S3/B2 need their real region. |
| `S3_BUCKET` | (required for buckets) | The environment's bucket. It is **shared by every suite app** in that environment. |
| `S3_PREFIX` | `notivelo/` | Every key Notivelo writes is under it, which keeps the apps apart in the shared bucket. Refcounts and the sweep only cover keys under this prefix. |
| `S3_FORCE_PATH_STYLE` | `false` | `true` = `https://endpoint/bucket/key` (MinIO and the test mock); `false` = `https://bucket.endpoint/key`. |
| `S3_ACCESS_KEY_ID_FILE` | | Path to a file holding the access key ID (mode 0400). |
| `S3_SECRET_ACCESS_KEY_FILE` | | Path to a file holding the secret access key (mode 0400). |

Keys are read from files, never from env values, so they don't show up in `docker inspect` or in the process environment.
The server refuses to start when `STORAGE_PROVIDER` is a bucket and a variable or key file is missing.

## Key layout

```
<S3_PREFIX>sha256/<first 2 hex>/<sha256 hex>      stored files, content-addressed
<S3_PREFIX>uploads/<uploadId>                     direct uploads waiting for their commit (staging)
```

For example `notivelo/sha256/3f/3f9a…c2`. On disk the same keys sit under `$DATA_DIR/files/`. Files uploaded before
migration 042 stay at `$DATA_DIR/files/<id><ext>` until the migration script moves them (see below). Rows with
`files.sha256` NULL are those old files and are still served from there.

## Schema, refcounts, metering (migration 042, SQLite and PG twin)

- `files.sha256`: the content hash. Many rows can share one object.
- `file_blobs(sha256, size, refs, created_at, pinned_until)`: one row per stored object. Triggers on `files` (insert, delete,
  re-hash, change of owner) keep `refs` exact on every path, including the cascades from deleting a workspace, a
  template or an account. Application code never adjusts counts.
- `file_usage(user_id, bytes, files)`: per-user metering, kept by the same triggers. It is backfilled from the existing rows.

**Dedup decision.** Identical content is stored once (one object, `refs` = the number of rows). Metering counts a
deduplicated file **in full for every uploader** (logical bytes, not bytes stored). If a second uploader paid nothing,
anyone could test whether some other user already holds a given file (a cross-tenant leak). It would also make a user's
quota depend on other people's deletions. The saving shows up in storage cost (R2 holds one copy) and not in anyone's
quota. The client always uploads the bytes; there is no "already stored, skip the upload" shortcut, for the same reason.

When an account is deleted, the files that stay (in shared workspaces) are re-assigned to the deleted-user stand-in, and the
owner-change trigger moves their bytes with them.

## Deletion and erasure

Deleting rows (a file, a page deleted forever with its files, a workspace, a template, an account, org retention) only lowers `refs`. The sweep
(`sweepBlobs`) then deletes every object with `refs <= 0` from the store and drops its `file_blobs` row. It runs right
after each such deletion (`sweepSoon`), hourly (to catch anything a crash interrupted), and at start-up. It also removes
staging uploads older than a day.

Races: a writer **pins** the blob (`pinned_until` = now + 1 h) before it stores the object, and both the writer and the
sweep take a per-hash lock. So the sweep can't delete an object between a writer's put and its `files` insert. Nothing
clears the pin early, so **a file deleted within an hour of its upload is erased from the store at the first sweep after
its pin expires**: at most about 2 hours after the deletion (the hourly sweep). After that, nothing of it is left in
the bucket. Older files go immediately.

Per blob the sweep works in this order, inside the per-hash lock: check again that the row has `refs <= 0` and no pin,
delete the object, then delete the row. A failed object delete leaves the row, and the next sweep retries; a crash
between the two steps repeats a harmless delete. The row is the only record of an object waiting to be removed, so it
never goes first. A template copy, which adds a `files` row for existing content without an upload, first checks that
the content still has a reference (docs/design/delete-forever-files.md, section 3).

## Uploads

**Through the server (always available).** `POST /api/workspaces/:id/files` and the legacy `POST /api/uploads` take the
raw bytes as before. The server hashes them, stores the object if it is new and inserts the row. This is the only path
on disk storage, and the fallback on a bucket.

**Direct to the bucket (STORAGE_PROVIDER = a bucket).** The bytes don't pass through the server:

1. `GET /api/files/storage` → `{ provider, direct, maxBytes }`. The web client uses the direct flow when `direct` is true.
2. `POST /api/workspaces/:id/files/presign { name, size, sha256, pageId? }`: the same membership and role checks as an upload
   (editor or above; 404 for non-members, 403 for viewers, 413 over 25 MB). It returns a presigned `PUT` to the staging key,
   valid 15 minutes, with `x-amz-checksum-sha256` as part of the signature, so the bucket itself refuses any other
   bytes. It also returns a stateless HMAC commit token (user, workspace, page, name, size, hash, upload ID; valid 1 h).
3. The client `PUT`s the bytes with exactly the returned headers.
4. `POST /api/files/commit { commitToken }`: the server checks the token and that the user may still write there. It
   HEADs the staging object (size must match; the store's SHA-256 must match, read back from the object if the store
   can't report it), copies it to the content key if that object doesn't exist yet, inserts the row and deletes the
   staging object. Errors: 400 (bad or expired token), 403 (access lost), 409 (nothing uploaded yet), 422 (size or hash
   differ). Committing again returns the same file.

In the native shells (`tauri://`, `capacitor://` origins) the browser may refuse the cross-origin PUT if the bucket's
CORS doesn't list them. `src/editor/upload.ts` then falls back to the server upload, so adding those origins is optional.

## Downloads

Links stay what they were: `/uploads/<id><ext>?…` signed links (shared/fileLinks.ts), with the same checks (401 unsigned,
403 bad or expired signature, 403 when the signer can't see the file). Once allowed:

- disk: the bytes, with `nosniff`, `CSP: sandbox` and `Content-Disposition` as before;
- bucket: **302 to a presigned GET valid 5 minutes**, with `response-content-type`, `response-content-disposition` and
  `response-cache-control` set to the same values, so the bucket serves them with the same safety headers. The bytes come
  from the bucket's own origin, never from ours.

The CSP `connect-src` includes the bucket origin (for the direct PUT); images load through the redirect under `img-src`.

## Deploying (prod and staging)

The shared `deploy/compose.yaml` does not change: a `secrets:` entry pointing at a missing file would break `docker
compose up` for every deployment that doesn't use R2. Each environment that does use it adds an override file next to it,
which compose reads automatically.

1. Key files (one R2 API token per environment, Object Read & Write, scoped to that environment's bucket):

   ```
   /opt/noteapp/prod/secrets/r2_access_key_id
   /opt/noteapp/prod/secrets/r2_secret_access_key
   /opt/noteapp/staging/secrets/r2_access_key_id
   /opt/noteapp/staging/secrets/r2_secret_access_key
   ```

   ```sh
   sudo install -d -m 0750 -o 1000 -g 1000 /opt/noteapp/<env>/secrets
   sudo install -m 0400 -o 1000 -g 1000 /dev/stdin /opt/noteapp/<env>/secrets/r2_access_key_id      # paste, Ctrl-D
   sudo install -m 0400 -o 1000 -g 1000 /dev/stdin /opt/noteapp/<env>/secrets/r2_secret_access_key  # paste, Ctrl-D
   ```

   Compose bind-mounts file secrets with their host owner and mode, so they must belong to UID 1000 (the app user in
   the image).

2. `/opt/noteapp/<env>/compose.override.yaml` (from `deploy/compose.override.r2.example.yaml`):

   ```yaml
   services:
     app:
       secrets: [r2_access_key_id, r2_secret_access_key]
       environment:
         S3_ACCESS_KEY_ID_FILE: /run/secrets/r2_access_key_id
         S3_SECRET_ACCESS_KEY_FILE: /run/secrets/r2_secret_access_key
   secrets:
     r2_access_key_id:
       file: ./secrets/r2_access_key_id
     r2_secret_access_key:
       file: ./secrets/r2_secret_access_key
   ```

3. In `/opt/noteapp/<env>/.env`:

   ```
   STORAGE_PROVIDER=r2
   S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
   S3_REGION=auto
   S3_BUCKET=<the environment's bucket>
   S3_PREFIX=notivelo/
   ```

4. `docker compose up -d` (the update timer's `pull` + `up -d` keeps the override). Check `/api/files/storage` reports
   `"provider":"r2","direct":true`, upload a picture, and open it (the link should redirect to the bucket).
5. Move the old files (next section).

### R2 bucket settings

CORS, for the direct uploads from the web app (Cloudflare dashboard → R2 → bucket → Settings → CORS policy). The bucket
is shared, so merge these origins into whatever the other apps already have:

```json
[
  {
    "AllowedOrigins": ["https://app.notiveloapp.com", "https://staging.notiveloapp.com"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["content-type", "x-amz-checksum-sha256"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

The old hosts (`notes.devswartz.com`, `notes-staging.devswartz.com`) still serve the API but answer page loads with a 301
to the new hosts, so no web page runs there and they don't need to be listed. Adding them does no harm. The native shells
fall back to server uploads (see above); `tauri://localhost` and `capacitor://localhost` can be added to send them
direct as well.

Lifecycle rule: delete objects with prefix `notivelo/uploads/` after 1 day (abandoned direct uploads). The server's sweep
removes them too; the rule is the backstop.

## Migrating existing files

`scripts/storage-migrate.ts` (it ships in the image) moves files from before 042 (`$DATA_DIR/files/<id><ext>`) into the
configured store, content-addressed like new uploads. It runs in the app container, with the app's environment, while the
server keeps running:

```sh
cd /opt/noteapp/<env>
docker compose exec app node --import tsx scripts/storage-migrate.ts --dry-run      # what would move, objects to write
docker compose exec app node --import tsx scripts/storage-migrate.ts                # move, then verify every stored file
docker compose exec app node --import tsx scripts/storage-migrate.ts --verify-only  # check only; changes nothing
```

- For each old row it reads the file, hashes it, pins the blob, writes the object if it isn't there, and reads it back:
  the store's SHA-256 checksum, or the bytes re-hashed. Only then does it set `files.sha256`, which moves the row over.
- **Idempotent**: a moved row is never touched again; running twice only verifies.
- **Source left in place**: nothing under `$DATA_DIR/files/<id><ext>` is deleted. Remove those files by hand once the
  store is trusted (after a backup).
- Verify pass: every row with a hash is checked against its object.
- The last line is `PASS …` (exit 0) or `FAIL: …` (exit 1: an object didn't read back right, or a stored row's object is
  missing or has other content). Rows whose old file was already missing on disk are listed but are not a failure, since
  there is nothing to move.

Runbook: dry run → run → check the line `PASS` → spot-check an old picture in the app → keep `$DATA_DIR/files` until the
next backup cycle has passed.

## Tests

- `tests/object-store.test.ts`: the signer against the AWS SigV4 test vectors, key safety, env parsing, and one contract
  suite run against both `DiskStore` and `S3Store` (the latter against `tests/helpers/mockS3.ts`, an in-process S3 that
  re-checks every signature and the PUT checksum). Also presigned PUT/GET, expiry, rejected signatures.
- `tests/file-storage.test.ts`: disk upload, download, delete with refs and usage; dedup across users (one object,
  metered for both); presign → PUT → commit, including every error case; old rows and the migration (dry run,
  idempotent, source kept, verify catches a missing object); S3 redirect, direct upload, bad checksum, erasure from the
  bucket.
- `tests/e2e/…-file-storage.spec.ts`: upload, download, delete and dedup through the app (disk).
- `tests/authz-audit.test.ts`: the new routes' access rows.
