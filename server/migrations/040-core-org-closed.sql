-- N3 (docs/design/core-org-authority.md): the org.closed retention clock (owner decision Q10). A workspace whose core
-- org is closed is read-only at once; its content is deleted 30 days after closed_at by the retention job
-- (server/identity/orgRetention.ts, core mode only). Additive; unused while WORKSPACE_AUTHORITY is local or shadow.
ALTER TABLE org_workspaces ADD COLUMN closed_at TEXT;
