// "Export my data" (GET /api/me/export): one person's own data as a zip, for any signed-in user.
//
//   README.txt                      what is in the archive
//   profile.json                    account, workspace memberships, pages shared with them
//   notification-settings.json      delivery settings, quiet hours, registered devices (no tokens)
//   tasks.json                      tasks they created or are assigned, that they can still see
//   comments.json                   comments they wrote, on pages they can still open
//   pages/<Workspace>/<Notebook>/<Section>/<Title>.md
//                                   every page they can open, as Markdown
//   pages/Shared with me/<Title>.md pages they reach only through a page share (no notebook or
//                                   workspace names: a share never reveals anything around the page)
//   files/<id><ext>                 files they uploaded that they can still see
//
// Scope is exactly what the person can see in the app today: the same access rules as everywhere
// else (PAGE_VISIBLE, TASK_VISIBLE, pageAccess, canReadFile). Other people's private notebooks,
// other workspaces and anyone else's settings never appear. Unlike the workspace export
// (server/export.ts, owners and admins), this is not a restorable backup.
import { now } from './db.ts';
import { withAccountReadScope, type Db } from './data/db.ts';
import { yielder } from './platform/db/index.ts';
import { notebookAccess, pageAccess } from './data/access/repo.ts';
import * as repo from './data/export/repo.ts';
import { PUBLIC_URL, VERSION } from './config.ts';
import { readFileBytes } from './storage/files.ts';
import { pageMarkdown, safeName } from './export.ts';
import { canReadFileAsync } from './routes/files.ts';
import { currentViewer } from './viewer.ts';
import { writeZipAsync, type ZipEntry } from './zip.ts';
import { APP_NAME } from '../shared/config.ts';
import { sectionAncestry } from '../shared/sections.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

/** Uploaded files beyond this total are listed in the archive but not copied into it (the zip is built in memory). */
export const MAX_EXPORT_FILE_BYTES = 250 * 1024 * 1024;

const json = (v: unknown) => Buffer.from(JSON.stringify(v, null, 2));

/**
 * Reads only, on a read scope (on Postgres the asynchronous read pool), and the event loop runs between pages and while
 * the zip is compressed: a big export no longer holds up every other request (it did for seconds on Postgres).
 */
export async function exportUserData(userId: string): Promise<{ zip: Buffer; filename: string }> {
  return withAccountReadScope(userId, (db) => exportIn(db, userId));
}

