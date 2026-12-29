// Types shared between the server and the web client.
import type { FileKey } from './fileLinks.ts';

export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export type Visibility = 'shared' | 'private';
export type Priority = 1 | 2 | 3 | 4; // 1 = urgent, 4 = none (Todoist-style)
export type TaskStatus = 'open' | 'done';

/** Day of week, 0 = Sunday … 6 = Saturday (same as Date#getDay). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * Optional refinements of a recurrence rule. All fields are optional, so the
 * original small rules ({ freq: 'day', interval: 1 }, { freq: 'weekday' }) are
 * still valid and mean what they always meant. Math lives in shared/recurrence.ts.
 */
export interface RecurrenceOptions {
  /** freq 'week': repeat on these days (e.g. [1, 4] = Mon and Thu). Default: the due date's weekday. */
  byWeekday?: Weekday[];
  /** freq 'month': day of the month 1–31 (clamped to short months), or -1 for the last day. */
  byMonthDay?: number;
  /** freq 'month': the nth weekday of the month, e.g. { n: 2, weekday: 2 } = 2nd Tuesday; n = -1 is the last. */
  byNthWeekday?: { n: 1 | 2 | 3 | 4 | 5 | -1; weekday: Weekday };
  /** Last allowed occurrence date, YYYY-MM-DD (inclusive). */
  until?: string;
  /** Total number of occurrences in the series (including the first). */
  count?: number;
  /** 'due' (default): next date counts from the current due date. 'completion': from the day it was completed. */
  basis?: 'due' | 'completion';
}

/**
 * Recurrence rule. Kept small and serialisable:
 *   { freq: 'day' | 'week' | 'month' | 'year', interval: n, ...options }
 *   { freq: 'weekday', ...options }  (Mon–Fri)
 */
export type Recurrence =
  | ({ freq: 'day' | 'week' | 'month' | 'year'; interval: number } & RecurrenceOptions)
  | ({ freq: 'weekday' } & RecurrenceOptions);

/** GET /auth/account/deletion-preview: what deleting the signed-in account would do to workspaces. */
export interface AccountDeletionPreview {
  /**
   * Owned and nobody else is in it: deleted. A workspace other people are in is never deleted with an account.
   * `hasOthers` is always false (older servers left it out and could list one others were in; apps read its
   * absence as true).
   */
  deletedWorkspaces: { id: string; name: string; hasOthers?: boolean }[];
  /** Owned, no other owner: the longest-standing admin becomes owner, else the longest-standing member. */
  transferredWorkspaces: { id: string; name: string; newOwnerName: string }[];
  /** Owned together with another owner: that owner carries on. */
  sharedOwnership: { id: string; name: string }[];
  /** Workspaces owned by someone else (as admin, member or viewer): you are removed from them. */
  leftWorkspaces: { id: string; name: string }[];
  /** Private notebooks you created that nobody else can open: deleted with everything in them. */
  privateNotebooks: number;
  /**
   * Private notebooks you created that other people can open (shared with them or with a group they are in): they
   * stay for those people. Absent on older servers, which deleted them (they were counted in `privateNotebooks`).
   */
  keptNotebooks?: number;
  /** Pages shared on their own with someone, inside the notebooks counted in `privateNotebooks`: deleted with them. */
  sharedPagesDeleted?: number;
  /**
   * Only when the identity core is the authority for memberships (docs/design/core-org-authority.md): owned workspaces
   * others still use, which must be handed over (another owner) before the account can be deleted (409
   * core_owned_workspaces). Absent otherwise. With deleteConfirm `shared`: always present; the team workspaces the
   * core refuses the deletion for (the user is their organisation's only owner and others are in it).
   */
  blockedWorkspaces?: { id: string; name: string }[];
  /**
   * shared only: team workspaces of a core organisation the user is alone in. They are not deleted with the account:
   * the core closes the organisation when the account is deleted.
   */
  closingWorkspaces?: { id: string; name: string }[];
  /**
   * How DELETE /auth/account is confirmed (docs/design/account-deletion-reauth.md): `password` (the password in the
   * body, as always) or `reauth` (a recent sign-in at Notivelo ID: accounts created there, and everyone in
   * AUTH_MODE=oidc). Absent from older servers (= password). `shared` (docs/design/shared-account-delete.md): the
   * account is on the shared login and is deleted as a whole, in every app that uses it, on the core's page
   * (`sharedDeleteUrl`); DELETE /auth/account answers 409 delete_at_core.
   */
  deleteConfirm?: 'password' | 'reauth' | 'shared';
  /** shared only: the core's "delete your account" page (absolute URL), opened in the browser. */
  sharedDeleteUrl?: string;
  /** reauth only: the web route that starts the re-authentication (add `&return=<path>`). */
  reauthUrl?: string;
  /** reauth only: how long a re-authentication counts, in seconds. */
  reauthMaxAgeS?: number;
  /** reauth only: until when this sign-in's re-authentication counts (ISO), or null when it doesn't now. */
  reauthValidUntil?: string | null;
}

