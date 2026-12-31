// Account deletion. deleteAccount(userId) does the whole job in one transaction and is safe to reuse
// (e.g. to auto-delete accounts that never verified their email): it checks no password and sends no email.
// The password check for a signed-in user lives in the route (server/routes/auth.ts).
//
// What happens to what is documented in ARCHITECTURE.md ("Account deletion"); USER_FK_DECISIONS below is the
// same table in code, and tests/account-deletion.test.ts fails if a table gains a foreign key to users that
// isn't handled here.
import fs from 'node:fs';
import path from 'node:path';
import { DELETED_USER_ID } from './db.ts';
import { inTx } from './platform/db/index.ts';
import { withAccountScope, type Db } from './data/db.ts';
import * as repo from './data/accounts/repo.ts';
import * as grantsRepo from './data/grants/repo.ts';
import * as requestsRepo from './data/deletionRequests/repo.ts';
import { holdWorkspaceFiles, settleHeldFiles } from './data/files/workspaceFiles.ts';
import { rowToTask } from './data/tasks/repo.ts';
import type { TaskRow } from './data/tasks/core.ts';
import { log } from './log.ts';
import { DB_DRIVER, FILES_DIR } from './config.ts';
import { accessChanged, HttpError } from './access.ts';
import { closeRoom, closeUserCollab } from './collab.ts';
import { closeUserEvents, publish } from './events.ts';
import { coreWritesActive } from './identity/authority.ts';
import type { AccountDeletionPreview } from '../shared/types.ts';
import { sweepSoon } from './storage/files.ts';
import { othersInWorkspace, type OthersReason } from './data/accountDeletions/repo.ts';
import { alert } from './identity/serviceToken.ts';

export { DELETED_USER_ID };

/**
 * Core-first writes (docs/design/core-org-authority.md: `core`, or `shadow` with CORE_WRITES=1): memberships and
 * ownership of workspaces mapped to a core org belong to the core, and the core lets a service token make no member
 * write (contract §14.3), so deleting a Notivelo account can't hand such a workspace over or close it. These are the
 * owned, mapped workspaces it would have to: no other owner and someone else still in it (an admin to promote, or
 * members who would lose it). The user hands them over first (make someone an owner) or the others leave. Owned
 * mapped workspaces where they are the only member are deleted as before; unmapped ones follow the local rules.
 */
async function coreBlockedWorkspaces(exec: Db, userId: string, plan: repo.OwnedPlan[]): Promise<{ id: string; name: string }[]> {
  const candidates = plan.filter((p) => p.outcome !== 'keep' || p.ownerless);
  const mapped = new Set(await repo.mappedWorkspaceIds(exec, candidates.map((p) => p.id)));
  const out: { id: string; name: string }[] = [];
  for (const p of candidates) {
    if (!mapped.has(p.id)) continue;
    if (p.outcome === 'promote' || (await repo.otherMembersOf(exec, [p.id], userId)).length) out.push({ id: p.id, name: p.name });
  }
  return out;
}

const coreBlockedError = (blocked: { id: string; name: string }[]) =>
  new HttpError(
    409,
    `You own workspaces that others still use: ${blocked.map((w) => `“${w.name}”`).join(', ')}. Make another member an owner of each (or ask the others to leave), then delete your account.`,
    'core_owned_workspaces',
    { extra: { workspaces: blocked } },
  );

/**
 * Every column that references users(id) WITHOUT `ON DELETE CASCADE / SET NULL`, i.e. the ones that would block
 * the DELETE. For content that stays, they are re-pointed at the stand-in user "Deleted user" (DELETED_USER_ID).
 * Columns that cascade or null themselves are listed in ARCHITECTURE.md and checked by the FK test.
 */
export const USER_FK_DECISIONS: { table: string; column: string; note: string }[] = [
  { table: 'workspaces', column: 'created_by', note: 'workspaces that survive keep existing; creator shows as deleted' },
  { table: 'workspace_invites', column: 'invited_by', note: 'invites the user sent are deleted first; this only guards against leftovers' },
  { table: 'notebooks', column: 'created_by', note: 'private notebooks are deleted first; shared notebooks stay' },
  { table: 'pages', column: 'created_by', note: 'pages in shared notebooks stay' },
  { table: 'pages', column: 'updated_by', note: 'last editor shows as deleted' },
  { table: 'tasks', column: 'created_by', note: 'tasks in shared places stay' },
  { table: 'tasks', column: 'completed_by', note: 'completion stays, completer shows as deleted' },
  { table: 'files', column: 'created_by', note: 'files in shared places stay' },
  { table: 'notebook_shares', column: 'created_by', note: 'shares granted by the user on notebooks that stay' },
  { table: 'comment_threads', column: 'created_by', note: 'threads in shared notebooks stay' },
  { table: 'comment_threads', column: 'resolved_by', note: 'resolution stays' },
  { table: 'comments', column: 'author_id', note: 'comments stay, author shows as deleted' },
  { table: 'templates', column: 'created_by', note: 'private templates are deleted first; workspace-wide ones stay' },
  { table: 'tags', column: 'created_by', note: 'tags are shared by the workspace and stay' },
];

