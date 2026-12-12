# Core additions for Apple left14 (additive; server routes already exist)

All on `Core` (uniffi), blocking, so call them off the main thread. No existing call or record changed.

- `exportWorkspace(workspaceId) -> DataExportFile {bytes, filename}`: `GET /workspaces/:id/export`. Owners and admins (403 otherwise), 6 an hour (429). Same in-memory 512 MB cap and file-name handling as `exportMyData`; default name `notivelo-workspace.zip`.
- `importWorkspace(zip: bytes) -> ImportedWorkspaceInfo {workspaceId, name}`: `POST /workspaces/import`, the zip as the raw body (octet-stream through the transport's `upload`; the server reads any content type). Server limits: 100 MB, 3 an hour. Refresh `workspaces()` afterwards.
- `reportClientError(kind, message, stack?, source?, version?, userAgent?)`: `POST /client-errors` (server only logs). `kind` is `error`, `unhandledrejection` or `react`.

Tests: `crates/nv-api/tests/account.rs` (`workspace_export_import_and_error_reports`).