export interface User {
  id: string;
  email: string;
  name: string;
  color: string;
  /** False until the address is confirmed by email; unverified users only get the "check your email" screen. */
  emailVerified: boolean;
  /** Saved language (a tag from shared/locales.ts), or null/absent to follow the device. Synced across devices. */
  locale?: string | null;
  /** First day of the week, 0 = Sunday … 6 = Saturday; null/absent follows the language. */
  firstDayOfWeek?: number | null;
  /** '12' or '24'; null/absent follows the language. */
  timeFormat?: '12' | '24' | null;
}

/** Returned by /auth/register, /auth/login and /auth/refresh. */
export interface AuthSession {
  /** Short-lived JWT for `Authorization: Bearer …` and WebSocket auth. */
  accessToken: string;
  /** Lifetime of the access token in seconds. */
  expiresIn: number;
  /** Opaque, single-use token for POST /auth/refresh. Store it securely. */
  refreshToken: string;
  /** Signs upload links (shared/fileLinks.ts). Optional so older servers still work. */
  fileKey?: FileKey;
  user: User;
}

export interface Workspace {
  id: string;
  name: string;
  role: Role;
  createdAt: string;
  /** Where new notebooks and standalone tasks land by default (servers with the "unified" feature). */
  isDefault?: boolean;
  /**
   * The workspace's icon (migration 033, shared/workspaceIcons.ts): a preset id ("folder", "home", "briefcase",
   * "church", "school", "team", "heart", "star") or "emoji:<emoji>". null or absent (older servers) = "folder".
   */
  icon?: string | null;
  /** The icon's colour, "#rrggbb"; null or absent = neutral (no colour). */
  iconColor?: string | null;
  /** The core org (docs/design/core-org-authority.md), when the workspace is mapped: its id, version and kind. */
  orgId?: string;
  orgVersion?: number | null;
  kind?: 'team' | 'personal';
}

// ── Unified workspaces (docs/design/unified-workspaces.md, phase 2) ──

/** A notebook grant role (migration 029): view < edit < manage. */
export type GrantRole = 'view' | 'edit' | 'manage';
/** Who a notebook grant is for: a person, a team (and its subteams' members), or everyone in the workspace. */
export type GrantPrincipalKind = 'user' | 'team' | 'workspace';

export interface NotebookGrant {
  principalKind: GrantPrincipalKind;
  principalId: string;
  role: GrantRole;
  /** The person's, team's or workspace's name (GET responses only). */
  name?: string | null;
}

/** GET/PUT/POST/DELETE /notebooks/:id/grants. */
export interface NotebookGrants {
  notebookId: string;
  workspaceId: string;
  createdBy: string;
  /** The stored compatibility flag old clients read. */
  visibility: Visibility;
  grants: NotebookGrant[];
}

/** A notebook in GET /tree: a Notebook plus the caller's effective role and whether anyone else can see it. */
export interface TreeNotebook extends Notebook {
  myRole: GrantRole;
  /** Nobody else in the workspace can open it (the "only you" icon). */
  onlyMe: boolean;
}

/** Owners and admins only: a notebook of the workspace they have no grant on. Name and owner, never content (decision 3). */
export interface OtherNotebook {
  id: string;
  name: string;
  color: string;
  createdBy: string;
  createdByName: string | null;
}

/** GET /tree: everything the user can see, across all their workspaces, grouped by workspace. */
export interface UnifiedTree {
  defaultWorkspaceId: string | null;
  /** The user's own order of their workspaces (ids; null = never set: clients keep the device's order). Migration 033. */
  workspaceOrder?: string[] | null;
  /** In the order of GET /workspaces. */
  workspaces: (Workspace & { notebooks: TreeNotebook[]; otherNotebooks?: OtherNotebook[] })[];
  /** Sections and pages of every notebook above (each carries its notebookId / sectionId). */
  sections: Section[];
  pages: PageMeta[];
  trashedPages: { id: string; title: string }[];
}

