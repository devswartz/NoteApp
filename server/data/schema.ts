// Table types for the repositories (server/data/<domain>/repo.ts). Added domain by domain as each moves
// behind a repository; the SQL schema itself still lives in server/migrations/. A table lists the columns the
// repositories use so far, not necessarily all of them.
//
// Column types follow what SQLite returns today: ISO-8601 strings for times, 0/1 integers for flags,
// JSON as text. Repositories convert at their boundary, so callers see the same shapes on Postgres.

/** ISO-8601 UTC timestamp stored as text (timestamptz on Postgres). */
type Iso = string;

export interface UsersTable {
  id: string;
  /** COLLATE NOCASE: equality is case-insensitive (citext on Postgres). */
  email: string;
  name: string;
  password_hash: string;
  color: string;
  created_at: Iso;
  email_verified_at: Iso | null;
  default_workspace_id: string | null;
  workspace_order: string | null;
}

export interface RefreshTokensTable {
  id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  created_at: Iso;
  expires_at: Iso;
  used_at: Iso | null;
  revoked_at: Iso | null;
  user_agent: string | null;
  replacement_enc: string | null;
}

export interface EmailVerificationsTable {
  user_id: string;
  email: string;
  token_hash: string;
  created_at: Iso;
  expires_at: Iso;
}

export interface WorkspaceMembersTable {
  workspace_id: string;
  user_id: string;
  role: string;
  joined_at: Iso;
}

export interface WorkspaceInvitesTable {
  workspace_id: string;
  /** COLLATE NOCASE. */
  email: string;
  role: string;
  invited_by: string;
  created_at: Iso;
  token_hash: string | null;
  expires_at: Iso | null;
  grants: string | null;
}

export interface PageInvitesTable {
  page_id: string;
  /** COLLATE NOCASE. */
  email: string;
  can_edit: number;
  invited_by: string;
  token_hash: string;
  expires_at: Iso | null;
  created_at: Iso;
}

export interface NotebooksTable {
  id: string;
  workspace_id: string;
}

export interface SectionsTable {
  id: string;
  notebook_id: string;
}

export interface PagesTable {
  id: string;
  section_id: string;
}

export interface LockUnlocksTable {
  family_id: string;
  user_id: string;
  created_at: Iso;
  expires_at: Iso;
}

export interface LockDevicesTable {
  id: string;
  user_id: string;
  family_id: string;
}

export interface OAuthGrantsTable {
  id: string;
  user_id: string;
  revoked_at: Iso | null;
}

export interface OAuthTokensTable {
  id: string;
  grant_id: string;
  revoked_at: Iso | null;
}

export interface Schema {
  users: UsersTable;
  refresh_tokens: RefreshTokensTable;
  email_verifications: EmailVerificationsTable;
  workspace_members: WorkspaceMembersTable;
  workspace_invites: WorkspaceInvitesTable;
  page_invites: PageInvitesTable;
  notebooks: NotebooksTable;
  sections: SectionsTable;
  pages: PagesTable;
  lock_unlocks: LockUnlocksTable;
  lock_devices: LockDevicesTable;
  oauth_grants: OAuthGrantsTable;
  oauth_tokens: OAuthTokensTable;
}
