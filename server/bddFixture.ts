// Test-only: the BDD sample data (features/fixtures/sample-data.json, docs/testing/bdd.md section 6) as a fresh account.
//   POST /api/__test/bdd-fixture            → { user, accessToken, refreshToken, workspaceId, ids }
//   GET  /api/__test/bdd-page/:pageId       → counts read from the page's doc (ink strokes, boxes, printouts)
// Mounted through server/testHooks.ts, so only with E2E_TEST_HOOKS=1 and NODE_ENV not "production" (checked when the
// app is built and again on every request). Every call makes a new user with its own workspace, so scenarios run in
// parallel against one server. The data goes in with the same statements the demo seed uses (server/demo.ts).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as Y from 'yjs';
import bcrypt from 'bcryptjs';
import express, { Router } from 'express';
import { newId, now, pickColor } from './db.ts';
import { inTx, run } from './platform/db/index.ts';
import { runAsync } from './platform/db/dual.ts';
import { withSystemScope, type Db } from './data/db.ts';
import { createTask as createTaskIn, updateTask as updateTaskIn } from './data/tasks/repo.ts';
import * as pagesCore from './data/pages/core.ts';
import { pageDocState } from './data/pages/repo.ts';
import { setLockPasswordHash } from './data/locks/repo.ts';
import { hashLockPassword } from './locks.ts';
import { extractPage } from './collab.ts';
import { issueSession } from './auth.ts';
import { FILES_DIR } from './config.ts';
import { BOXES_KEY, INK_KEY, boxField, newBoxMap } from '../shared/pageDoc.ts';
import { PRINTOUTS_KEY } from '../shared/printout.ts';

// ── The fixture file ──

interface FxBlock {
  type: 'paragraph' | 'task' | 'image' | 'repeat';
  text?: string;
  task?: string;
  file?: string;
  width?: number;
  count?: number;
  block?: FxBlock;
}
interface FxBox {
  id: string;
  x: number;
  y: number;
  width: number;
  blocks: FxBlock[];
}
interface FxPage {
  id: string;
  title: string;
  locked?: boolean;
  boxes: FxBox[];
}
interface FxSection {
  id: string;
  name: string;
  /** Fixture id of an earlier section of the same notebook: this one is its subsection. */
  parent?: string;
  private?: boolean;
  pages: FxPage[];
}
export interface Fixture {
  user: { id: string; name: string; email: string };
  people: { id: string; name: string }[];
  workspace: { id: string; name: string };
  lockedNotesPassword: string;
  notebooks: { id: string; name: string; sections: FxSection[] }[];
  tasks: { id: string; title: string; page: string | null; done: boolean; assignee?: string }[];
  notifications: { id: string; kind: string; from: string; page?: string; task?: string; text: string; read: boolean }[];
}

/** Where the fixtures are: NV_BDD_FIXTURES, else features/fixtures under the server's working directory. */
export const fixturesDir = () => path.resolve(process.env.NV_BDD_FIXTURES || 'features/fixtures');

export function loadFixture(dir = fixturesDir()): Fixture {
  return JSON.parse(fs.readFileSync(path.join(dir, 'sample-data.json'), 'utf8')) as Fixture;
}

// ── Page documents ──

const el = (name: string, attrs: Record<string, unknown> = {}, children: (Y.XmlElement | Y.XmlText)[] = []) => {
  const e = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v as string);
  if (children.length) e.insert(0, children);
  return e;
};
const paragraph = (s: string) => {
  if (!s) return el('paragraph');
  const t = new Y.XmlText();
  t.insert(0, s);
  return el('paragraph', {}, [t]);
};

/** The blocks of a box as ProseMirror-shaped Yjs nodes (the web editor's schema, as server/demoContent.ts builds them). */
function blocksOf(blocks: FxBlock[], refs: { task: (id: string) => string; image: (file: string) => string }): Y.XmlElement[] {
  const out: Y.XmlElement[] = [];
  for (const b of blocks) {
    if (b.type === 'paragraph') out.push(paragraph(b.text ?? ''));
    else if (b.type === 'task') out.push(el('taskRef', { taskId: refs.task(b.task!) }));
    else if (b.type === 'image') out.push(el('image', { src: refs.image(b.file!), alt: b.file! }));
    else if (b.type === 'repeat')
      for (let n = 1; n <= (b.count ?? 0); n++)
        out.push(...blocksOf([{ ...b.block!, text: b.block!.text?.replace(/\{n\}/g, String(n)) }], refs));
  }
  return out;
}