// ── Account-wide change feed: GET /api/changes (docs/design/account-feed.md, server/feed.ts) ──

/** A workspace as the feed carries it: the header of one GET /tree workspace, without its notebooks. */
export type FeedWorkspace = Workspace & { isDefault: boolean };

/** One record that changed, as it is now for the caller. */
export type FeedEntry = { seq: number; workspaceId: string } & (
  | { kind: 'workspace'; id: string; op: 'upsert'; data: FeedWorkspace }
  | { kind: 'notebook'; id: string; op: 'upsert'; data: TreeNotebook }
  | { kind: 'section'; id: string; op: 'upsert'; data: Section }
  | { kind: 'page'; id: string; op: 'upsert'; data: PageMeta }
  | { kind: 'task'; id: string; op: 'upsert'; data: Task }
  | { kind: FeedKind; id: string; op: 'remove'; data?: undefined }
);
export type FeedKind = 'workspace' | 'notebook' | 'section' | 'page' | 'task';

/** One page of GET /api/changes. */
export interface FeedPage {
  /** Opaque: pass as `since` next time. */
  cursor: string;
  /** More waits: ask again at once with `cursor`. Loop on this, not on the number of entries. */
  hasMore: boolean;
  /** In ascending seq; each record at most once per page. */
  changes: FeedEntry[];
}

/** GET /workspaces/:id/notebooks/all (owners/admins): every notebook, its owner and grants; never content (decision 3). */
export interface AdminNotebook {
  id: string;
  name: string;
  color: string;
  createdBy: string;
  /** The caller has a grant (can open it). */
  mine: boolean;
  inTrash: boolean;
  grants: NotebookGrant[];
}

/** POST /workspaces/:id/members: who to add, plus Teams and notebooks to give on joining (unified workspaces). */
export interface WorkspaceInviteInput {
  email: string;
  role?: Role;
  teamIds?: string[];
  notebooks?: { id: string; role: GrantRole }[];
}

/** POST /workspaces/:id/members result. */
export interface WorkspaceInviteResult {
  status: 'added' | 'invited';
  emailed: boolean;
  inviteUrl?: string;
}

/** GET /api/health. `features` lists optional server capabilities ("unified": the account-wide calls). */
export interface Health {
  ok: boolean;
  version: string;
  features?: string[];
}

/** A workspace member as other members see them (verification status is private to the account). */
export interface Member extends Omit<User, 'emailVerified'> {
  role: Role;
  /** The core account (`sub`), when linked (docs/design/core-org-authority.md; native apps write at the core, ADR-081). */
  sub?: string | null;
  /** The core membership_version (If-Match for writes at the core); null before the core is the authority. */
  membershipVersion?: number | null;
}

/**
 * A member known only to the identity core (WORKSPACE_AUTHORITY=core, docs/design/core-org-authority.md): they have
 * never signed in to Notivelo, so there is no user id or email; `name` is the core's display name (or "Member").
 * Listed in GET /workspaces/:id/members next to Member rows.
 */
export interface CoreOnlyMember {
  id: null;
  email: null;
  name: string;
  color: string;
  role: Role;
  coreOnly: true;
  /** The core's display name (null when the account has none; `name` then says "Member"). */
  displayName?: string | null;
  /** The core account; member routes take `sub:<sub>` in place of a user id for these members. */
  sub?: string;
  membershipVersion?: number | null;
}

export interface PendingInvite {
  email: string;
  role: Role;
  invitedBy?: string | null;
  createdAt?: string;
  /** When the emailed link stops working (the admin can resend). */
  expiresAt?: string | null;
}

/** GET /invites/:token (no auth): what the invite link is for. */
export interface InviteInfo {
  workspaceId: string;
  workspaceName: string;
  invitedByName: string;
  email: string;
  role: Role;
  expired: boolean;
  /** Set for an invite to a single page (#98): accepting shares that page, it doesn't add a membership. */
  page?: { id: string; title: string; canEdit: boolean };
}