/**
 * One owned workspace as the core's erasure treats it. `outcome` is what deleteAccount does with `coreErasure`. The
 * erasure and the shared-login preview both read this, so what the card says and what happens can't drift apart.
 */
export interface ErasureOwned extends repo.OwnedPlan {
  /** Someone else owns it too. */
  otherOwner: boolean;
  /** Mapped to a core org (org_workspaces). */
  mapped: boolean;
  /** Mapped to the account's personal org (kind personal). */
  personal: boolean;
  /** Someone else is a member. */
  others: boolean;
}

/**
 * The erasure's rule (DeleteAccountOptions.coreErasure). Another owner exists, or not mapped to a core org: the local
 * plan (planOwned), which never deletes a workspace anyone else is still in. Mapped: never a local handover; deleted
 * only when it is the personal org's workspace and nobody else is in it, else it stays (the core owns ownership, and
 * closes an org of one).
 */
async function coreErasurePlan(exec: Db, userId: string, plan: repo.OwnedPlan[]): Promise<ErasureOwned[]> {
  const ids = plan.map((p) => p.id);
  const mapped = new Set(await repo.mappedWorkspaceIds(exec, ids));
  const personal = new Set(await repo.personalMappedWorkspaceIds(exec, ids));
  const out: ErasureOwned[] = [];
  for (const p of plan) {
    // `others` is read off the plan: planOwned says 'delete' only when nobody else is in the workspace, and every other
    // outcome means someone is. A new outcome in OwnedPlan must be sorted into one of the two here (the check below
    // stops the build until it is).
    const outcome: 'keep' | 'promote' | 'delete' = p.outcome;
    const facts = { otherOwner: outcome === 'keep' && !p.ownerless, mapped: mapped.has(p.id), personal: personal.has(p.id), others: outcome !== 'delete' };
    if (facts.otherOwner || !facts.mapped) out.push({ ...p, ...facts });
    else out.push({ id: p.id, name: p.name, outcome: !facts.personal || facts.others ? 'keep' : 'delete', ...facts });
  }
  return out;
}

/**
 * Check (d) in full for every workspace the deletion made here would delete, read right before its transaction: the
 * instance-wide scans stay out of it. Inside, keepWhatOthersUse asks only for members and shares.
 */
async function othersBefore(db: Db, userId: string, coreErasure: boolean): Promise<Map<string, OthersReason | null>> {
  let plan = await repo.planOwned(db, userId);
  if (coreErasure) plan = await coreErasurePlan(db, userId, plan);
  const out = new Map<string, OthersReason | null>();
  for (const p of plan) if (p.outcome === 'delete') out.set(p.id, await othersInWorkspace(db, p.id, [userId], 'counts'));
  return out;
}

/** What the account.deleted erasure decided before it deletes anything (server/identity/accountErasure.ts), by workspace id. */
export interface ErasureRule {
  /** May be deleted: shown to be the erased person's alone. Workspace id → its name on the task (the org id, or "ws:<workspace id>"). */
  deletable: Map<string, string>;
  /** Decided to stay, with everything in it. */
  kept: Set<string>;
  /** Every local account of the erased person. */
  mine: string[];
}

/**
 * Thrown in the deleting transaction, which rolls back: a workspace is not what the erasure decided on (someone else
 * has come into it, or it was never decided on). The erasure records that (`target`, `reason`) and decides again.
 */
export class ErasureChanged extends Error {
  readonly target: string | null;
  readonly reason: OthersReason | null;
  constructor(target: string | null, reason: OthersReason | null) {
    super('account erasure: a workspace is not what was decided on');
    this.target = target;
    this.reason = reason;
  }
}

