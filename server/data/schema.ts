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
  /** The Universal Core's `sub` once linked (migration 035); unique when set. */
  external_sub: string | null;
  external_linked_at: Iso | null;
  /** Display language, first day of week and clock (migration 047); null = follow the device. */
  locale: string | null;
  first_day_of_week: number | null;
  time_format: string | null;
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
  /** The core org a membership came from (migration 035); null = added inside Notivelo. */
  via_org: string | null;
  /** Migration 039: the core membership_version this row was built from (`core` mode), and when. */
  membership_version: number | null;
  synced_at: Iso | null;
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

// ── Core identity (migration 035, server/data/identity, server/data/webhooks) ──

export interface OrgWorkspacesTable {
  org_id: string;
  workspace_id: string;
  org_name: string | null;
  created_at: Iso;
  /** Migration 039 (docs/design/core-org-authority.md): 'team' | 'personal' (default 'team'). */
  kind: string | null;
  org_version: number | null;
  org_status: string | null;
  /**
   * How the mapping came about: kept | personal_map | personal_new | created | auto, or null (POST /admin/core-links).
   * Also personal_erased: the mark account.deleted leaves on a personal org of the erased owner whose workspace stays
   * for other people (data/accountDeletions/repo.ts markErasedOwner). The closed-org retention never deletes a
   * workspace that carries it.
   */
  mapped_by: string | null;
  synced_at: Iso | null;
  /** Migration 040: when the core closed the org (org.closed); the retention job deletes the workspace 30 days later. */
  closed_at: Iso | null;
}

export interface OidcLoginStatesTable {
  state_hash: string;
  browser_hash: string;
  verifier: string;
  nonce: string;
  return_to: string;
  created_at: Iso;
  expires_at: Iso;
}

export interface BffSessionsTable {
  id: string;
  token_hash: string;
  user_id: string;
  core_sub: string;
  core_sid: string | null;
  refresh_enc: string | null;
  id_token_enc: string | null;
  access_expires_at: Iso;
  /** JSON text. */
  claims: string | null;
  user_agent: string | null;
  created_at: Iso;
  last_seen_at: Iso;
  expires_at: Iso;
  revoked_at: Iso | null;
}

export interface CoreRevocationsTable {
  /** Autoincrement (bigserial / identity on Postgres). */
  id: number;
  sub: string;
  sid: string | null;
  revoked_at: Iso;
}

export interface CoreMembershipsTable {
  sub: string;
  org_id: string;
  org_kind: string | null;
  org_name: string | null;
  status: string;
  org_role: string;
  /** JSON array text. */
  roles: string;
  membership_version: number;
  synced_at: Iso;
  /** Migration 039: the core's display_name (null when unset); for members without a Notivelo account. */
  display_name: string | null;
}

export interface CoreMembershipSyncsTable {
  sub: string;
  synced_at: Iso;
}

export interface CoreEntitlementsTable {
  org_id: string;
  plan: string | null;
  version: number;
  /** JSON object text. */
  ent_values: string;
  synced_at: Iso;
}

export interface CoreWebhookEventsTable {
  id: string;
  type: string;
  received_at: Iso;
  /** Migration 039: the inbox (raw JSON body, status received | applied | ignored | failed; null = before 039). */
  payload: string | null;
  org_id: string | null;
  subject: string | null;
  status: string | null;
  attempts: number | null;
  processed_at: Iso | null;
  error: string | null;
  next_attempt_at: Iso | null;
}

/** Migration 051: requests to delete an account, on record (server/identity/deletionRequests.ts). Holds a sub. */
export interface CoreDeletionRequestsTable {
  deletion_id: string;
  sub: string;
  account_version: number | null;
  requested_at: Iso | null;
  /** The account service's final_at. Can lie in the past while the request is still pending. */
  planned_at: Iso | null;
  status: 'pending' | 'cancelled' | 'ended';
  source: string;
  received_at: Iso;
  closed_at: Iso | null;
  checked_at: Iso | null;
  check_error: string | null;
}

/** MCP gateway D′ grants (migration 046; server/mcpGateway/). One per user; the refresh token is sealed. */
export interface McpGatewayGrantsTable {
  user_id: string;
  sub: string;
  refresh_enc: string;
  /** JSON {"docs":"write",…}. */
  apps: string;
  created_at: Iso;
  updated_at: Iso;
  refreshed_at: Iso | null;
  refresh_lock_id: string | null;
  refresh_lock_until: Iso | null;
}