/** GET /shared-pages: a page someone shared with me (page_shares). */
export interface SharedPage {
  id: string;
  title: string;
  icon: string | null;
  workspaceId: string;
  workspaceName: string;
  /** Am I a member of the page's workspace? (If not, the page is all I can see there.) */
  member: boolean;
  canEdit: boolean;
  sharedByName: string | null;
  sharedAt: string;
}

/** One person a page is shared with (GET /pages/:id/shares). */
export interface PageShare {
  userId: string;
  name: string;
  email: string;
  color: string;
  /** What the share grants. For a workspace member, their role still caps it (a viewer only views). */
  canEdit: boolean;
  member: boolean;
}

/** GET /pages/:id/shares */
export interface PageShares {
  shares: PageShare[];
  invites: { email: string; canEdit: boolean; expiresAt: string | null; createdAt: string }[];
}

/** GET /workspaces/:id/team: members plus their task load (for the Team view). */
export interface TeamMember extends Member {
  openTasks: number;
  overdueTasks: number;
  dueTodayTasks: number;
}

export interface Notebook {
  id: string;
  workspaceId: string;
  name: string;
  color: string;
  visibility: Visibility;
  createdBy: string;
  position: number;
  /** Private notebooks: user ids it is shared with (besides its creator). */
  sharedWith?: string[];
}

export interface Section {
  id: string;
  notebookId: string;
  /** The section this one is nested in (same notebook), or null at the top level. At most 3 levels. */
  parentId: string | null;
  name: string;
  color: string;
  position: number;
  /**
   * The section's own default template (a user template's id), or null to inherit the nearest
   * ancestor's. New pages made with New page start from the effective one (shared/sections.ts
   * effectiveDefaultTemplate).
   */
  defaultTemplateId?: string | null;
  /** "None" chosen for this section: don't inherit a parent's default. */
  noDefaultTemplate?: boolean;
}

/** Page kind: one flowing 'document', or a 'canvas' of text boxes placed anywhere (docs/PLAN_CANVAS.md). */
export type PageKind = 'document' | 'canvas';

export interface PageMeta {
  id: string;
  sectionId: string;
  title: string;
  icon: string | null;
  kind: PageKind;
  position: number;
  updatedAt: string;
  updatedBy: string | null;
  /** Locked by the caller (only its owner ever sees a locked page): shown with a lock, opens to a lock screen. */
  locked?: boolean;
}

/** GET /locked-notes: the caller's locked-notes password and this sign-in's unlock (server/locks.ts). */
export interface LockedNotesStatus {
  hasPassword: boolean;
  /** This sign-in has the user's locked pages unlocked right now. */
  unlocked: boolean;
  /** When the unlock lapses without activity (null when locked). */
  expiresAt: string | null;
  /** Idle time after which locked pages lock again. */
  idleMs: number;
  lockedPages: number;
  /** Wrong tries in a row, and until when unlocking is refused (null: it isn't). */
  failures: number;
  blockedUntil: string | null;
  /** Wrong tries left before a lockout. */
  triesBeforeLockout: number;
  /** Devices that can unlock with Face ID / Touch ID / biometrics. */
  devices: { id: string; label: string | null; createdAt: string; lastUsedAt: string | null; expiresAt: string }[];
}

export interface Tree {
  notebooks: Notebook[];
  sections: Section[];
  pages: PageMeta[];
  /** Pages in the Trash (that the caller can restore): a task on one shows its page as "in Trash". Absent from older servers. */
  trashedPages?: { id: string; title: string }[];
}

export interface Task {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: Priority;
  /** Local calendar date, YYYY-MM-DD. */
  dueDate: string | null;
  /** Optional local time, HH:mm. */
  dueTime: string | null;
  recurrence: Recurrence | null;
  /** ISO timestamp for a reminder notification. */
  reminderAt: string | null;
  assigneeId: string | null;
  createdBy: string;
  /** Source note. null = standalone task (or removed from its note). */
  pageId: string | null;
  /** Parent task for a subtask (one level deep); null for top-level tasks. */
  parentId: string | null;
  /** The task's team (independent of the assignee's teams). */
  teamId: string | null;
  /**
   * Who sees it while it is standalone (no page): the whole workspace, its team ('team', subteams included), or
   * only its creator and assignee ('private'). A task on a page follows the page. Absent from older servers.
   */
  audience?: TaskAudience;
  /** Tag ids, in no particular order. */
  tagIds: string[];
  /** Who last set the assignee; null while unassigned. Set by the server. */
  assignedBy: string | null;
  /**
   * Ticked / all items of the plain checklists written under the task in its page (its notes, not its subtasks'),
   * counted by the server when the page is saved; null without any. The items themselves are never tasks. Absent
   * from older servers.
   */
  checklist?: { done: number; total: number } | null;
  /**
   * The canvas box its line is in on its page (migration 032, docs/design/task-model.md §1); null when it has no
   * line there or no page. The page document is the truth; this is a cache for the Tasks views. Absent from older servers.
   */
  boxId?: string | null;
  /** A task without a line on a page that has notes of its own (GET /tasks/:id/notes). Absent from older servers. */
  hasNotes?: boolean;
  /** The task a duplicate was made from (POST /tasks/duplicate). Absent from older servers. */
  copiedFrom?: string | null;
  completedAt: string | null;
  completedBy: string | null;
  createdAt: string;
  updatedAt: string;
  /** On the caller's locked page, which this sign-in hasn't unlocked: title and text are withheld ("Locked task"). */
  locked?: boolean;
}