/** A canvas page doc: one box per fixture box, at its place and width (shared/pageDoc.ts). */
export function buildPageDoc(page: FxPage, refs: { task: (id: string) => string; image: (file: string) => string }): Y.Doc {
  const doc = new Y.Doc();
  doc.transact(() => {
    const boxes = doc.getMap<unknown>(BOXES_KEY);
    page.boxes.forEach((b, i) => {
      boxes.set(b.id, newBoxMap({ x: b.x, y: b.y, w: b.width, z: i + 1 }));
      doc.getXmlFragment(boxField(b.id)).insert(0, blocksOf(b.blocks, refs));
    });
  });
  return doc;
}

// ── Seeding ──

export interface Seeded {
  user: { id: string; name: string; email: string };
  accessToken: string;
  refreshToken: string;
  workspaceId: string;
  /** Fixture id → real id (notebooks, sections, pages, tasks, notifications, people). */
  ids: Record<string, string>;
}

/** A fresh account holding the sample data. `tag` keeps emails unique per call. */
export async function seedBddFixture(fx: Fixture = loadFixture(), dir = fixturesDir()): Promise<Seeded> {
  const tag = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  const ids: Record<string, string> = {};
  const userId = newId();
  ids[fx.user.id] = userId;
  const email = fx.user.email.replace('@', `+${tag}@`).toLowerCase();
  const lockHash = await hashLockPassword(fx.lockedNotesPassword);
  const pwHash = bcrypt.hashSync(crypto.randomBytes(12).toString('base64url'), 4); // nobody signs in with a password
  let wsId = '';

  await withSystemScope('bdd fixture', (db) =>
    inTx(db, async (tx: Db) => {
      const ts = now();
      await run(tx, 'INSERT INTO users (id, email, name, password_hash, color, created_at, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        userId, email, fx.user.name, pwHash, pickColor(), ts, ts,
      ]);
      // The people only act (notification senders); they are not members, so the workspace stays private to the user
      // (a locked page must be one nobody else can see).
      for (const p of fx.people) {
        const id = newId();
        ids[p.id] = id;
        await run(tx, 'INSERT INTO users (id, email, name, password_hash, color, created_at, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
          id, `${p.id}+${tag}@bdd.test`, p.name, pwHash, pickColor(), ts, ts,
        ]);
      }
      // The workspace without the starter notebook createWorkspace() seeds.
      wsId = newId();
      ids[fx.workspace.id] = wsId;
      await run(tx, 'INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)', [wsId, fx.workspace.name, userId, ts]);
      await run(tx, "INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", [wsId, userId, ts]);

      const pages: { fx: FxPage; id: string }[] = [];
      for (const [ni, nb] of fx.notebooks.entries()) {
        const nbId = newId();
        ids[nb.id] = nbId;
        await run(tx, 'INSERT INTO notebooks (id, workspace_id, name, color, visibility, created_by, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
          nbId, wsId, nb.name, '#6366f1', 'private', userId, ni + 1, ts,
        ]);
        for (const [si, sec] of nb.sections.entries()) {
          const secId = newId();
          ids[sec.id] = secId;
          await run(tx, 'INSERT INTO sections (id, notebook_id, parent_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
            secId, nbId, sec.parent ? ids[sec.parent] : null, sec.name, si ? '#0ea5e9' : '#6366f1', si + 1, ts,
          ]);
          for (const [pi, pg] of sec.pages.entries()) {
            const pageId = newId();
            ids[pg.id] = pageId;
            await run(tx, "INSERT INTO pages (id, section_id, title, kind, position, created_by, created_at, updated_at, updated_by) VALUES (?, ?, ?, 'canvas', ?, ?, ?, ?, ?)", [
              pageId, secId, pg.title, pi + 1, userId, ts, ts, userId,
            ]);
            await run(tx, 'INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)', [pageId, pg.title, '']);
            pages.push({ fx: pg, id: pageId });
          }
        }
      }

      for (const t of fx.tasks) {
        const task = await createTaskIn(tx, userId, wsId, {
          title: t.title,
          pageId: t.page ? ids[t.page] : undefined,
          assigneeId: t.assignee ? ids[t.assignee] : undefined,
        });
        // createTask always makes an open task (it does not take a status): a done one is ticked after.
        if (t.done) await updateTaskIn(tx, userId, task.id, { status: 'done' });
        ids[t.id] = task.id;
      }

      for (const { fx: pg, id: pageId } of pages) {
        const files: unknown[][] = [];
        const image = (file: string) => {
          const bytes = fs.readFileSync(path.join(dir, file));
          const ext = path.extname(file).toLowerCase() || '.png';
          const fileId = crypto.randomBytes(16).toString('hex');
          fs.mkdirSync(FILES_DIR, { recursive: true });
          fs.writeFileSync(path.join(FILES_DIR, fileId + ext), bytes);
          files.push([fileId, wsId, pageId, file, ext, ext === '.png' ? 'image/png' : 'application/octet-stream', bytes.length, userId, ts]);
          return `/uploads/${fileId}${ext}`;
        };
        const doc = buildPageDoc(pg, { task: (id) => ids[id] ?? id, image });
        for (const f of files)
          await run(tx, 'INSERT INTO files (id, workspace_id, page_id, name, ext, mime, size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', f);
        const { text } = extractPage(doc);
        await runAsync(tx, pagesCore.saveSeededDoc(pageId, Buffer.from(Y.encodeStateAsUpdate(doc)), text));
        if (pg.locked) {
          await run(tx, 'UPDATE pages SET locked_by = ?, locked_at = ? WHERE id = ?', [userId, ts, pageId]);
          await run(tx, "UPDATE pages_fts SET text = '' WHERE page_id = ?", [pageId]);
        }
      }

      // Newest first in the inbox: the order of the fixture.
      const base = Date.now();
      for (const [i, n] of fx.notifications.entries()) {
        const id = newId();
        ids[n.id] = id;
        const at = new Date(base - (i + 1) * 60_000).toISOString();
        const link = n.page ? `/w/${wsId}/p/${ids[n.page]}` : n.task ? `/w/${wsId}/tasks/my` : null;
        const kind = n.kind === 'assignment' ? 'assigned' : n.kind === 'reply' ? 'comment' : n.kind;
        await run(tx, 'INSERT INTO notifications (id, user_id, workspace_id, kind, actor_id, title, body, link, data, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
          id, userId, wsId, kind, ids[n.from] ?? null, n.text, '', link, null, at, n.read ? at : null,
        ]);
      }
    }),
  );
  await withSystemScope('bdd fixture', (db) => setLockPasswordHash(db, userId, lockHash));
  const s = await issueSession(userId, 'bdd');
  return { user: { id: userId, name: fx.user.name, email }, accessToken: s.accessToken, refreshToken: s.refreshToken, workspaceId: wsId, ids };
}

/** Counts read from a page's current doc (the live room's when it is open). */
export async function pageCounts(pageId: string): Promise<{ ink: number; boxes: number; printouts: number } | null> {
  const state = await withSystemScope('bdd page readout', (db) => pageDocState(db, pageId));
  if (!state) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return { ink: doc.getMap(INK_KEY).size, boxes: doc.getMap(BOXES_KEY).size, printouts: doc.getMap(PRINTOUTS_KEY).size };
}

export const bddFixtureRoutes = Router();

bddFixtureRoutes.post('/bdd-fixture', express.json(), async (_req, res) => {
  try {
    res.json(await seedBddFixture());
  } catch (e) {
    console.error('[bdd-fixture]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

bddFixtureRoutes.get('/bdd-page/:pageId', async (req, res) => {
  try {
    const c = await pageCounts(req.params.pageId);
    if (!c) return void res.status(404).json({ error: 'Not found' });
    res.json(c);
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});
