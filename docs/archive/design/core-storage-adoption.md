# Adopting `@core/storage` (uploads → S3)

Status: plan, 2026-12-08. The package is built to [ADR-070](https://github.com/devswartz/church-platform/blob/int/v2.2/docs/04-decisions/ADR-070-shared-file-storage.md) on Church Platform branch `feat/notivelo-storage`. The core owner reviews and merges it. ADR-070 is still **proposed**.

## Today (origin/main)
- Bytes are stored at `$DATA_DIR/files/<id><ext>` (`server/routes/files.ts`). Metadata is in the SQLite `files` table: `id`, `workspace_id` (nullable), `page_id`, `template_id`, `name`, `ext`, `mime`, `size`, `created_by`, `created_at`.
- `id` is 32 random hex characters (`crypto.randomBytes(16)`), **not** a UUID. Workspace ids are v4 UUIDs.
- Files are served at `/uploads/<id><ext>`. Each request needs an HMAC link (`u`, `e`, `s`; `shared/fileLinks.ts`) and passes `canReadFile` (page, share, template, workspace, locked pages). Uploads are capped at 25 MB. `SAFE_TYPES`/`INLINE_TYPES` hold the allow-list, and responses carry `nosniff`, `CSP: sandbox` and `attachment`.
- The workspace export (`server/export.ts`) reads the files from disk.

## When
**After** the Postgres DB cutover and its rollback window (ADR-070 item 10, ADR-068). Storage is not on the cutover path. During the DB move, files stay on disk and the `files` rows move to Postgres unchanged.

## Mapping
| Notivelo | `@core/storage` |
|---|---|
| bucket | `productivity-files`, with its own credentials and SSE |
| key | `{workspace_id}/notivelo/{file id}`. Legacy 32-hex ids are kept as they are (the package accepts them for legacy objects only). New files get a UUIDv7 |
| `ext` and `name` | stay in the `files` row, never in the key. `Content-Disposition` is built from the row |
| 25 MB cap, `SAFE_TYPES` | `AppStorage` kinds, e.g. `attachment` (25 MB; the allow-listed types) and `image` (the inline raster types) |
| `canReadFile` + HMAC link | unchanged. The app checks first, then serves through the app (kept for `<img>` links in notes), or returns `signedDownload` (300 s) where a redirect works |
| delete page or workspace | row status (trash, 60 days). The purge job calls `erase(id)`, which removes all versions |
| `files` row additions | `sha256`, `version`, `status`, `data_owner`, `sensitivity` (ADR-070 item 8, ADR-073) |

## Steps
1. Add `@core/storage` and a `FileStore` seam in `server/routes/files.ts`. It uses `LocalDiskObjectStore` over the current folder, so there is no behaviour change. Upload, serve, export and the purge job all go through `OrgStorage`.
2. Copy `/data/files/<id><ext>` to `productivity-files/{workspace_id}/notivelo/<id>`, keeping the same ids. Record the SHA-256 in the row. The job can be re-run, and a dry run compares the counts and hashes.
3. Run `findOrphans` per workspace. It only reports: files with no row and rows with no file.
4. Switch the adapter to `S3ObjectStore` behind a config flag, and keep the disk copy for the rollback window.
5. Serve images through the app at first, then move to signed redirects where clients follow them. Signed URLs never go in logs or events.
6. Retire the disk copy with Devon's OK.

## Open points
- **Template and personal files** with `workspace_id` NULL need an org for the key prefix. Proposal: the owner's personal workspace (core personal org).
- **Legacy id form**: ADR-070 item 2 keeps legacy ids, but its key lint says `{uuid}/{app}/{uuid}`. The package accepts 32-hex legacy ids, and this is raised with the core owner.
- **S3 server**: SeaweedFS 4.57 (Apache-2.0), selected on condition that the T1–T16 prototype passes; every must-test passed on 2026-12-08 (`core/packages/storage/PROTOTYPE.md`). `productivity-files` uses SSE-S3 (server KEK) and its own scoped credential. Envelope encryption and object lock apply only to `files-restricted` and `exports`, so Notivelo uploads need neither. A Notivelo workspace export stored in `exports` would need the envelope codec and the GOVERNANCE lock rules.
- **Desktop and native clients** use the same app endpoints. Nothing calls S3 directly.