export type TaskAudience = 'workspace' | 'team' | 'private';

export type TaskPatch = Partial<
  Pick<
    Task,
    | 'audience'
    | 'title'
    | 'description'
    | 'status'
    | 'priority'
    | 'dueDate'
    | 'dueTime'
    | 'recurrence'
    | 'reminderAt'
    | 'assigneeId'
    | 'pageId'
    | 'parentId'
    | 'teamId'
    | 'tagIds'
  >
>;

/** A workspace-wide task tag (GET /workspaces/:id/tags). */
export interface Tag {
  id: string;
  workspaceId: string;
  name: string;
  /** #rrggbb */
  color: string;
  createdBy: string;
  createdAt: string;
  /** Live tasks (done included, Trash not) carrying the tag; set by GET /workspaces/:id/tags only. */
  taskCount?: number;
}

/** A team or (with parentId) a subteam, one level deep (GET /workspaces/:id/teams). */
export interface Team {
  id: string;
  workspaceId: string;
  parentId: string | null;
  name: string;
  color: string;
  position: number;
  memberIds: string[];
}

/** What a saved task view stores: the All Tasks filters, sort and grouping (validated by the client). */
export interface TaskViewQuery {
  filters: Record<string, unknown>;
  sort: string;
  group: string;
  /** The view it starts from: today, upcoming, my, all or team (absent: all). */
  base?: string;
  /**
   * Old clients only (GET /workspaces/:id/task-views always sends 'list'). Not stored since migration 037: the
   * presentation is a field of SavedTaskView.
   */
  layout?: string;
  /** Finished tasks are listed too. */
  showCompleted?: boolean;
  /** The manual order (sort "manual"): top-level task ids, at most 1500. */
  order?: string[];
}

/**
 * A saved task view above workspaces (GET /saved-views, feature "saved-views"; migration 037). Personal views belong
 * to their owner and cover all of the owner's workspaces or the picked ones; a shared view is anchored to one
 * workspace (sharedWorkspaceId) and every member of it sees it.
 */
export interface SavedTaskView {
  id: string;
  ownerId: string;
  /** null = personal. */
  sharedWorkspaceId: string | null;
  /**
   * Personal: 'all' or the picked ids (only workspaces the owner is in; [] when every pick has gone: ask the user to
   * pick again). Shared: [sharedWorkspaceId].
   */
  workspaces: 'all' | string[];
  presentation: 'list' | 'calendar';
  calendarMode: 'week' | 'month' | null;
  name: string;
  /** No filters.workspaces and no layout (those are `workspaces` and `presentation`). */
  query: TaskViewQuery;
  position: number;
  createdAt: string;
  updatedAt: string;
  /** The caller may change or delete it: their own view, or a shared one and they are an owner/admin there. */
  canEdit: boolean;
}

/**
 * A saved task view in the old per-workspace shape (GET /workspaces/:id/task-views, kept for older clients): the
 * caller's personal views whose scope includes the workspace, plus that workspace's shared views. `workspaceId` is
 * the workspace asked about; query.filters.workspaces carries the scope ([] = all) and query.layout is 'list'.
 */
export interface TaskView {
  id: string;
  workspaceId: string;
  ownerId: string;
  /** Every member sees it (only owners and admins can share). */
  shared: boolean;
  name: string;
  query: TaskViewQuery;
  position: number;
  createdAt: string;
}