/**
 * Check (d), for every workspace the plan would delete (nobody else is a member): it stays, with everything in it,
 * when someone else has a page or notebook shared with them in it or has work in it (othersInWorkspace). What happens
 * to other people's work in a deleted person's workspace is not decided, so nothing deletes it; the account itself is
 * deleted as normal. Such a workspace is left with nobody in it (`ownerless`). The same on every path: the preview,
 * the deletion made here, and the core's erasure.
 *   Without `rule` the question is asked for this one account, and work that names the "Deleted user" stand-in
 *   counts as someone else's. The preview asks it here. The deletion asks it in full right before its transaction
 *   (othersBefore, `before`) and here, inside it, only who is in the workspace or has a share: a workspace the full
 *   answer does not cover is a PlanChanged (planned again).
 *   With `rule` (the core's erasure) the full answer was made in the same attempt, before any account was deleted:
 *   only a workspace it names deletable goes, after one more look for people who are in it or have a share; anything
 *   else is an ErasureChanged.
 */
async function keepWhatOthersUse<T extends repo.OwnedPlan>(exec: Db, userId: string, plan: T[], rule?: ErasureRule, before?: Map<string, OthersReason | null>) {
  const out: T[] = [];
  const kept: { id: string; reason: OthersReason }[] = [];
  const ids = new Set<string>();
  for (const p of plan) {
    if (p.outcome !== 'delete') {
      out.push(p);
      continue;
    }
    const target = rule?.deletable.get(p.id);
    if (rule && target === undefined && !rule.kept.has(p.id)) throw new ErasureChanged(null, null);
    if (!rule && before && !before.has(p.id)) throw new PlanChanged();
    const why = rule
      ? target === undefined
        ? null
        : await othersInWorkspace(exec, p.id, rule.mine, 'ignored', 'access')
      : (before?.get(p.id) ?? (await othersInWorkspace(exec, p.id, [userId], 'counts', before ? 'access' : undefined)));
    if (rule && why) throw new ErasureChanged(target!, why);
    if (!why && (!rule || target !== undefined)) {
      out.push(p);
      continue;
    }
    out.push({ ...p, outcome: 'keep', ownerless: true });
    ids.add(p.id);
    if (why) kept.push({ id: p.id, reason: why });
  }
  return { plan: out, kept, ids };
}

/**
 * What deleting this account would do to workspaces and private notebooks (read-only). `coreErasure`: the account is
 * deleted at the core (deleteConfirm `shared`), so the lists follow the erasure's rule (coreErasurePlan) and the
 * core's own (docs/design/shared-account-delete.md): a mapped team workspace the user is the only owner of blocks the
 * deletion while others are in it (the core refuses, 409 sole_owner) and closes with its org when they are alone.
 */
export async function deletionPreview(userId: string, opts: { coreErasure?: boolean } = {}): Promise<AccountDeletionPreview> {
  return withAccountScope(userId, async (db) => {
    const local = await repo.planOwned(db, userId);
    // A workspace that stays for what other people have in it (keepWhatOthersUse) is listed as one the person leaves.
    const checked = await keepWhatOthersUse(db, userId, opts.coreErasure ? await coreErasurePlan(db, userId, local) : local);
    const plan = checked.plan as repo.OwnedPlan[];
    const left = await repo.workspacesNotOwned(db, userId);
    // Private notebooks: the ones nobody else can open go; the ones shared with people or a group stay for them.
    const notebooks = await repo.privateNotebookPlan(db, userId);
    const going = notebooks.filter((n) => !n.kept && !checked.ids.has(n.workspaceId)).map((n) => n.id);
    const nbFacts = {
      privateNotebooks: going.length,
      keptNotebooks: notebooks.length - going.length,
      sharedPagesDeleted: await repo.sharedPagesIn(db, going, userId),
    };
    const ref = (p: { id: string; name: string }) => ({ id: p.id, name: p.name });
    if (opts.coreErasure) {
      const owned = plan as ErasureOwned[];
      const soleOwnerTeam = (p: ErasureOwned) => p.mapped && !p.personal && !p.otherOwner;
      return {
        blockedWorkspaces: owned.filter((p) => soleOwnerTeam(p) && p.others).map(ref),
        closingWorkspaces: owned.filter((p) => soleOwnerTeam(p) && !p.others).map(ref),
        deletedWorkspaces: owned.filter((p) => p.outcome === 'delete').map((p) => ({ ...ref(p), hasOthers: p.others })),
        transferredWorkspaces: owned.filter((p) => p.outcome === 'promote').map((p) => ({ ...ref(p), newOwnerName: p.newOwnerName! })),
        sharedOwnership: owned.filter((p) => p.outcome === 'keep' && !soleOwnerTeam(p) && !p.ownerless).map(ref),
        // An unmapped workspace with only viewers left stays without an owner: for this person it is one they leave.
        leftWorkspaces: [...left, ...owned.filter((p) => p.ownerless).map(ref)],
        ...nbFacts,
      };
    }
    // Core-first writes only (additive): workspaces that block the deletion until handed over (coreBlockedWorkspaces).
    const blocked = coreWritesActive() ? await coreBlockedWorkspaces(db, userId, plan) : null;
    return {
      ...(blocked ? { blockedWorkspaces: blocked } : {}),
      // Never one that anyone else is in (planOwned): hasOthers is always false; older apps read its absence as true.
      deletedWorkspaces: plan.filter((p) => p.outcome === 'delete').map((p) => ({ ...ref(p), hasOthers: false })),
      transferredWorkspaces: plan.filter((p) => p.outcome === 'promote').map((p) => ({ ...ref(p), newOwnerName: p.newOwnerName! })),
      sharedOwnership: plan.filter((p) => p.outcome === 'keep' && !p.ownerless).map(ref),
      // Only viewers left: it stays without an owner; for this person it is a workspace they leave.
      leftWorkspaces: [...left, ...plan.filter((p) => p.ownerless).map(ref)],
      ...nbFacts,
    };
  });
}