/** Migration 044: core account erasure tasks (server/identity/accountErasure.ts). */
export interface CoreAccountDeletionsTable {
  deletion_id: string;
  sub: string | null;
  status: 'open' | 'erased' | 'confirmed' | 'closed' | 'failed';
  result: 'erased' | 'no_data' | null;
  /** JSON object text (ints). */
  counts: string | null;
  deleted_at: Iso | null;
  erase_by: Iso | null;
  source: string;
  attempts: number;
  /**
   * When to try again. '9999-12-31T00:00:00.000Z' is a sentinel (accountDeletions/repo.ts KEPT_UNTIL): the task is erased,
   * keeps a workspace (a kept: entry in org_ids) and must not be confirmed. Never reset it by hand: this server would put
   * it back, but a server from before the sentinel would confirm the task.
   */
  next_attempt_at: Iso | null;
  last_error: string | null;
  received_at: Iso;
  erased_at: Iso | null;
  confirmed_at: Iso | null;
  /**
   * Migration 045: JSON array, cleared with `sub`. Plain entries are org ids (the personal orgs found). Tagged entries
   * (an older server reads them as org ids that match nothing): key:<org> a key of the core's former_member_ids,
   * pid:<org> the event's personal_org_id, owned:<org> the sub's own, clear:<org> | clear:ws:<workspace> nobody else was
   * found in it, kept:shared:<org> | kept:shared:ws:<workspace> | kept:unknown:<org> kept and not confirmed, alone:<org>
   * nobody else was found in a workspace kept as unknown (what the operator's `delete` needs), begun:1 one of the
   * sub's accounts is already deleted (docs/design/core-account-erasure.md).
   */
  org_ids: string | null;
}

export interface WebhookSubscriptionsTable {
  id: string;
  workspace_id: string;
  url: string;
  secret_enc: string;
  /** JSON array text. */
  events: string;
  description: string | null;
  active: number;
  created_by: string | null;
  created_at: Iso;
  disabled_reason: string | null;
}

export interface WebhookDeliveriesTable {
  id: string;
  subscription_id: string;
  event_id: string;
  event_type: string;
  payload: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  next_attempt_at: Iso | null;
  last_status: number | null;
  last_error: string | null;
  created_at: Iso;
  delivered_at: Iso | null;
}

// ── Catch up (migration 036, server/data/catchup/repo.ts) ──
export interface FollowLevelsTable {
  id: string;
  user_id: string;
  workspace_id: string;
  notebook_id: string | null;
  page_id: string | null;
  level: 'all' | 'catchup' | 'muted';
  updated_at: Iso;
}
export interface CatchupCursorsTable {
  user_id: string;
  workspace_id: string;
  scope_id: string;
  caught_up_at: Iso;
  caught_up_id: string;
  updated_at: Iso;
}
export interface PageSeenTable {
  user_id: string;
  workspace_id: string;
  page_id: string;
  seen_at: Iso;
  marker: Buffer | null;
}
export interface PageClientsTable {
  page_id: string;
  client_id: number;
  user_id: string;
  workspace_id: string;
  first_seen_at: Iso;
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
  bff_sessions: BffSessionsTable;
  core_entitlements: CoreEntitlementsTable;
  core_membership_syncs: CoreMembershipSyncsTable;
  core_memberships: CoreMembershipsTable;
  core_revocations: CoreRevocationsTable;
  core_webhook_events: CoreWebhookEventsTable;
  core_account_deletions: CoreAccountDeletionsTable;
  core_deletion_requests: CoreDeletionRequestsTable;
  mcp_gateway_grants: McpGatewayGrantsTable;
  oidc_login_states: OidcLoginStatesTable;
  org_workspaces: OrgWorkspacesTable;
  webhook_deliveries: WebhookDeliveriesTable;
  webhook_subscriptions: WebhookSubscriptionsTable;
  catchup_cursors: CatchupCursorsTable;
  follow_levels: FollowLevelsTable;
  page_clients: PageClientsTable;
  page_seen: PageSeenTable;
}