/**
 * GET /workspaces/:id/search?q=…&limit=… — best match first.
 * Snippets mark matched terms with « and » (escape nothing else; render as text).
 */
export interface SearchResult {
  pages: {
    id: string;
    title: string;
    icon?: string | null;
    snippet: string;
    notebookName: string;
    sectionName: string;
    /** Full location, e.g. "Notebook › Section › Subsection". */
    path: string;
    /** The page's workspace (servers with the "unified" feature; absent before). */
    workspaceId?: string;
  }[];
  tasks: (Task & { snippet?: string })[];
}

/** A user-saved page template, as listed by GET /workspaces/:id/templates (no content). */
export interface TemplateMeta {
  id: string;
  workspaceId: string;
  name: string;
  icon: string | null;
  /** 'private': saved from a private notebook, visible to its creator only. */
  visibility: 'workspace' | 'private';
  /** The kind of page it makes (the kind it was saved from). A canvas template's content is canvasBox nodes. */
  kind: PageKind;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  taskCount: number;
  fileCount: number;
  /** The signed-in user may rename/delete it (creator, or an owner/admin for workspace-visible ones). */
  canManage: boolean;
  /**
   * Tied to sections (template_sections): false = offered everywhere. When true it's offered only in
   * `sections` (and their subsections when includeSubsections). `sections` lists only the ones the
   * signed-in user can see, so it may be empty while `scoped` is true. See templateOffer in shared/sections.ts.
   */
  scoped: boolean;
  sections: { sectionId: string; includeSubsections: boolean }[];
}

/** What POST /templates/:id/use returns: content ready to insert through the editor, with brand-new tasks and file copies. */
export interface TemplateUse {
  title: string;
  icon: string | null;
  kind: PageKind;
  /** TipTap JSON doc: taskRef nodes point at newly created tasks, attachments at new file copies. */
  content: unknown;
  taskIds: string[];
}

/** POST /pages/:id/pending-template: the template a just-created page was made from, claimed once. */
export interface PendingTemplateUse extends TemplateUse {
  templateId: string;
  name: string;
}

/** An uploaded image or attachment (POST /workspaces/:id/files). */
export interface UploadedFile {
  id: string;
  /** Path on the API origin ("/uploads/<id><ext>"); pass it through fileUrl() on the client. */
  url: string;
  name: string;
  mime: string;
  size: number;
}

export interface Comment {
  id: string;
  threadId: string;
  authorId: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
}

/** A comment thread on a text selection in a page (anchored by a `comment` mark with this id). */
export interface CommentThread {
  id: string;
  pageId: string;
  workspaceId: string;
  quote: string;
  createdBy: string;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  comments: Comment[];
}

export type NotificationKind = 'mention' | 'assigned' | 'shared' | 'comment' | 'reminder' | 'invite' | 'access_request' | 'other';

export type AccessRequestStatus = 'pending' | 'approved' | 'declined' | 'cancelled';

/** A request to open a notebook (POST /access-requests; migration 033). */
export interface AccessRequest {
  id: string;
  notebookId: string;
  notebookName: string;
  notebookColor: string | null;
  workspaceId: string;
  workspaceName: string;
  requesterId: string;
  requesterName: string;
  /** For the people deciding (not sent back to the requester). */
  requesterEmail?: string;
  /** The role asked for (optional), then the role given on approval. */
  role: 'view' | 'edit' | 'manage' | null;
  message: string;
  status: AccessRequestStatus;
  decidedBy: string | null;
  decidedByName: string | null;
  createdAt: string;
  decidedAt: string | null;
  /** The caller can approve or decline it now (pending, and they hold Manage). */
  canDecide: boolean;
  /** The caller asked for it. */
  mine: boolean;
  /** POST /access-requests: an open request already existed and was returned (nobody notified again). */
  deduped?: boolean;
}

/** An in-app notification (the bell inbox). */
export interface AppNotification {
  id: string;
  kind: NotificationKind;
  workspaceId: string | null;
  actorId: string | null;
  title: string;
  body: string;
  /** In-app path to open, e.g. /w/<ws>/p/<page>. */
  link: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
  readAt: string | null;
}

/** One entry in a workspace's activity feed. */
export interface ActivityItem {
  id: number;
  workspaceId: string;
  actorId: string | null;
  verb: string;
  targetType: 'page' | 'notebook' | 'section' | 'task' | 'member' | 'comment' | 'workspace';
  targetId: string;
  summary: string;
  createdAt: string;
}