/**
 * Delete a user and everything that is theirs; content they shared with others stays (ARCHITECTURE.md).
 * One transaction; file bytes are removed after it commits. Returns false if there is no such user.
 * Never checks a password and never sends mail.
 */
export async function deleteAccount(userId: string): Promise<boolean> {
  return (await withAccountScope(userId, (db) => deleteAccountIn(db, userId))) !== false;
}

/** What one account deletion removed (the core erasure's confirm counts: ints only, no ids). */
export interface AccountDeletionCounts {
  workspaces_deleted: number;
  notebooks_deleted: number;
  pages_deleted: number;
  tasks_deleted: number;
  files_deleted: number;
}

export interface DeleteAccountOptions {
  /**
   * The core erased the account (`account.deleted`, server/identity/accountErasure.ts): the deletion is final and
   * nobody can be asked first, so the core-first block (coreBlockedWorkspaces) does not apply. Workspaces mapped to a
   * core org are never handed over locally (the core owns ownership). Contract §5.3: only the account's personal org
   * (kind personal) is deleted, when nobody else is in it; a team org's workspace always stays (the user's membership
   * goes), even when they were its only member: the core closes such an org and org.closed starts the retention
   * clock. Unmapped workspaces follow the local rules, but are never deleted with anyone else still in them
   * (coreErasurePlan).
   */
  coreErasure?: boolean;
  /** With `coreErasure`: what the erasure decided for each workspace it may delete or keeps (keepWhatOthersUse). */
  erasure?: ErasureRule;
  /**
   * Runs inside the deletion's transaction, after the account is deleted and before its files are decided (the
   * erasure task marks itself erased in the same commit). Whatever it deletes (the core erasure: personal workspaces
   * the account had no membership in any more) is therefore gone when the search for remaining uses runs. It returns
   * the pages it removed: their rooms, if still open, are not a use.
   */
  inTransaction?: (tx: Db) => Promise<void | { gonePages: string[] }>;
}

/** What eraseWorkspacesIn removed, and what to clean up after the commit (eraseWorkspacesAfterCommit). */
export interface WorkspaceErasure {
  counts: AccountDeletionCounts;
  filePaths: string[];
  pageIds: string[];
  members: string[];
}

/**
 * Delete whole workspaces and everything in them, inside the caller's transaction (core erasure of a personal org
 * whose account no longer has a membership in it: the core closed the org and ended the membership before
 * account.deleted arrived). Same steps as a doomed workspace in deleteAccount: search index and activity entries
 * first, then the workspace (notebooks, sections, pages, tasks, templates and the org map row cascade), then its
 * files: one that a page which stays (in any other workspace) still shows is kept, and all are kept when that can't
 * be found out (server/data/files/workspaceFiles.ts).
 * Call eraseWorkspacesAfterCommit with the result once the transaction has committed.
 */
