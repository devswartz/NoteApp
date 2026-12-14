# File storage: disk or S3-compatible (R2) — WORK IN PROGRESS

Status: design notes while the implementation is being written (branch casa/10100ca5-r2-s3-file-storage-backe).

## Env (suite-wide contract)
- STORAGE_PROVIDER=r2|s3|b2|local (default local = disk under $DATA_DIR/files)
- S3_ENDPOINT, S3_REGION=auto, S3_BUCKET, S3_PREFIX=notivelo/, S3_FORCE_PATH_STYLE=false
- S3_ACCESS_KEY_ID_FILE, S3_SECRET_ACCESS_KEY_FILE (files, mode 0400)

## Plan / decisions so far
- server/storage/objectStore.ts: self-contained interface (put, get, head, delete, copy, presignPut, presignGet),
  DiskStore + S3Store (own SigV4 signer on node:crypto + fetch, no new dependency).
- Keys: <S3_PREFIX>sha256/<ab>/<hash>; staging for presigned uploads at <S3_PREFIX>uploads/<uploadId>
  (R2 lifecycle rule deletes leftovers after 1 day; disk sweep does the same).
- Migration 042-file-storage.sql + pg twin: files.sha256 (NULL = legacy $DATA_DIR/files/<id><ext>),
  file_blobs(sha256, size, refs, created_at), file_usage(user_id, bytes, files); triggers on files keep refs and
  usage exact through every delete path (workspace/template/account cascades). A sweep deletes blobs with refs<=0
  (in-process per-hash lock against a concurrent commit).
- Metering: dedup bytes count for every user (logical size); not counting would leak that someone else holds the file.
- Presign: POST /api/workspaces/:id/files/presign {name,size,sha256,pageId?} -> signed PUT to the staging key with
  x-amz-checksum-sha256 signed in + an HMAC commit token; POST /api/files/commit {token}: HEAD staging (size +
  checksum), copy to the content key if missing, insert the files row, delete staging. Client always uploads
  (proof of possession; no "already have it" shortcut).
- Download: after the existing signature + canReadFile checks, s3 redirects 302 to a 5-minute presigned GET
  with response-content-type/disposition; local keeps streaming with the same headers.
- Touchpoints to port off FILES_DIR: accounts.ts, bddFixture.ts, data/templates/core.ts, demoContent.ts,
  export.ts, identity/orgRetention.ts, onenote.ts, routes/workspaces.ts, userExport.ts.