/** Messages pushed to clients over the /api/events WebSocket. */
export type ServerEvent =
  | { type: 'task'; task: Task }
  | { type: 'task-deleted'; id: string; workspaceId: string }
  | { type: 'tree'; workspaceId: string }
  | { type: 'members'; workspaceId: string }
  | { type: 'workspaces' }
  /** Comment threads on a page changed: refetch them if the page is open. */
  | { type: 'comments'; workspaceId: string; pageId: string }
  /** A new in-app notification for the recipient (always sent to specific users). */
  | { type: 'notification'; notification: AppNotification }
  /** New entries in the workspace activity feed. */
  | { type: 'activity'; workspaceId: string }
  /** A page template was created, renamed or deleted: refetch the list. Private templates only reach their creator. */
  | { type: 'templates'; workspaceId: string }
  /** Tags or teams changed: refetch them. */
  | { type: 'tags'; workspaceId: string }
  | { type: 'teams'; workspaceId: string }
  /** Saved task views changed (old per-workspace list): refetch that workspace's. Personal views only reach their owner. */
  | { type: 'task-views'; workspaceId: string }
  /** Saved task views changed (GET /saved-views): refetch. Sent to the owner, or to the members for a shared view. */
  | { type: 'saved-views' }
  /** The pages shared with you (GET /shared-pages) changed: refetch. Sent only to the people affected. */
  | { type: 'shared-pages' }
  /** The server can't replay what was missed: reload tree, tasks and members. */
  | { type: 'resync' }
  /** A page was locked (server/locks.ts): drop every copy of it on this device (offline cache, open editor). */
  | { type: 'page-locked'; workspaceId: string; pageId: string }
  /** A Flow graph changed (server/flow/service.ts): refetch it if open and `version`/`layoutVersion` is newer. */
  | { type: 'flow'; workspaceId: string; graphId: string; version: number; layoutVersion: number; deleted?: true }
  /** Someone's access to a notebook changed (grants API): refetch the tree. Sent only to the people affected. */
  | { type: 'grants'; workspaceId: string; notebookId: string }
  /** An access request (migration 033) was approved, declined or withdrawn. Sent to its requester and deciders only. */
  | { type: 'access-request'; id: string; status: AccessRequestStatus }
  /** The user's own workspace order changed on another device (PUT /me/workspace-order). Sent to that user only. */
  | { type: 'workspace-order'; order: string[] };

/**
 * Envelope on the /api/events WebSocket. `seq` increases per server process;
 * a client reconnects with `?since=<boot>:<seq>` to get missed events replayed
 * (or a `resync` if they're no longer buffered). `hello` is sent on connect.
 */
export type EventMessage = (ServerEvent & { seq?: number }) | { type: 'hello'; boot: string; seq: number };

// ── Reminders and notifications (owner: Recurrence & Reminders) ──────────────

/**
 * When a reminder fires:
 *   at     — a fixed instant (ISO timestamp)
 *   before — `minutes` before the task is due (its due time, or the user's
 *            default reminder time on the due date when it has no time).
 *            Follows the task when its due date moves or a recurring task rolls forward.
 */
export type ReminderSpec = { kind: 'at'; at: string } | { kind: 'before'; minutes: number };

export type Reminder = ReminderSpec & {
  id: string;
  taskId: string;
  /** Who gets notified. */
  userId: string;
  /** Next time it will fire (ISO), or null if it has fired / the task has no due date / it's done. */
  nextFireAt: string | null;
  lastFiredAt: string | null;
  createdAt: string;
};

export interface NotificationSettings {
  /** IANA time zone, e.g. "Europe/London". Due dates and times are interpreted in it. */
  timeZone: string;
  emailEnabled: boolean;
  /** HH:mm used for "before" reminders on tasks with a due date but no time. */
  defaultReminderTime: string;
  /** Daily email listing Today's tasks (overdue + due today). */
  digestEnabled: boolean;
  /** HH:mm local time to send the digest. */
  digestTime: string;
  /** Push for @mentions (migration 036). */
  pushMentions: boolean;
  /** Push for notebooks and pages set to "All activity" (migration 036). Off by level too: only 'all' ever pushes. */
  pushFollowed: boolean;
  /** Catch up on/off (migration 036). Off: nothing collected or shown, no return summary, nothing counted. */
  catchUp: boolean;
  /** The return summary toast ("2 mentions · 14 changes in 3 notebooks") on/off, on every device (migration 036). */
  catchUpToast: boolean;
}