export async function eraseWorkspacesIn(tx: Db, workspaceIds: string[]): Promise<WorkspaceErasure> {
  const out: WorkspaceErasure = { counts: { workspaces_deleted: 0, notebooks_deleted: 0, pages_deleted: 0, tasks_deleted: 0, files_deleted: 0 }, filePaths: [], pageIds: [], members: [] };
  if (!workspaceIds.length) return out;
  out.members = await repo.membersOfWorkspaces(tx, workspaceIds);
  const nbIds = await repo.notebooksInWorkspaces(tx, workspaceIds);
  out.pageIds = await repo.pagesInNotebooks(tx, nbIds);
  const taskIds = await repo.tasksInWorkspaces(tx, workspaceIds);
  const held = await holdWorkspaceFiles(tx, workspaceIds);
  for (const f of held.templateFiles) await repo.deleteFile(tx, f.id);
  for (const id of out.pageIds) await repo.deletePageFts(tx, id);
  for (const id of nbIds) await repo.deleteNotebookActivity(tx, id);
  let n = 0;
  for (const id of workspaceIds) n += await repo.deleteWorkspace(tx, id);
  const gone = [...held.templateFiles, ...(await settleHeldFiles(tx, held.files, out.pageIds, 'workspace erasure', held.budget)).removed];
  out.filePaths = gone.map((f) => path.join(FILES_DIR, f.id + f.ext));
  out.counts = { workspaces_deleted: n, notebooks_deleted: nbIds.length, pages_deleted: out.pageIds.length, tasks_deleted: taskIds.length, files_deleted: gone.length };
  return out;
}

/** After eraseWorkspacesIn's transaction committed: legacy file bytes, open pages, access caches, members' lists. */
export function eraseWorkspacesAfterCommit(e: WorkspaceErasure): void {
  if (!e.counts.workspaces_deleted) return;
  for (const p of e.filePaths) {
    try {
      fs.unlinkSync(p);
    } catch {
      /* already gone */
    }
  }
  void sweepSoon();
  for (const id of e.pageIds) closeRoom(id);
  accessChanged();
  if (e.members.length) publish({ type: 'workspaces' }, { userIds: e.members });
}

/** deleteAccount on a given handle, with options. False if there is no such user; else what went. */
export async function deleteAccountWith(db: Db, userId: string, opts: DeleteAccountOptions = {}): Promise<false | AccountDeletionCounts> {
  return deleteAccountIn(db, userId, opts);
}

/** Test seam: runs between the full check (d) made before a deletion's transaction and that transaction. */
export const accountDeletionHooks: { beforeTransaction?: () => void | Promise<void> } = {};

/** The planned new owner was no longer a member at the handover (they left or deleted their own account meanwhile). */
class HeirGone extends Error {}
/** A workspace to delete that the full check before the transaction did not look at: planned again. */
class PlanChanged extends HeirGone {}
/** How often a deletion is planned afresh when the plan stopped being true under it, before it gives up. */
const PLAN_ATTEMPTS = 3;