async function exportIn(db: Db, userId: string): Promise<{ zip: Buffer; filename: string }> {
  const breathe = yielder();
  const user = (await repo.profile(db, userId))!;
  const memberships = await repo.memberships(db, userId);
  const wsName = new Map(memberships.map((w) => [w.id as string, w.name as string]));

  // ── Pages: every page they can open ──
  const pages = await repo.visiblePagesWithPlace(db, userId);
  const sectionsByNotebook = new Map<string, { id: string; parentId: string | null; name: string }[]>();
  const sectionsOf = async (notebookId: string) => {
    let list = sectionsByNotebook.get(notebookId);
    if (!list) {
      list = (await repo.sectionsOfNotebook(db, notebookId)).map((s) => ({
        id: s.id,
        parentId: s.parent_id,
        name: s.name,
      }));
      sectionsByNotebook.set(notebookId, list);
    }
    return list;
  };
  // Task titles for task references inside pages: only tasks they can see.
  const visibleTasks = new Map(
    (await repo.visibleTaskTitles(db, userId)).map((t) => [t.id as string, t]),
  );
  const taskLookup = (id: string) => {
    const t = visibleTasks.get(id);
    return t && { title: t.title as string, done: t.status === 'done', due: t.due_date as string | null };
  };

  // ── Files: the ones they uploaded and can still see ──
  const uploaded = await repo.uploadedBy(db, userId);
  const files: Row[] = [];
  const skipped: Row[] = [];
  const fileEntries: ZipEntry[] = [];
  let bytes = 0;
  const viewer = currentViewer();
  const sid = viewer && viewer.userId === userId ? viewer.sid : null; // as canReadFile's default
  for (const f of uploaded) {
    await breathe();
    if (!(await canReadFileAsync(db, f.id, userId, sid))) continue;
    const meta = { id: f.id, name: f.name, mime: f.mime, size: f.size, createdAt: f.created_at, path: `files/${f.id}${f.ext}` };
    if (bytes + f.size > MAX_EXPORT_FILE_BYTES) {
      skipped.push({ ...meta, path: undefined, reason: 'archive size limit' });
      continue;
    }
    const data = await readFileBytes(f as { id: string; ext: string; sha256: string | null });
    if (!data) continue;
    bytes += f.size;
    files.push(meta);
    fileEntries.push({ name: meta.path, data });
  }
  const inArchive = new Set(files.map((f) => f.path.slice('files/'.length)));

  const entries: ZipEntry[] = [];
  const used = new Set<string>();
  const pageList: Row[] = [];
  for (const pg of pages) {
    await breathe();
    const a = await pageAccess(db, pg.id, userId);
    if (!a) continue;
    const folders = a.viaPageShare
      ? ['Shared with me']
      : [wsName.get(pg.workspace_id) ?? 'Workspace', pg.notebook, ...sectionAncestry(await sectionsOf(pg.notebook_id), pg.section_id).map((s) => s.name)];
    const dir = ['pages', ...folders.map(safeName)].join('/');
    let file = `${dir}/${safeName(pg.title)}`;
    for (let i = 2; used.has(file); i++) file = `${dir}/${safeName(pg.title)} (${i})`;
    used.add(file);
    const up = '../'.repeat(file.split('/').length - 1);
    // Upload links: to the copy in this archive when there is one, else to the file on the server (opening it asks to sign in).
    const md = pageMarkdown(pg.title, pg.ydoc, taskLookup).replace(/\/uploads\/([0-9a-f]{32}(?:\.[a-z0-9]{1,10})?)/g, (whole, name: string) =>
      inArchive.has(name) ? `${up}files/${name}` : `${PUBLIC_URL}${whole}`,
    );
    entries.push({ name: `${file}.md`, data: Buffer.from(md) });
    pageList.push({
      id: pg.id,
      title: pg.title,
      path: `${file}.md`,
      access: a.viaPageShare ? (a.canEdit ? 'page share (can edit)' : 'page share (view only)') : a.canEdit ? 'edit' : 'view',
      createdAt: pg.created_at,
      updatedAt: pg.updated_at,
    });
  }

  // ── Tasks they created or are assigned (and can still see) ──
  const tasks: Row[] = [];
  for (const t of await repo.myTasks(db, userId)) {
    await breathe();
    // The page's title only when they can open the page.
    const canOpen = !!t.page_id && !!(await pageAccess(db, t.page_id, userId));
    tasks.push({
      ...t,
      created_by_me: !!t.created_by_me,
      assigned_to_me: !!t.assigned_to_me,
      workspace: wsName.get(t.workspace_id) ?? null,
      page: canOpen ? ((await repo.pageTitle(db, t.page_id)) ?? null) : null,
      page_id: canOpen ? t.page_id : null,
      reminders: await repo.myTaskReminders(db, t.id, userId),
    });
  }

  // ── Comments they wrote, on pages they can still open ──
  const comments: Row[] = [];
  for (const c of await repo.myComments(db, userId)) {
    await breathe();
    if (await pageAccess(db, c.page_id, userId)) comments.push(c);
  }

  // ── Requests to open a notebook they made (migration 033); the notebook's name only where they can open it now ──
  const accessRequests: Row[] = [];
  for (const r of await repo.myAccessRequests(db, userId))
    accessRequests.push({
      ...r,
      notebook: (await notebookAccess(db, r.notebook_id as string, userId)) ? ((await repo.notebookName(db, r.notebook_id as string)) ?? null) : null,
      workspace: wsName.get(r.workspace_id as string) ?? null,
    });

  // ── Notification settings (secrets such as push endpoints and device tokens are left out) ──
  const settings = await repo.notificationSettings(db, userId);
  const notificationSettings = {
    settings: settings
      ? { ...settings, email_enabled: !!settings.email_enabled, digest_enabled: !!settings.digest_enabled }
      : { note: 'Defaults: you have not changed your notification settings.' },
    quietHours: (await repo.quietHours(db, userId)).map((q) => ({
      ...q,
      workspace: wsName.get(q.workspace_id) ?? null,
    })),
    calendarFeed: await repo.hasCalendarFeed(db, userId),
    browserPush: await repo.pushSubscriptions(db, userId),
    mobileDevices: await repo.deviceTokens(db, userId),
  };

  const profile = {
    app: APP_NAME,
    appVersion: VERSION,
    exportedAt: now(),
    account: { id: user.id, email: user.email, name: user.name, color: user.color, createdAt: user.created_at, emailVerifiedAt: user.email_verified_at },
    workspaces: memberships.map((w) => ({ id: w.id, name: w.name, role: w.role, joinedAt: w.joined_at })),
    pages: pageList,
    files,
    filesNotIncluded: skipped,
  };

  const readme = `${APP_NAME} data export for ${user.email}, ${profile.exportedAt}

profile.json                 your account, workspaces, the pages listed below, and your files
notification-settings.json   how and when you are notified
tasks.json                   tasks you created or are assigned
comments.json                comments you wrote
pages/                       every page you can open, as Markdown
files/                       files you uploaded

Only what you can see in ${APP_NAME} today is included. A workspace owner or admin can export a
whole workspace, including a backup that can be imported again, from Settings.
`;
  entries.unshift(
    { name: 'README.txt', data: Buffer.from(readme) },
    { name: 'profile.json', data: json(profile) },
    { name: 'notification-settings.json', data: json(notificationSettings) },
    { name: 'tasks.json', data: json(tasks) },
    { name: 'comments.json', data: json(comments) },
    { name: 'access-requests.json', data: json(accessRequests) },
  );
  entries.push(...fileEntries);
  const stamp = new Date().toISOString().slice(0, 10);
  return { zip: await writeZipAsync(entries), filename: `${APP_NAME} data ${stamp}.zip` };
}