/** Quiet hours for one workspace: reminders inside the window wait until it ends. HH:mm local; start > end wraps midnight. */
export interface QuietHours {
  workspaceId: string;
  start: string;
  end: string;
}

/** Body of POST /notifications/push-subscriptions: a browser PushSubscription.toJSON(). */
export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** One entry of a workspace's Trash (GET /workspaces/:id/trash): a page, section or notebook that was deleted. */
/** 'task': a task deleted on its own (with its subtasks); tasks on a trashed page go with the page's entry. */
export type TrashKind = 'page' | 'section' | 'notebook' | 'task';

export interface TrashItem {
  kind: TrashKind;
  id: string;
  /** The page's title, or the section's or notebook's name. */
  name: string;
  icon: string | null;
  deletedAt: string;
  deletedBy: string | null;
  deletedByName: string | null;
  /** When the daily job removes it for good (60 days after deletedAt). */
  expiresAt: string;
  daysLeft: number;
  /** Where it was: "Notebook › Section" (empty for a notebook). */
  path: string;
  /** How many pages and (sub)sections went with it. */
  pages: number;
  sections: number;
  /** How many tasks went with it: a page's (or section's, notebook's) tasks, or a task's subtasks. */
  tasks?: number;
}

/** AI connector permissions (server/oauth/). notes:write implies notes:read. */
export type OAuthScope = 'notes:read' | 'notes:write';

/** What the consent page shows for a pending authorization request (GET /api/oauth/requests/:id). */
export interface OAuthConsentInfo {
  client: {
    id: string;
    /** Self-reported by the app; not verified. */
    name: string;
    /** 'cimd': identified by the https URL of its metadata document (idHost is that URL's host). 'dcr': registered itself. */
    kind: 'dcr' | 'cimd';
    /** Self-reported home page, if any. */
    uri: string | null;
    idHost: string | null;
    /** Set by the server from its own allowlist of known AI clients (never the app's own name); null = unverified. */
    verifiedName: string | null;
  };
  /** Where the browser goes after Allow / Deny. */
  redirectHost: string;
  scopes: OAuthScope[];
  resource: string;
  origin: string;
  /**
   * One-step consent (MCP_GATEWAY_ONE_STEP, docs/design/one-step-suite-consent.md): the Suite apps offered on the same
   * page, one checkbox each. Absent when not offered (off, or the account isn't linked to the core).
   * - `mode`: 'two-screen' (the core's own screen follows; core grants only grow, so unticking never revokes) or
   *   'single' (no core screen; the ticked set replaces the core grant, so an unticked app loses its access).
   * - `connected`: the user already has a Suite connection; then `apps[].granted` says which apps it covers.
   * - `access`: what a ticked app gets ('write' = read and edit).
   * - `accountAppsUrl`: the core's Connected apps page, where Suite access can be seen and removed.
   */
  suite?: {
    mode: 'two-screen' | 'single';
    apps: { id: string; name: string; access: 'read' | 'write'; granted?: boolean }[];
    connected: boolean;
    accountAppsUrl: string | null;
  };
}

/** Settings → Connected apps (GET /api/me/connected-apps). */
export interface ConnectedApp {
  clientId: string;
  name: string;
  clientUri: string | null;
  kind: 'dcr' | 'cimd';
  scopes: OAuthScope[];
  connectedAt: string;
  lastUsedAt: string | null;
}

/**
 * GET /api/me → `connectorReconnect` (ADR-082, docs/design/adr-082-notivelo.md): whether to ask the user to reconnect
 * their AI connectors through the identity core. `needed` only with MCP_AS=core (N2 on) and while the user still has
 * a live connection made with Notivelo's own sign-in (a `nvo_` refresh token). `endDate`: when those connections stop
 * working (MCP_OAUTH_END_DATE, ISO 8601), or null when no date is announced yet. `appsUrl`: the core's Connected apps
 * page (connections made through the core are listed there, not in Notivelo), null while the core isn't listed.
 * `connectorUrl`: the address to add in the AI app (the /mcp resource; it doesn't change).
 */
export interface ConnectorReconnect {
  needed: boolean;
  endDate: string | null;
  appsUrl: string | null;
  connectorUrl: string;
}