async function deleteAccountIn(db: Db, userId: string, opts: DeleteAccountOptions = {}): Promise<false | AccountDeletionCounts> {
  const email = await repo.userEmail(db, userId);
  if (email === undefined || userId === DELETED_USER_ID) return false;
  const counts: AccountDeletionCounts = { workspaces_deleted: 0, notebooks_deleted: 0, pages_deleted: 0, tasks_deleted: 0, files_deleted: 0 };

  const memberWorkspaces = new Set<string>(); // surviving workspaces whose member list changed
  const treeWorkspaces = new Set<string>(); // surviving workspaces that lost a private notebook
  const newOwners = new Set<string>();
  const goneTasks: { id: string; workspaceId: string }[] = [];
  let unassigned: string[] = [];
  const pageIds: string[] = [];
  const filePaths: string[] = [];
  let deletedWorkspaceMembers: string[] = [];
  const coreWrites = coreWritesActive();
  let ownerless: string[] = [];
  let unmanaged: string[] = []; // notebooks that stay for other people with nobody who can manage them
  let keptForOthers: { id: string; reason: OthersReason }[] = []; // workspaces that stay for what other people have in them

  const attempt = (before?: Map<string, OthersReason | null>) => inTx(db, async (tx) => {
    // A fresh start for every attempt: the one before was rolled back.
    Object.assign(counts, { workspaces_deleted: 0, notebooks_deleted: 0, pages_deleted: 0, tasks_deleted: 0, files_deleted: 0 });
    for (const s of [memberWorkspaces, treeWorkspaces, newOwners]) s.clear();
    for (const a of [goneTasks, pageIds, filePaths]) a.length = 0;
    unassigned = [];
    deletedWorkspaceMembers = [];
    unmanaged = [];
    await repo.ensureTombstone(tx, DELETED_USER_ID);
    // Before anything is planned: nobody is given access to one of these notebooks while this runs (Postgres).
    if (DB_DRIVER === 'postgres') await repo.lockPrivateNotebooks(tx, userId);
    let plan = await repo.planOwned(tx, userId);
    // Mapped workspaces: never a local handover; deleted only when nobody else is in them (coreErasurePlan).
    if (opts.coreErasure) plan = await coreErasurePlan(tx, userId, plan);
    // Core-first writes: no local ownership handover or deletion of a core org's workspace others still use (above).
    if (coreWrites && !opts.coreErasure) {
      const blocked = await coreBlockedWorkspaces(tx, userId, plan);
      if (blocked.length) throw coreBlockedError(blocked);
    }
    // Check (d): a workspace other people have a share or work in stays, with everything in it (keepWhatOthersUse).
    const checked = await keepWhatOthersUse(tx, userId, plan, opts.coreErasure ? opts.erasure : undefined, before);
    plan = checked.plan;
    keptForOthers = checked.kept;
    const doomed = plan.filter((p) => p.outcome === 'delete').map((p) => p.id);
    ownerless = plan.filter((p) => p.ownerless).map((p) => p.id);

    for (const w of await repo.memberWorkspaceIds(tx, userId)) if (!doomed.includes(w)) memberWorkspaces.add(w);
    if (doomed.length) deletedWorkspaceMembers = await repo.otherMembersOf(tx, doomed, userId);

    // 1. Private notebooks the user created that nobody else can open, and the pages in them (and the pages of
    //    workspaces that go). A private notebook someone else can open stays for them (repo.privateNotebookPlan).
    const nbs = await repo.privateNotebookPlan(tx, userId);
    const nbIds = nbs.filter((n) => !n.kept && !checked.ids.has(n.workspaceId)).map((n) => n.id);
    const kept = nbs.filter((n) => n.kept);
    // "Someone else can open it" means someone else is in its workspace, and such a workspace is never deleted. If the
    // two plans ever disagree, stop before anything other people use is lost.
    if (kept.some((n) => doomed.includes(n.workspaceId))) throw new Error('account deletion: a notebook other people can open is in a workspace planned for deletion');
    for (const n of nbs) if (!doomed.includes(n.workspaceId)) treeWorkspaces.add(n.workspaceId);
    // Other people's notebooks the user could manage, read while their grants still exist (step 9).
    const managed = (await repo.notebooksManagedBy(tx, userId)).filter((n) => !doomed.includes(n.workspaceId));
    const doomedNbIds = await repo.notebooksInWorkspaces(tx, doomed);
    // Pages they locked (server/locks.ts) go with them wherever they are: nobody else may ever open them.
    const lockedPages = await repo.pagesLockedBy(tx, userId);
    for (const p of lockedPages) if (!doomed.includes(p.workspace_id)) treeWorkspaces.add(p.workspace_id);
    const privatePageIds = [...new Set([...(await repo.pagesInNotebooks(tx, nbIds)), ...lockedPages.map((p) => p.id)])];
    pageIds.push(...privatePageIds, ...(await repo.pagesInNotebooks(tx, doomedNbIds)));

    // 2. Tasks: on those private pages, plus the user's own tasks that only they can see (with their subtasks).
    const roots = [...(await repo.ownOnlyTasks(tx, userId)), ...(await repo.tasksOnPages(tx, privatePageIds))];
    const taskIds = new Set(roots);
    for (const r of roots) for (const c of await repo.childTasks(tx, r)) taskIds.add(c);
    for (const id of taskIds) {
      const ws = await repo.taskWorkspace(tx, id);
      if (!doomed.includes(ws)) goneTasks.push({ id, workspaceId: ws });
    }
    // Tasks that stay but lose their assignee (the FK nulls it; remember them to tell clients).
    unassigned = (await repo.tasksAssignedTo(tx, userId)).filter((id) => !taskIds.has(id));
    for (const id of taskIds) await repo.deleteTask(tx, id);
    // Tasks of the workspaces that go (they cascade with the workspace below).
    const doomedTasks = (await repo.tasksInWorkspaces(tx, doomed)).filter((id) => !taskIds.has(id));
    counts.tasks_deleted = taskIds.size + doomedTasks.length;

    // 3. Files whose bytes must go: copies owned by private templates and by the templates of workspaces that are
    //    deleted. The uploads of those workspaces, files on deleted pages and the user's detached files (no workspace:
    //    only the uploader sees their details) go too, unless something that stays still shows them (a page in
    //    another workspace that a picture was copied to): decided in step 9, when everything else is gone. Until
    //    then the uploads are taken out of their workspace, or their rows would go with it (workspaceFiles.ts).
    const privTemplates = await repo.privateTemplatesOf(tx, userId);
    const fileRows = new Map<string, string>();
    const collect = (rows: { id: string; ext: string }[]) => {
      for (const r of rows) fileRows.set(r.id, r.ext);
    };
    const held = await holdWorkspaceFiles(tx, doomed);
    collect(held.templateFiles);
    if (privTemplates.length) collect(await repo.filesOfTemplates(tx, privTemplates));
    const maybeFiles = new Map<string, string>();
    for (const r of [...held.files, ...(pageIds.length ? await repo.filesOnPages(tx, pageIds) : []), ...(await repo.detachedFilesOf(tx, userId))])
      if (!fileRows.has(r.id)) maybeFiles.set(r.id, r.ext);
    const removeFile = async (id: string, ext: string) => {
      filePaths.push(path.join(FILES_DIR, id + ext));
      await repo.deleteFile(tx, id);
      counts.files_deleted++;
    };
    // A file without a page only: one that was attached to a page meanwhile stays (it is that page's now).
    const removeLooseFile = async (id: string, ext: string) => {
      if (!(await repo.deleteLooseFile(tx, id))) return;
      filePaths.push(path.join(FILES_DIR, id + ext));
      counts.files_deleted++;
    };
    for (const [id, ext] of fileRows) await removeFile(id, ext);

    // 4. Search index and activity entries about what goes (neither has a foreign key).
    for (const id of pageIds) await repo.deletePageFts(tx, id);
    for (const id of [...nbIds, ...doomedNbIds]) await repo.deleteNotebookActivity(tx, id);
    await repo.deletePrivateActivity(tx, userId);

    // 5. Delete private templates, private notebooks (sections, pages, versions, threads, comments, shares cascade), then doomed workspaces.
    for (const id of privTemplates) await repo.deleteTemplate(tx, id);
    for (const p of lockedPages) await repo.deletePage(tx, p.id);
    for (const id of nbIds) await repo.deleteNotebook(tx, id);
    for (const id of doomed) await repo.deleteWorkspace(tx, id);
    counts.workspaces_deleted = doomed.length;
    counts.notebooks_deleted = nbIds.length + doomedNbIds.filter((id) => !nbIds.includes(id)).length;
    counts.pages_deleted = new Set(pageIds).size;

    // 6. Ownership handover.
    for (const p of plan) {
      if (p.outcome !== 'promote') continue;
      // Postgres runs deletions side by side: the person picked above may have left, or deleted their own account,
      // since the plan was read. Then no row changes here, and going on would leave the workspace without an owner
      // (or with nobody in it). Roll everything back and plan again from what is true now.
      if ((await repo.makeOwner(tx, p.id, p.newOwnerId!)) !== 1) throw new HeirGone();
      newOwners.add(p.newOwnerId!);
    }

    // 7. Invites they sent (all still pending: accepting deletes the row) and invites addressed to their email.
    //    Core-first writes: workspace invitations live at the core and workspace_invites is the frozen rollback copy,
    //    left alone (rows they sent are re-pointed to the stand-in below); single-page invites stay local.
    if (coreWrites) await repo.deletePageInvitesTo(tx, email);
    else await repo.deleteInvitesOf(tx, userId, email);

    // 8. Re-point authorship in what stays, then delete the user. Memberships, notebook shares, sessions, push and device
    //    tokens, notifications, reminders and settings cascade; assignee, activity actor and version author become NULL.
    await repo.clearAssignedBy(tx, userId); // losing their assignee below
    const requestIds = await requestsRepo.idsOfUser(tx, userId);
    for (const d of USER_FK_DECISIONS) await repo.repointUser(tx, d.table, d.column, DELETED_USER_ID, userId);
    await repo.deleteUser(tx, userId);
    // The record of a request to delete the account (deletionRequests.ts) holds the person's id: it goes with them.
    await requestsRepo.deleteWithoutPerson(tx, requestIds);

    // 9. What the caller removes in the same transaction (core erasure: the account's closed personal workspaces).
    //    Before step 10, so that the search there sees the final state: a file that only a page of such a workspace
    //    still named must go with the erasure, not be kept for a page that is deleted a moment later.
    const alsoGone = (opts.inTransaction && (await opts.inTransaction(tx))) || { gonePages: [] };

    // 10. The files left open in step 3. A page, task, comment or anything else that is left may still show one (a
    //    picture copied to a shared page; a file "Delete forever" kept for another page): that one stays, now
    //    "Deleted user"'s (step 8). The rest go. When the search can't be completed, all stay: wrongly keeping a
    //    file is the lesser fault (docs/design/delete-forever-files.md).
    if (maybeFiles.size) {
      let used: Set<string> | null = null;
      try {
        used = await repo.filesStillUsed(tx, [...maybeFiles.keys()], [...pageIds, ...alsoGone.gonePages], held.budget);
      } catch (e) {
        log.warn('account deletion: file search failed, files kept', { candidates: maybeFiles.size, error: e instanceof Error ? e.name : 'unknown' });
      }
      const at = new Date().toISOString();
      for (const [id, ext] of maybeFiles) {
        if (used && !used.has(id)) await removeLooseFile(id, ext);
        else await repo.keepFileDetached(tx, id, at);
      }
    }

    // 11. The notebooks that stay and the ones of other people the user could manage: the user's grants went with
    //    them, so one of these may have nobody left who can manage it. The app's rule for that, the same as when
    //    someone leaves a workspace (grants.ensureManagers), makes the people with a personal Edit grant managers;
    //    with none, an owner or admin of the workspace can take the notebook over. Only these notebooks are looked
    //    at, never the workspace's others.
    const affected = [...kept, ...managed];
    for (const ws of new Set(affected.map((n) => n.workspaceId))) {
      const ids = affected.filter((n) => n.workspaceId === ws).map((n) => n.id);
      await grantsRepo.ensureManagers(tx, ws, ids);
      for (const id of ids) if (await grantsRepo.orphaned(tx, id, ws)) unmanaged.push(id);
    }
  });
  for (let n = 1; ; n++) {
    try {
      // The core's erasure brings its own full answer (opts.erasure); every other deletion asks before each attempt.
      const before = opts.coreErasure && opts.erasure ? undefined : await othersBefore(db, userId, !!opts.coreErasure);
      await accountDeletionHooks.beforeTransaction?.();
      await attempt(before);
      break;
    } catch (err) {
      if (!(err instanceof HeirGone)) throw err;
      // Inside a caller's transaction nothing can be rolled back here: the caller's whole transaction fails instead.
      if (n < PLAN_ATTEMPTS && !db.isTransaction) continue;
      log.warn('account deletion gave up: the workspace handover kept changing', { attempts: n });
      throw new HttpError(409, 'Your workspaces changed while your account was being deleted. Nothing was deleted. Try again.', 'delete_plan_changed');
    }
  }

  // After commit: bytes, sockets, access caches, events. Nothing here can fail the deletion.
  for (const p of filePaths) {
    try {
      fs.unlinkSync(p);
    } catch {
      /* already gone */
    }
  }
  void sweepSoon(); // stored objects only this account's files referenced (server/storage/files.ts)
  closeUserEvents(userId);
  closeUserCollab(userId);
  for (const id of pageIds) closeRoom(id);
  accessChanged(); // other people's open pages in notebooks that disappeared or were shared by the user
  for (const g of goneTasks) publish({ type: 'task-deleted', id: g.id, workspaceId: g.workspaceId });
  for (const id of unassigned) {
    const r = await repo.taskRow(db, id);
    if (r) publish({ type: 'task', task: await rowToTask(db, r as unknown as TaskRow) });
  }
  for (const w of treeWorkspaces) publish({ type: 'tree', workspaceId: w });
  for (const w of memberWorkspaces) publish({ type: 'members', workspaceId: w });
  if (deletedWorkspaceMembers.length) publish({ type: 'workspaces' }, { userIds: deletedWorkspaceMembers });
  if (newOwners.size) publish({ type: 'workspaces' }, { userIds: [...newOwners] });
  // Kept with only viewers in it: nobody can manage it until the operator assigns an owner (id only, no names).
  for (const id of ownerless) log.warn('account deletion left a workspace without an owner', { workspaceId: id });
  // Kept for what other people have in it, with nobody in it now: the operator decides (ids only, nobody's name).
  for (const k of keptForOthers) alert('account_deletion_workspace_kept', { workspaceId: k.id, reason: k.reason });
  // Left to people who can only read it, or to a group: an owner or admin of the workspace can take it over.
  for (const id of unmanaged) log.warn('account deletion left a notebook without a manager', { notebookId: id });
  return counts;
}
