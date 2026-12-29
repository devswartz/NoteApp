// "Delete forever" also removes the page's files (server/data/files/purge.ts, server/data/trash/core.ts;
// docs/design/delete-forever-files.md). Mostly tests for removing TOO MUCH: a file must stay while anything, anywhere,
// still names it. Everything runs on the local disk store in the test's own data folder, or on a wrapper around it.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { settled, storedPath } from './helpers/storage.ts';
import { collabClient, synced, waitFor } from './helpers/collab.ts';

const PG = process.env.DB_DRIVER === 'postgres';
const DAY = 86_400_000;

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let storage: typeof import('../server/storage/files.ts');
let purge: typeof import('../server/data/files/purge.ts');
let collab: typeof import('../server/collab.ts');
let owner: TestUser;

const SETTINGS = ['PURGE_DELETES_FILES', 'TRASH_EXPIRY_DELETES_FILES', 'PURGE_FILES_WARN', 'PURGE_FILES_SEARCH_MS'];

before(async () => {
  for (const k of SETTINGS) delete process.env[k];
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  storage = await import('../server/storage/files.ts');
  purge = await import('../server/data/files/purge.ts');
  collab = await import('../server/collab.ts');
  owner = await app.signUp('Purge Owner');
});
after(async () => {
  storage.setFileStorage(null);
  await app.close();
});
beforeEach(() => {
  for (const k of SETTINGS) delete process.env[k];
  purge.searchHooks.afterRooms = null;
  purge.searchHooks.beforeTable = null;
  storage.sweepHooks.beforeObjectDelete = null;
});

// ── Helpers ──

interface Space {
  u: TestUser;
  ws: string;
  nb: string;
  section: string;
}
interface Upload {
  id: string;
  url: string;
  path: string;
  sha256: string;
}

async function space(u: TestUser = owner, name = 'Files'): Promise<Space> {
  const ws = (await app.call('POST', '/workspaces', u.token, { name })).data.id as string;
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Notebook' })).data as { id: string; sectionId: string };
  return { u, ws, nb: nb.id, section: nb.sectionId };
}

const newPage = async (s: Space, title = 'Page', section = s.section) => (await app.call('POST', `/sections/${section}/pages`, s.u.token, { title })).data.id as string;

/** Uploads a file with its own content (so no other row shares the object), attached to `pageId` when given. */
async function upload(s: Space, pageId: string | null, body: Buffer = Buffer.from(`file ${crypto.randomUUID()}`)): Promise<Upload> {
  const r = await fetch(`${app.origin}/api/workspaces/${s.ws}/files${pageId ? `?pageId=${pageId}` : ''}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${s.u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(body),
  });
  assert.equal(r.status, 200, 'upload');
  const data = (await r.json()) as { id: string; url: string };
  const row = db.prepare('SELECT sha256 FROM files WHERE id = ?').get(data.id) as { sha256: string };
  return { id: data.id, url: data.url, path: await storedPath(data.id), sha256: row.sha256 };
}

/** Writes a paragraph into a page's document the way the server does (the open room, or the saved document). */
function write(pageId: string, text: string) {
  collab.editPageDoc(pageId, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment('default').push([p]);
  });
}

/** A page with one attached file whose link is in the page's text. */
async function pageWithFile(s: Space, title = 'Has a file'): Promise<{ page: string; file: Upload }> {
  const page = await newPage(s, title);
  const file = await upload(s, page);
  write(page, `see ${file.url}`);
  return { page, file };
}

const toTrash = async (s: Space, page: string) => assert.equal((await app.call('DELETE', `/pages/${page}`, s.u.token)).status, 200, 'to Trash');
const forever = (s: Space, kind: string, id: string) => app.call('DELETE', `/trash/${kind}/${id}`, s.u.token);
async function deleteForever(s: Space, page: string) {
  await toTrash(s, page);
  assert.equal((await forever(s, 'page', page)).status, 200, 'delete forever');
  assert.equal(db.prepare('SELECT 1 FROM pages WHERE id = ?').get(page), undefined, 'the page is gone');
}

const row = (f: Upload) => db.prepare('SELECT id, workspace_id, page_id, detached_at FROM files WHERE id = ?').get(f.id) as { id: string; workspace_id: string | null; page_id: string | null; detached_at: string | null } | undefined;
const blobRow = (f: Upload) => db.prepare('SELECT refs FROM file_blobs WHERE sha256 = ?').get(f.sha256) as { refs: number } | undefined;

async function assertGone(f: Upload, why = 'file') {
  assert.equal(row(f), undefined, `${why}: the database record is gone`);
  await settled();
  assert.equal(fs.existsSync(f.path), false, `${why}: the stored object is gone`);
  assert.equal(blobRow(f), undefined, `${why}: nothing tracks the object any more`);
}
async function assertKept(f: Upload, why = 'file') {
  assert.ok(row(f), `${why}: the database record stays`);
  await settled();
  assert.equal(fs.existsSync(f.path), true, `${why}: the stored object stays`);
}

/** Captures what the server logs (stdout and stderr) while `fn` runs. */
async function logged(fn: () => Promise<unknown>): Promise<string> {
  let out = '';
  const streams = [process.stdout, process.stderr];
  const originals = streams.map((s) => s.write);
  for (const s of streams)
    s.write = ((chunk: unknown, ...rest: unknown[]) => {
      out += String(chunk);
      const cb = rest.find((x) => typeof x === 'function') as (() => void) | undefined;
      cb?.();
      return true;
    }) as typeof s.write;
  try {
    await fn();
  } finally {
    streams.forEach((s, i) => (s.write = originals[i]));
  }
  return out;
}

// ── What goes ──

test('delete forever removes the page\'s files: the record and the stored object; other files are untouched', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const second = await upload(s, a.page); // attached, but its link is nowhere: goes too
  const other = await pageWithFile(s, 'Stays');
  const loose = await upload(s, null); // uploaded to the workspace without a page

  await toTrash(s, a.page);
  await assertKept(a.file, 'in the Trash');
  assert.equal(row(a.file)!.page_id, a.page);

  assert.equal((await forever(s, 'page', a.page)).status, 200);
  await assertGone(a.file);
  await assertGone(second);
  await assertKept(other.file, 'a file of a page that stays');
  assert.equal(row(other.file)!.page_id, other.page);
  assert.equal(row(other.file)!.detached_at, null);
  await assertKept(loose, 'a file without a page');
});

test('a section and a notebook deleted forever take the files of all their pages', async () => {
  const s = await space();
  const sub = (await app.call('POST', `/notebooks/${s.nb}/sections`, s.u.token, { name: 'Sub' })).data.id as string;
  const p1 = await newPage(s, 'In the section', sub);
  const f1 = await upload(s, p1);
  write(p1, f1.url);
  const keep = await pageWithFile(s, 'Elsewhere');
  write(keep.page, `also ${f1.url}`); // used by a page outside the section
  const f2 = await upload(s, p1);

  assert.equal((await app.call('DELETE', `/sections/${sub}`, s.u.token)).status, 200);
  assert.equal((await forever(s, 'section', sub)).status, 200);
  await assertGone(f2, 'only in the section');
  await assertKept(f1, 'used outside the section');

  // The notebook: its remaining page, and with it the last use of f1.
  assert.equal((await app.call('DELETE', `/notebooks/${s.nb}`, s.u.token)).status, 200);
  assert.equal((await forever(s, 'notebook', s.nb)).status, 200);
  await assertGone(keep.file, 'in the notebook');
  await assertGone(f1, 'its last use went with the notebook');
});

test('the same content uploaded twice: deleting one page removes its record, the shared object stays for the other', async () => {
  const s = await space();
  const body = Buffer.from(`same bytes ${crypto.randomUUID()}`);
  const p1 = await newPage(s);
  const p2 = await newPage(s);
  const f1 = await upload(s, p1, body);
  const f2 = await upload(s, p2, body);
  assert.equal(f1.sha256, f2.sha256);
  await deleteForever(s, p1);
  assert.equal(row(f1), undefined);
  await settled();
  assert.equal(fs.existsSync(f2.path), true, 'the object is still there for the other record');
  assert.equal(blobRow(f2)!.refs, 1);
  await deleteForever(s, p2);
  await assertGone(f2);
});

// ── What stays: one test per place a file can be named ──

test('used on another page (copy and paste): stays; goes when that page is deleted forever too', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Pasted here');
  write(b, `pasted ${a.file.url}`);
  await deleteForever(s, a.page);
  await assertKept(a.file);
  const r = row(a.file)!;
  assert.equal(r.page_id, null);
  assert.equal(r.workspace_id, null, 'private to the uploader, as before');
  assert.ok(r.detached_at, 'marked: it can go with its last page');
  const got = await app.fetchFile(a.file.url, s.u);
  assert.equal(got.status, 200, 'still downloads');
  await got.arrayBuffer();

  await deleteForever(s, b);
  await assertGone(a.file, 'after the last page');
});

test('two pages share a file: deleted in the other order (the copy first, the original last) it goes with the last one', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Copy');
  write(b, `pasted ${a.file.url}`);
  await deleteForever(s, b);
  await assertKept(a.file, 'its own page is still there');
  assert.equal(row(a.file)!.page_id, a.page);
  await deleteForever(s, a.page);
  await assertGone(a.file);
});

test('two pages share a file and are deleted at the same time: a third page that uses it keeps it', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Copy');
  write(b, a.file.url);
  const c = await newPage(s, 'Third');
  write(c, a.file.url);
  const lone = await pageWithFile(s, 'Lone'); // deleted in the same moment, used nowhere else
  for (const p of [a.page, b, lone.page]) await toTrash(s, p);
  const results = await Promise.all([forever(s, 'page', a.page), forever(s, 'page', b), forever(s, 'page', lone.page)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
  await assertKept(a.file, 'the third page uses it');
  await assertGone(lone.file);
  await deleteForever(s, c);
  await assertGone(a.file, 'after the third page');
});

test('two pages share a file and are deleted at the same time, nothing else uses it: no error, and it is never half gone', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Copy');
  write(b, a.file.url);
  await toTrash(s, a.page);
  await toTrash(s, b);
  const results = await Promise.all([forever(s, 'page', a.page), forever(s, 'page', b)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  await settled();
  // Either both deletions saw each other (gone) or each saw the other's page still there (kept, and marked).
  const r = row(a.file);
  assert.equal(fs.existsSync(a.file.path), !!r, 'record and object agree');
  if (r) assert.ok(r.detached_at);
});

test('used on a page that is in the Trash: stays; restoring that page keeps it working; goes when that page is deleted forever', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Trashed copy');
  write(b, a.file.url);
  await toTrash(s, b);
  await deleteForever(s, a.page);
  await assertKept(a.file, 'a page in the Trash can be restored');
  assert.equal((await app.call('POST', `/trash/page/${b}/restore`, s.u.token)).status, 200);
  await assertKept(a.file);
  await deleteForever(s, b);
  await assertGone(a.file);
});

test('restore from the Trash before deleting: the restored page keeps its own files, and files it shares', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  await toTrash(s, a.page);
  assert.equal((await app.call('POST', `/trash/page/${a.page}/restore`, s.u.token)).status, 200);
  assert.equal((await forever(s, 'page', a.page)).status, 404, 'not in the Trash any more');
  await assertKept(a.file);
  assert.equal(row(a.file)!.page_id, a.page);
  // Another page with the same file goes: the restored page still has it.
  const b = await newPage(s, 'Copy');
  write(b, a.file.url);
  await deleteForever(s, b);
  await assertKept(a.file);
});

test('used on a page in another workspace, of another person: stays', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const stranger = await app.signUp('Purge Stranger');
  const theirs = await space(stranger, 'Elsewhere');
  const b = await newPage(theirs, 'Their page');
  write(b, `from a friend: ${a.file.url}`);
  await deleteForever(s, a.page);
  await assertKept(a.file);
  await deleteForever(theirs, b);
  await assertGone(a.file);
});

test('used on a page somebody has open, not saved yet: stays', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Open');
  const client = collabClient(app, b, s.u.token);
  try {
    await synced(client);
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`pasting ${a.file.url}`)]);
    client.doc.getXmlFragment('default').push([p]);
    await waitFor(() => collab.liveDocStates().some((st) => Buffer.from(st).includes(a.file.id)), 3000, 'the paste to reach the server');
    assert.ok(!String((db.prepare('SELECT text FROM pages WHERE id = ?').get(b) as { text: string | null }).text ?? '').includes(a.file.id), 'not saved yet');
    await deleteForever(s, a.page);
    await assertKept(a.file);
  } finally {
    client.destroy();
  }
});

test('the deleted page itself still open in a browser does not keep its files', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const client = collabClient(app, a.page, s.u.token);
  try {
    await synced(client);
    await toTrash(s, a.page);
    assert.equal((await forever(s, 'page', a.page)).status, 200);
    await assertGone(a.file);
  } finally {
    client.destroy();
  }
});

// Every searched column, one subtest each: the file's link is put there, the page is deleted forever, the file stays;
// the link is taken out, a page with the link is deleted forever, the file goes.
test('every place in the database that can hold a link keeps the file', async (t) => {
  const s = await space();
  const stranger = await app.signUp('Purge Seeder');
  const far = await space(stranger, 'Far away');
  // Rows through the API where there is one, so both databases have them.
  const farPage = await newPage(far, 'Far page');
  await app.call('POST', `/workspaces/${far.ws}/tasks`, stranger.token, { title: 'Far task', pageId: farPage });
  const graph = await app.call('POST', `/workspaces/${far.ws}/flow/graphs`, stranger.token, { name: 'Far graph' });
  if (graph.status === 200 && graph.data?.id) await app.call('POST', `/flow/graphs/${graph.data.id}/nodes`, stranger.token, { name: 'Node', type: 'service' });

  const seeded: { table: string; rowid: number | bigint }[] = [];
  /** SQLite only: a row with placeholder values in a table that has none (constraints off for the insert). */
  const seed = (table: string) => {
    const cols = db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[];
    const need = cols.filter((c) => (c.notnull || c.pk) && c.dflt_value == null && !(c.pk && /INT/i.test(c.type)));
    const value = (c: { type: string }) => (/INT|REAL|NUM/i.test(c.type) ? 0 : /BLOB/i.test(c.type) ? Buffer.alloc(0) : `seed-${crypto.randomUUID()}`);
    db.pragma('foreign_keys = OFF');
    db.pragma('ignore_check_constraints = ON');
    try {
      const sql = need.length ? `INSERT INTO ${table} (${need.map((c) => c.name).join(', ')}) VALUES (${need.map(() => '?').join(', ')})` : `INSERT INTO ${table} DEFAULT VALUES`;
      seeded.push({ table, rowid: db.prepare(sql).run(...need.map(value)).lastInsertRowid });
    } finally {
      db.pragma('ignore_check_constraints = OFF');
      db.pragma('foreign_keys = ON');
    }
  };

  const untested: string[] = [];
  for (const [table, c] of Object.entries(purge.REFERENCE_COLUMNS)) {
    const key = purge.REFERENCE_KEYS[table] ?? ['id'];
    const columns = [...(c.text ?? []).map((name) => ({ name, kind: 'text' })), ...(c.blob ?? []).map((name) => ({ name, kind: 'blob' })), ...(table === 'flow_revisions' ? [{ name: 'snapshot', kind: 'gzip' }] : [])];
    // A row that is not one of this test's own pages (those are deleted).
    const pick = () => db.prepare(`SELECT * FROM ${table} ${table === 'pages' ? 'WHERE id = ?' : ''} LIMIT 1`).get(...(table === 'pages' ? [farPage] : [])) as Record<string, unknown> | undefined;
    if (!pick() && !PG) seed(table);
    const target = pick();
    for (const col of columns) {
      if (!target) {
        untested.push(`${table}.${col.name}`);
        continue;
      }
      await t.test(`${table}.${col.name}`, async () => {
        const a = await pageWithFile(s);
        const control = await upload(s, a.page); // same deletion, named nowhere: must go
        const where = key.map((k) => `${k} = ?`).join(' AND ');
        const keys = key.map((k) => target[k]);
        const link = `/uploads/${a.file.id}.txt`;
        const set = (v: unknown) => db.prepare(`UPDATE ${table} SET ${col.name} = ? WHERE ${where}`).run(v, ...keys);
        const original = target[col.name];
        if (col.kind === 'gzip') set(zlib.gzipSync(JSON.stringify({ nodes: [{ description: `![x](${link})` }] })));
        else if (col.kind === 'blob') set(Buffer.from(`\u0001\u0002${link}\u0003`, 'latin1'));
        else {
          try {
            set(`text ${link} text`);
          } catch {
            set(JSON.stringify({ html: `<img src="${link}">` })); // a column that must hold JSON
          }
        }
        try {
          await deleteForever(s, a.page);
          await assertKept(a.file, `named in ${table}.${col.name}`);
          await assertGone(control, 'named nowhere');
        } finally {
          set(original ?? null);
        }
        // The last use: a page that has the link, deleted forever.
        const last = await newPage(s, 'Last use');
        write(last, link);
        await deleteForever(s, last);
        await assertGone(a.file, `after ${table}.${col.name} was cleared`);
      });
    }
  }
  if (!PG) {
    db.pragma('foreign_keys = OFF');
    for (const r of seeded) db.prepare(`DELETE FROM ${r.table} WHERE rowid = ?`).run(r.rowid);
    db.pragma('foreign_keys = ON');
    assert.deepEqual(untested, [], 'every searched column was tested');
  }
  t.diagnostic(`columns without a row to test on this database: ${untested.length ? untested.join(', ') : 'none'}`);
});

test('every text and binary column of the schema is either searched or listed as skipped, with no column listed twice', { skip: PG && 'reads the SQLite schema; both schemas have the same tables and columns' }, () => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
  const undecided: string[] = [];
  for (const { name: table } of tables) {
    const skip = purge.REFERENCE_SKIP[table];
    const searched = purge.REFERENCE_COLUMNS[table];
    if (skip === '*') {
      assert.equal(searched, undefined, `${table} is both searched and skipped`);
      continue;
    }
    const cols = db.prepare(`PRAGMA table_xinfo(${JSON.stringify(table)})`).all() as { name: string; type: string }[];
    for (const c of cols) {
      if (/INT|REAL|NUM|BOOL/i.test(c.type)) continue; // numbers can't hold a link
      const isSearched = !!searched && [...(searched.text ?? []), ...(searched.blob ?? [])].includes(c.name);
      const isSkipped = (Array.isArray(skip) && skip.includes(c.name)) || purge.SKIP_BY_NAME.test(c.name);
      if (!isSearched && !isSkipped) undecided.push(`${table}.${c.name}`);
      if (isSearched && Array.isArray(skip) && skip.includes(c.name)) undecided.push(`${table}.${c.name} (listed twice)`);
    }
  }
  assert.deepEqual(undecided, [], 'new columns: add them to REFERENCE_COLUMNS (when unsure) or REFERENCE_SKIP in server/data/files/purge.ts');
  // And nothing searched that doesn't exist (a typo would make every search fail, and every file stay).
  const all = new Set(tables.map((x) => x.name));
  for (const [table, c] of Object.entries(purge.REFERENCE_COLUMNS)) {
    assert.ok(all.has(table), `${table} exists`);
    const names = new Set((db.prepare(`PRAGMA table_xinfo(${JSON.stringify(table)})`).all() as { name: string }[]).map((x) => x.name));
    for (const col of [...(c.text ?? []), ...(c.blob ?? []), ...(purge.REFERENCE_KEYS[table] ?? ['id'])]) assert.ok(names.has(col), `${table}.${col} exists`);
  }
});

test('a link inside a longer run of hex digits, and in upper-case text around it, still counts', () => {
  const id = crypto.randomBytes(16).toString('hex');
  const found = (v: string | Uint8Array) => {
    const out = new Set<string>();
    purge.eachFileId(v, (x) => out.add(x));
    return out;
  };
  assert.ok(found(`https://app.example/uploads/${id}.png?k=1`).has(id));
  assert.ok(found(`abc${id}def0123`).has(id), 'glued to other hex digits');
  assert.ok(found(Buffer.from(`\u0000\u00ff${id}\u0000`, 'latin1')).has(id), 'in bytes');
  assert.equal(found(id.slice(0, 31)).size, 0);
});

// ── New deletions only ──

test('files without a page are never removed because their link is in a deleted page: old orphans, workspace and account uploads, template copies, pre-042 files', async () => {
  const s = await space();
  const page = await newPage(s, 'Links to everything');
  // An orphan from before this feature: its page was deleted forever with the kill switch on (= the old behaviour).
  process.env.PURGE_DELETES_FILES = '0';
  const old = await pageWithFile(s, 'Deleted the old way');
  await deleteForever(s, old.page);
  delete process.env.PURGE_DELETES_FILES;
  assert.equal(row(old.file)!.detached_at, null);
  const inWorkspace = await upload(s, null);
  const acc = await fetch(`${app.origin}/api/uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${s.u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'avatar.txt' },
    body: new Uint8Array(Buffer.from(`account ${crypto.randomUUID()}`)),
  });
  assert.equal(acc.status, 200);
  const accId = ((await acc.json()) as { id: string }).id;
  const account: Upload = { id: accId, url: `/uploads/${accId}.txt`, path: await storedPath(accId), sha256: (db.prepare('SELECT sha256 FROM files WHERE id = ?').get(accId) as { sha256: string }).sha256 };
  // A pre-042 file (no stored object) and a template's copy, both attached to the page being deleted.
  const legacy = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO files (id, workspace_id, page_id, name, ext, mime, size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(legacy, s.ws, page, 'old.txt', '.txt', 'text/plain', 3, s.u.user.id, new Date().toISOString());
  const marked = await upload(s, null);
  db.prepare("UPDATE files SET detached_at = ?, template_id = NULL WHERE id = ?").run(new Date().toISOString(), marked.id); // control: page-less WITH the mark

  write(page, [old.file, inWorkspace, account, marked].map((f) => f.url).join(' ') + ` /uploads/${legacy}.txt`);
  await deleteForever(s, page);
  await assertKept(old.file, 'an orphan from an earlier deletion');
  await assertKept(inWorkspace, 'a workspace upload without a page');
  await assertKept(account, 'an account upload');
  assert.ok(db.prepare('SELECT 1 FROM files WHERE id = ?').get(legacy), 'a pre-042 file record stays');
  await assertGone(marked, 'the control with the mark');
});

// ── Order and failure ──

test('rooms are read before the database: a paste saved while the search runs is seen', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Saved in between');
  let ran = 0;
  // After the open pages were read and before the first table is: the paste is saved (no room holds it any more).
  purge.searchHooks.afterRooms = () => {
    ran++;
    write(b, `late paste ${a.file.url}`);
  };
  await deleteForever(s, a.page);
  assert.equal(ran, 1);
  await assertKept(a.file, 'the database is read after the rooms');
});

test('a paste in an open room that is saved while the search runs is seen', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Open then saved');
  const client = collabClient(app, b, s.u.token);
  try {
    await synced(client);
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`pasting ${a.file.url}`)]);
    client.doc.getXmlFragment('default').push([p]);
    await waitFor(() => collab.liveDocStates().some((st) => Buffer.from(st).includes(a.file.id)), 3000, 'the paste to reach the server');
    let ran = 0;
    purge.searchHooks.afterRooms = () => {
      ran++;
      collab.flushAll(); // the pending save commits now
    };
    await deleteForever(s, a.page);
    assert.equal(ran, 1);
    await assertKept(a.file);
  } finally {
    client.destroy();
  }
  // The room closes; the file is still named by the saved page.
  await waitFor(() => String((db.prepare('SELECT text FROM pages WHERE id = ?').get(b) as { text: string | null }).text ?? '').includes(a.file.id), 3000, 'the save');
  await assertKept(a.file);
});

test('a room whose save failed counts as open until the save has gone through', { skip: PG && 'the failing save is made with a SQLite trigger; the rule itself is in server/collab.ts, not in SQL' }, async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Cannot save');
  const client = collabClient(app, b, s.u.token);
  db.exec(`CREATE TEMP TRIGGER purge_test_no_save BEFORE UPDATE ON pages WHEN NEW.id = '${b}' BEGIN SELECT RAISE(ABORT, 'test: save refused'); END`);
  try {
    await synced(client);
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`pasting ${a.file.url}`)]);
    client.doc.getXmlFragment('default').push([p]);
    await waitFor(() => collab.liveDocStates().some((st) => Buffer.from(st).includes(a.file.id)), 3000, 'the paste to reach the server');
    // Everyone leaves: the room tries to save, fails, and must stay listed.
    const out = await logged(async () => {
      client.provider.disconnect();
      await waitFor(() => collab.collabStats().connections === 0 || true, 100).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 300));
    });
    assert.match(out, /page save failed/, 'the save did fail');
    assert.ok(!String((db.prepare('SELECT text FROM pages WHERE id = ?').get(b) as { text: string | null }).text ?? '').includes(a.file.id), 'nothing was saved');
    await deleteForever(s, a.page);
    await assertKept(a.file, 'the unsaved room still counts');
  } finally {
    db.exec('DROP TRIGGER purge_test_no_save');
    client.destroy();
  }
  collab.flushAll(); // the retry: saved now, the room goes
  assert.ok(String((db.prepare('SELECT text FROM pages WHERE id = ?').get(b) as { text: string | null }).text ?? '').includes(a.file.id), 'saved by the retry');
  await assertKept(a.file);
});

test('a place that cannot be read: the files are kept and the deletion still succeeds; they go with a later deletion', async () => {
  const s = await space();
  for (const mode of ['table error', 'room error', 'timeout'] as const) {
    const a = await pageWithFile(s);
    const b = await newPage(s, 'Copy');
    write(b, a.file.url);
    await deleteForever(s, b); // a.file is now only on its own page
    if (mode === 'table error')
      purge.searchHooks.beforeTable = (table) => {
        if (table === 'tasks') throw new Error('test: cannot read');
      };
    if (mode === 'room error')
      purge.searchHooks.afterRooms = () => {
        throw new Error('test: room failed');
      };
    if (mode === 'timeout') {
      process.env.PURGE_FILES_SEARCH_MS = '1';
      purge.searchHooks.afterRooms = () => {
        const until = Date.now() + 5;
        while (Date.now() < until);
      };
    }
    const out = await logged(() => deleteForever(s, a.page));
    purge.searchHooks.beforeTable = null;
    purge.searchHooks.afterRooms = null;
    delete process.env.PURGE_FILES_SEARCH_MS;
    assert.match(out, /file search failed, files kept/, mode);
    assert.match(out, mode === 'timeout' ? /"reason":"timeout"/ : /"reason":"error"/, mode);
    assert.ok(!out.includes(a.file.id) && !out.includes('test: '), 'the log has no ids and no error text');
    await assertKept(a.file, mode);
    assert.ok(row(a.file)!.detached_at, 'marked, so a later deletion can take it');
    const last = await newPage(s, 'Last');
    write(last, a.file.url);
    await deleteForever(s, last);
    await assertGone(a.file, `${mode}, later`);
  }
});

test('flow history that cannot be unpacked: the files are kept and the deletion still succeeds', { skip: PG && 'needs a flow_revisions row written by hand' }, async () => {
  const s = await space();
  const a = await pageWithFile(s);
  db.pragma('foreign_keys = OFF');
  const rid = db.prepare("INSERT INTO flow_revisions (graph_id, created_at, actor_kind, kind, summary, version, layout_version, bytes, snapshot) VALUES ('none', ?, 'user', 'edit', '', 1, 1, 3, ?)").run(new Date().toISOString(), Buffer.from('not gzip')).lastInsertRowid;
  db.pragma('foreign_keys = ON');
  try {
    const out = await logged(() => deleteForever(s, a.page));
    assert.match(out, /file search failed, files kept/);
    await assertKept(a.file);
  } finally {
    db.pragma('foreign_keys = OFF');
    db.prepare('DELETE FROM flow_revisions WHERE id = ?').run(rid);
    db.pragma('foreign_keys = ON');
  }
});

test('the object cannot be removed: the record of it stays and the next sweep removes it', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const real = storage.fileStorage();
  let failures = 0;
  const failing = new Proxy(real.store, {
    get(target, prop, receiver) {
      if (prop === 'delete')
        return async () => {
          failures++;
          throw new Error('test: store is down');
        };
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  storage.setFileStorage({ ...real, store: failing });
  try {
    await logged(async () => {
      await deleteForever(s, a.page);
      assert.equal(row(a.file), undefined, 'the file record is gone with the page');
      await settled();
    });
    assert.ok(failures >= 1, 'the delete was tried');
    assert.equal(fs.existsSync(a.file.path), true, 'the object is still there');
    assert.deepEqual(blobRow(a.file), { refs: 0 }, 'and still tracked, for the retry');
  } finally {
    storage.setFileStorage(null);
  }
  await settled();
  assert.equal(fs.existsSync(a.file.path), false, 'the retry removed it');
  assert.equal(blobRow(a.file), undefined);
});

test('a crash between the decision and the object delete, or right after it: nothing is lost track of', async () => {
  const s = await space();
  // Before the object delete.
  const a = await pageWithFile(s);
  storage.sweepHooks.beforeObjectDelete = () => {
    throw new Error('test: process died');
  };
  await logged(async () => {
    await deleteForever(s, a.page);
    await settled();
  });
  storage.sweepHooks.beforeObjectDelete = null;
  assert.equal(fs.existsSync(a.file.path), true);
  assert.deepEqual(blobRow(a.file), { refs: 0 }, 'still tracked');
  await settled();
  assert.equal(fs.existsSync(a.file.path), false);
  assert.equal(blobRow(a.file), undefined);

  // After the object delete, before its row went: the row is still there, and deleting again is harmless.
  const b = await pageWithFile(s);
  await deleteForever(s, b.page);
  fs.rmSync(b.file.path); // the object is gone, the row is not (as after a crash at that point)
  assert.deepEqual(blobRow(b.file), { refs: 0 });
  await settled();
  assert.equal(blobRow(b.file), undefined, 'the next sweep finishes the job');
});

test('the same content uploaded again while its object is being removed is not lost', async () => {
  const s = await space();
  const body = Buffer.from(`again ${crypto.randomUUID()}`);
  const p1 = await newPage(s);
  const f1 = await upload(s, p1, body);
  await deleteForever(s, p1);
  // The sweep has decided to delete; a new upload of the same bytes starts now and has to wait for the sweep.
  let second: Promise<Upload> | null = null;
  const p2 = await newPage(s);
  storage.sweepHooks.beforeObjectDelete = () => {
    second ??= upload(s, p2, body);
    // A template copy is refused at this point: nothing references the blob.
    assert.equal(db.prepare('UPDATE file_blobs SET pinned_until = pinned_until WHERE sha256 = ? AND refs > 0').run(f1.sha256).changes, 0);
  };
  await settled();
  storage.sweepHooks.beforeObjectDelete = null;
  assert.ok(second, 'the sweep ran');
  const f2 = await (second as Promise<Upload>);
  assert.equal(f2.sha256, f1.sha256);
  assert.equal(fs.existsSync(f2.path), true, 'the new upload has its object');
  const got = await app.fetchFile(f2.url, s.u);
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(body));
});

// A template copy is the one writer that takes no hash lock (server/storage/files.ts). It reads the source file's
// record first and copies later; if that record is deleted in between, the copy must be refused, or it leaves a
// record whose object the sweep is deleting at that moment.
test('a template copy of a file deleted after it was read is refused: no record is left without its object', async () => {
  const { copyFile } = await import('../server/data/templates/core.ts');
  const { runSync } = await import('../server/platform/db/dual.ts');
  type Src = Parameters<typeof copyFile>[0];
  const s = await space();
  const target = await newPage(s, 'Gets the copies');
  const read = (f: Upload) => db.prepare('SELECT * FROM files WHERE id = ?').get(f.id) as Src;
  const copyTo = (src: Src) => runSync(db, copyFile(src, { workspaceId: s.ws, pageId: target, templateId: null, userId: src.created_by }));
  const rowsOf = (sha256: string) => (db.prepare('SELECT COUNT(*) AS n FROM files WHERE sha256 = ?').get(sha256) as { n: number }).n;

  // Control: while the file is there, the copy shares its object, and the object outlives the original.
  const kept = await pageWithFile(s);
  const copy = copyTo(read(kept.file));
  assert.equal(blobRow(kept.file)?.refs, 2, 'the copy references the same object');
  await deleteForever(s, kept.page);
  assert.equal(row(kept.file), undefined, 'the original record went with its page');
  await settled();
  assert.equal(fs.existsSync(kept.file.path), true, 'the copy keeps the object');
  assert.ok(db.prepare('SELECT 1 FROM files WHERE id = ?').get(copy.id));

  // The race: the record is read, then its page is deleted for good, then the copy is made while the sweep is at
  // the object (after its own check, before the delete).
  const a = await pageWithFile(s);
  const stale = read(a.file);
  await deleteForever(s, a.page);
  assert.deepEqual(blobRow(a.file), { refs: 0 });
  let attempts = 0;
  let refused: unknown = null;
  let made: unknown = null;
  storage.sweepHooks.beforeObjectDelete = (sha256) => {
    if (sha256 !== stale.sha256) return;
    attempts++;
    try {
      made = copyTo(stale);
    } catch (e) {
      refused = e;
    }
  };
  await settled();
  storage.sweepHooks.beforeObjectDelete = null;
  assert.equal(attempts, 1, 'the sweep reached the object once');
  assert.equal(made, null, 'no copy was made');
  assert.equal((refused as { status?: number }).status, 409);
  assert.match(String((refused as Error).message), /just deleted/);
  assert.equal(rowsOf(stale.sha256!), 0, 'no record points at the removed object');
  assert.equal(fs.existsSync(a.file.path), false, 'the object is gone');
  assert.equal(blobRow(a.file), undefined);
});

// ── Triggers and settings ──

test('Empty Trash: files only the emptied pages used go, also when two of them share one; a file a live page uses stays', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Copy in the Trash');
  write(b, a.file.url);
  const c = await pageWithFile(s, 'Shared with a live page');
  const live = await newPage(s, 'Live');
  write(live, c.file.url);
  const task = (await app.call('POST', `/workspaces/${s.ws}/tasks`, s.u.token, { title: 'On its own' })).data.id as string;
  assert.equal((await app.call('DELETE', `/tasks/${task}`, s.u.token)).status, 200);
  for (const p of [a.page, b, c.page]) await toTrash(s, p);
  const out = await logged(async () => {
    const r = await app.call('DELETE', `/workspaces/${s.ws}/trash`, s.u.token);
    assert.equal(r.status, 200);
    assert.equal(r.data.removed, 4);
  });
  assert.match(out, /trash: files removed .*"trigger":"empty-trash".*"candidates":2,"removed":1,"kept":1/);
  await assertGone(a.file, 'shared by two emptied pages');
  await assertKept(c.file, 'used by a live page');
  await deleteForever(s, live);
  await assertGone(c.file, 'after the live page');
});

test('kill switch PURGE_DELETES_FILES=0: delete forever and Empty Trash keep every record and object, as before', async () => {
  const s = await space();
  process.env.PURGE_DELETES_FILES = '0';
  process.env.TRASH_EXPIRY_DELETES_FILES = '1'; // the kill switch wins
  const a = await pageWithFile(s);
  const b = await pageWithFile(s);
  const c = await pageWithFile(s);
  const out = await logged(async () => {
    await deleteForever(s, a.page);
    await toTrash(s, b.page);
    assert.equal((await app.call('DELETE', `/workspaces/${s.ws}/trash`, s.u.token)).status, 200);
    await toTrash(s, c.page);
    const { purgeExpired } = await import('../server/trash.ts');
    assert.ok(purgeExpired(new Date(Date.now() + 61 * DAY)) >= 1);
  });
  assert.ok(!out.includes('trash: files removed') && !out.includes('many files removed'));
  for (const f of [a.file, b.file, c.file]) {
    await assertKept(f, 'kill switch');
    assert.deepEqual({ ...row(f)! }, { id: f.id, workspace_id: null, page_id: null, detached_at: null }, 'exactly the old state: private to the uploader, no mark');
  }
  // Switched on again: those stay (new deletions only), also when a page with their link is deleted.
  delete process.env.PURGE_DELETES_FILES;
  delete process.env.TRASH_EXPIRY_DELETES_FILES;
  const d = await newPage(s, 'Links to the old ones');
  write(d, [a.file, b.file, c.file].map((f) => f.url).join(' '));
  await deleteForever(s, d);
  for (const f of [a.file, b.file, c.file]) await assertKept(f, 'orphaned before');
});

test('the daily Trash expiry keeps files unless TRASH_EXPIRY_DELETES_FILES=1', async () => {
  const s = await space();
  const { purgeExpired } = await import('../server/trash.ts');
  const a = await pageWithFile(s);
  await toTrash(s, a.page);
  assert.ok(purgeExpired(new Date(Date.now() + 61 * DAY)) >= 1);
  assert.equal(db.prepare('SELECT 1 FROM pages WHERE id = ?').get(a.page), undefined, 'the page expired');
  await assertKept(a.file, 'default: off');
  assert.deepEqual({ ...row(a.file)! }, { id: a.file.id, workspace_id: null, page_id: null, detached_at: null });

  process.env.TRASH_EXPIRY_DELETES_FILES = '1';
  const b = await pageWithFile(s);
  const used = await pageWithFile(s, 'Used by a live page');
  const live = await newPage(s, 'Live');
  write(live, used.file.url);
  await toTrash(s, b.page);
  await toTrash(s, used.page);
  const out = await logged(async () => {
    assert.ok(purgeExpired(new Date(Date.now() + 61 * DAY)) >= 2);
    await settled();
  });
  assert.match(out, /"trigger":"trash-expiry"/);
  await assertGone(b.file, 'setting on');
  await assertKept(used.file, 'setting on, still used');
  await assertKept(a.file, 'expired earlier with the setting off: stays');
});

// ── Files left stored remember the workspace they came from (files.from_workspace_id, migration 049) ──

const cameFrom = (f: Upload) => (db.prepare('SELECT from_workspace_id FROM files WHERE id = ?').get(f.id) as { from_workspace_id: string | null } | undefined)?.from_workspace_id;
const usage = (u: TestUser) => db.prepare('SELECT bytes, files FROM file_usage WHERE user_id = ?').get(u.user.id) as { bytes: number; files: number } | undefined;
const deleteWorkspace = async (s: Space) => {
  assert.equal((await app.call('DELETE', `/workspaces/${s.ws}`, s.u.token)).status, 200);
  assert.equal(db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(s.ws), undefined, 'the workspace is gone');
};
const freshRead = async () => (await import('../server/routes/files.ts')).clearFileReadCache();

test('files left stored by the daily expiry: they go when their workspace is deleted, also when the uploader was gone first; one a page elsewhere still shows stays', async () => {
  const { purgeExpired } = await import('../server/trash.ts');
  const { deleteAccount } = await import('../server/accounts.ts');
  const boss = await app.signUp('Leftover Boss');
  const early = await app.signUp('Leaves Early');
  const late = await app.signUp('Leaves Late');
  const s = await space(boss, 'Leftovers');
  const other = await space(boss, 'Another workspace');
  for (const u of [early, late]) assert.equal((await app.call('POST', `/workspaces/${s.ws}/members`, boss.token, { email: u.user.email, role: 'member' })).status, 200);
  const uploader = (f: Upload) => (db.prepare('SELECT created_by FROM files WHERE id = ?').get(f.id) as { created_by: string } | undefined)?.created_by;

  const pageLate = await newPage(s, 'File of a person who is still here');
  const fileLate = await upload({ ...s, u: late }, pageLate);
  write(pageLate, fileLate.url);
  const pageEarly = await newPage(s, 'File of a person who leaves first');
  const fileEarly = await upload({ ...s, u: early }, pageEarly);
  write(pageEarly, fileEarly.url);
  const pageUsed = await newPage(s, 'File that a page in another workspace shows too');
  const fileUsed = await upload({ ...s, u: late }, pageUsed);
  write(pageUsed, fileUsed.url);
  const copy = await newPage(other, 'Copy');
  write(copy, `copied ${fileUsed.url}`);

  // The uploader's account goes while the page is still there: the file is in a shared place and stays.
  assert.equal(await deleteAccount(early.user.id), true);
  await assertKept(fileEarly, 'in a shared place');
  assert.equal(uploader(fileEarly), 'deleted-user');

  const before = usage(late);
  for (const pg of [pageLate, pageEarly, pageUsed]) await toTrash(s, pg);
  assert.ok(purgeExpired(new Date(Date.now() + 61 * DAY)) >= 3);
  for (const f of [fileLate, fileEarly, fileUsed]) {
    await assertKept(f, 'expired, setting off');
    assert.equal(row(f)!.workspace_id, null, 'a leftover belongs to no workspace');
    assert.equal(row(f)!.detached_at, null, 'and is not marked');
    assert.equal(cameFrom(f), s.ws, 'it remembers the workspace it came from');
  }

  // Remembering the workspace gives nobody anything: as before, a leftover's details open for its uploader only, it is
  // in no workspace export, and it counts for its uploader exactly as it did.
  assert.deepEqual(usage(late), before, 'storage count unchanged');
  assert.equal((await app.call('GET', `/files/${fileLate.id}`, late.token)).status, 200, 'the uploader');
  assert.equal((await app.call('GET', `/files/${fileLate.id}`, boss.token)).status, 404, 'the owner of the workspace it came from: not found');
  assert.equal((await app.call('GET', `/files/${fileEarly.id}`, boss.token)).status, 404);
  await freshRead();
  assert.notEqual((await app.fetchFile(fileLate.url, boss)).status, 200, 'nor its content');
  const exp = await fetch(`${app.origin}/api/workspaces/${s.ws}/export`, { headers: { authorization: `Bearer ${boss.token}` } });
  assert.equal(exp.status, 200);
  const entries = await (await import('../server/zip.ts')).readZip(Buffer.from(await exp.arrayBuffer()));
  const manifest = entries.find((e) => e.name === 'workspace.json')!.data.toString();
  for (const f of [fileLate, fileEarly, fileUsed]) {
    assert.ok(!entries.some((e) => e.name.includes(f.id)), 'not in the export');
    assert.ok(!manifest.includes(f.id), 'nor listed in it');
  }
  assert.ok(!manifest.includes('from_workspace_id'), 'the export does not carry the column');

  // Deleting the workspace takes its leftovers, with the usual search.
  await deleteWorkspace(s);
  await assertGone(fileLate, 'workspace deleted');
  await assertGone(fileEarly, 'workspace deleted, uploader gone before the page');
  await assertKept(fileUsed, 'a page in another workspace still shows it');
  assert.ok(row(fileUsed)!.detached_at, 'marked: it goes with the last page that uses it');
  assert.equal(cameFrom(fileUsed), null, 'the deleted workspace is not remembered');
  await freshRead();
  assert.equal((await app.fetchFile(fileUsed.url, boss)).status, 200, 'and opens for the person who can open that page');
});

test('"Delete forever" that leaves the files (PURGE_DELETES_FILES=0, or a failed search): they remember the workspace and go with it', async () => {
  const s = await space(await app.signUp('Keeps Files'), 'Kept by setting');
  process.env.PURGE_DELETES_FILES = '0';
  const off = await pageWithFile(s);
  await deleteForever(s, off.page);
  delete process.env.PURGE_DELETES_FILES;
  await assertKept(off.file, 'setting off');
  assert.equal(cameFrom(off.file), s.ws);

  const failed = await pageWithFile(s);
  purge.searchHooks.afterRooms = () => {
    throw new Error('test: search failed');
  };
  await deleteForever(s, failed.page);
  purge.searchHooks.afterRooms = null;
  await assertKept(failed.file, 'search failed');
  assert.equal(cameFrom(failed.file), s.ws);

  await deleteWorkspace(s);
  await assertGone(off.file, 'workspace deleted');
  await assertGone(failed.file, 'workspace deleted');
});

test('a left-over file that has a page again is that page\'s file: deleting the workspace it came from leaves it', async () => {
  const { purgeExpired } = await import('../server/trash.ts');
  const u = await app.signUp('Page Again');
  const s = await space(u, 'Came from here');
  const other = await space(u, 'Lives here now');
  const a = await pageWithFile(s);
  await toTrash(s, a.page);
  assert.ok(purgeExpired(new Date(Date.now() + 61 * DAY)) >= 1);
  assert.equal(cameFrom(a.file), s.ws);
  // Nothing in the app gives a file a page again today; the rule must hold if something ever does.
  const home = await newPage(other, 'New home');
  db.prepare('UPDATE files SET page_id = ?, workspace_id = ? WHERE id = ?').run(home, other.ws, a.file.id);

  await deleteWorkspace(s);
  await assertKept(a.file, 'it has a page');
  assert.deepEqual({ ...row(a.file)!, from: cameFrom(a.file) }, { id: a.file.id, workspace_id: other.ws, page_id: home, detached_at: null, from: null });
});

test('a left-over file and its uploader\'s account: the account still takes an unused one; one still shown elsewhere stays, and goes with the workspace it came from once nothing shows it', async () => {
  const { purgeExpired } = await import('../server/trash.ts');
  const { deleteAccount } = await import('../server/accounts.ts');
  const boss = await app.signUp('Stays Boss');
  const leaver = await app.signUp('Leaver');
  const s = await space(boss, 'Came from');
  const other = await space(boss, 'Shows it');
  assert.equal((await app.call('POST', `/workspaces/${s.ws}/members`, boss.token, { email: leaver.user.email, role: 'member' })).status, 200);
  const pageA = await newPage(s, 'Unused later');
  const unused = await upload({ ...s, u: leaver }, pageA);
  write(pageA, unused.url);
  const pageB = await newPage(s, 'Shown elsewhere');
  const shown = await upload({ ...s, u: leaver }, pageB);
  write(pageB, shown.url);
  const copy = await newPage(other, 'Copy');
  write(copy, `copied ${shown.url}`);
  await toTrash(s, pageA);
  await toTrash(s, pageB);
  assert.ok(purgeExpired(new Date(Date.now() + 61 * DAY)) >= 2);

  assert.equal(await deleteAccount(leaver.user.id), true);
  await assertGone(unused, 'the uploader\'s account takes its unused leftover, as before');
  await assertKept(shown, 'a page that stays shows it');
  assert.equal(cameFrom(shown), s.ws, 'still remembered');
  await freshRead();
  assert.equal((await app.fetchFile(shown.url, boss)).status, 200);

  // The page stops showing it and the workspace the file came from is deleted. Before, nothing would ever have
  // removed this file: its uploader is gone.
  assert.equal((await app.call('DELETE', `/pages/${copy}`, boss.token)).status, 200);
  process.env.PURGE_DELETES_FILES = '0'; // so that it is the workspace's deletion that decides it
  assert.equal((await forever(other, 'page', copy)).status, 200);
  delete process.env.PURGE_DELETES_FILES;
  await assertKept(shown, 'left by that page\'s removal');
  await deleteWorkspace(s);
  await assertGone(shown, 'nothing shows it any more');
});

test('a task deleted forever on its own leaves files alone', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const task = (await app.call('POST', `/workspaces/${s.ws}/tasks`, s.u.token, { title: 'Task', description: `see ${a.file.url}` })).data.id as string;
  assert.equal((await app.call('DELETE', `/tasks/${task}`, s.u.token)).status, 200);
  assert.equal((await forever(s, 'task', task)).status, 200);
  await assertKept(a.file);
  assert.equal(row(a.file)!.page_id, a.page);
});

test('a task that names the file keeps it; when the task went to the Trash with the page, it does not', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const elsewhere = (await app.call('POST', `/workspaces/${s.ws}/tasks`, s.u.token, { title: 'Standalone', description: `the picture: ${a.file.url}` })).data.id as string;
  await deleteForever(s, a.page);
  await assertKept(a.file, 'a standalone task names it');
  assert.ok(db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(elsewhere));

  const b = await pageWithFile(s);
  await app.call('POST', `/workspaces/${s.ws}/tasks`, s.u.token, { title: 'On the page', description: `the picture: ${b.file.url}`, pageId: b.page });
  await deleteForever(s, b.page);
  await assertGone(b.file, 'its task was deleted with the page');
});

// A value nobody planned for must never switch deletion ON: only 1/true/on/yes do, the rest is off.
test('settings: unset or empty is the default, 1/true/on/yes is on, everything else is off (with a warning when unknown)', async () => {
  const set = (name: string, v: string | undefined) => (v === undefined ? delete process.env[name] : (process.env[name] = v));
  const ON = ['1', 'true', 'TRUE', 'on', 'On', 'yes', ' yes ', '"1"', "'true'", '" on "'];
  const OFF = ['0', 'false', 'off', 'no', 'NO', ' 0 ', '"0"', "'0'", '"false"', "'off'"];
  const UNKNOWN = ['disabled', 'never', 'none', 'n', 'y', 'enabled', '2', '-1', '"disabled"', '"0', '0"', '1 # on', 'null', 'undefined', 'nein'];
  try {
    // PURGE_DELETES_FILES: default on.
    for (const v of [undefined, '', '   ', '""', "''", '" "']) {
      set('PURGE_DELETES_FILES', v);
      assert.equal(purge.purgeDeletesFiles(), true, `PURGE_DELETES_FILES=${String(v)} is the default (on)`);
    }
    for (const v of ON) {
      set('PURGE_DELETES_FILES', v);
      assert.equal(purge.purgeDeletesFiles(), true, `PURGE_DELETES_FILES=${v} is on`);
    }
    for (const v of [...OFF, ...UNKNOWN]) {
      set('PURGE_DELETES_FILES', v);
      assert.equal(purge.purgeDeletesFiles(), false, `PURGE_DELETES_FILES=${v} keeps the files`);
    }
    // TRASH_EXPIRY_DELETES_FILES: default off (with the kill switch at its default).
    set('PURGE_DELETES_FILES', undefined);
    for (const v of [undefined, '', '   ', '""', "''", '" "']) {
      set('TRASH_EXPIRY_DELETES_FILES', v);
      assert.equal(purge.expiryDeletesFiles(), false, `TRASH_EXPIRY_DELETES_FILES=${String(v)} is the default (off)`);
    }
    for (const v of ON) {
      set('TRASH_EXPIRY_DELETES_FILES', v);
      assert.equal(purge.expiryDeletesFiles(), true, `TRASH_EXPIRY_DELETES_FILES=${v} is on`);
    }
    for (const v of [...OFF, ...UNKNOWN]) {
      set('TRASH_EXPIRY_DELETES_FILES', v);
      assert.equal(purge.expiryDeletesFiles(), false, `TRASH_EXPIRY_DELETES_FILES=${v} keeps the files`);
    }
    // The kill switch wins over the expiry setting, whatever spelling switched it off.
    set('TRASH_EXPIRY_DELETES_FILES', '1');
    for (const v of ['0', '"0"', 'disabled', 'none']) {
      set('PURGE_DELETES_FILES', v);
      assert.equal(purge.expiryDeletesFiles(), false, `PURGE_DELETES_FILES=${v} wins over TRASH_EXPIRY_DELETES_FILES=1`);
    }

    // Known values are silent; an unknown one warns once, however often it is read.
    set('PURGE_DELETES_FILES', undefined);
    set('TRASH_EXPIRY_DELETES_FILES', '"0"');
    const quiet = await logged(async () => void purge.expiryDeletesFiles());
    assert.ok(!quiet.includes('setting not understood'), 'a quoted 0 is understood');
    set('TRASH_EXPIRY_DELETES_FILES', 'Sometimes');
    const warn = await logged(async () => {
      purge.expiryDeletesFiles();
      purge.expiryDeletesFiles();
    });
    assert.equal(warn.split('trash: setting not understood, treated as off').length - 1, 1, 'one warning');
    assert.match(warn, /WARN trash: setting not understood, treated as off .*"setting":"TRASH_EXPIRY_DELETES_FILES","value":"sometimes"/);

    // The line written at server start names the values in force.
    set('TRASH_EXPIRY_DELETES_FILES', 'never');
    set('PURGE_FILES_WARN', '7');
    const start = await logged(async () => void purge.logFileDeletionSettings());
    assert.match(start, /trash: file deletion settings .*"deleteForeverRemovesFiles":true,"trashExpiryRemovesFiles":false,"warnAt":7,"searchMs":30000/);
  } finally {
    for (const k of SETTINGS) delete process.env[k];
  }
});

// What the values DO, not only how they are read: the spellings that used to count as "on".
test('settings in effect: a quoted "0" or `disabled` keeps the files, and TRASH_EXPIRY_DELETES_FILES=disabled/never/none/"0" does not purge them', async () => {
  const s = await space();
  const { purgeExpired } = await import('../server/trash.ts');
  try {
    for (const v of ['"0"', 'disabled', 'n', 'none']) {
      process.env.PURGE_DELETES_FILES = v;
      const a = await pageWithFile(s);
      await deleteForever(s, a.page);
      await assertKept(a.file, `PURGE_DELETES_FILES=${v}`);
      const b = await pageWithFile(s);
      await toTrash(s, b.page);
      assert.equal((await app.call('DELETE', `/workspaces/${s.ws}/trash`, s.u.token)).status, 200);
      await assertKept(b.file, `Empty Trash with PURGE_DELETES_FILES=${v}`);
    }
    delete process.env.PURGE_DELETES_FILES;
    for (const v of ['disabled', 'never', 'none', '"0"']) {
      process.env.TRASH_EXPIRY_DELETES_FILES = v;
      const c = await pageWithFile(s);
      await toTrash(s, c.page);
      assert.ok(purgeExpired(new Date(Date.now() + 61 * DAY)) >= 1);
      await assertKept(c.file, `TRASH_EXPIRY_DELETES_FILES=${v}`);
    }
  } finally {
    for (const k of SETTINGS) delete process.env[k];
  }
});

test('the log: counts only, a warning from PURGE_FILES_WARN files on (default 20)', async () => {
  const s = await space();
  assert.equal(purge.purgeFilesWarnAt(), 20);
  const small = await pageWithFile(s);
  const info = await logged(() => deleteForever(s, small.page));
  assert.match(info, /trash: files removed .*"trigger":"delete-forever".*"kind":"page".*"pages":1.*"candidates":1,"removed":1,"kept":0,"searchFailed":false,"warnAt":20/);
  assert.ok(!info.includes('many files removed'));
  const line = info.split('\n').find((l) => l.includes('trash: files removed'))!;
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{32}/.test(line), 'no ids in the log line');

  process.env.PURGE_FILES_WARN = '3';
  const page = await newPage(s, 'Many files');
  const files = [await upload(s, page), await upload(s, page), await upload(s, page)];
  const warn = await logged(() => deleteForever(s, page));
  assert.match(warn, /WARN trash: many files removed .*"candidates":3,"removed":3,"kept":0/);
  for (const f of files) await assertGone(f);
});

// ── Cost ──

test('timing: Empty Trash with 50 files to decide, among 1,000 pages and 1,000 saved versions of 20 KB each', async (t) => {
  const s = await space();
  const stranger = await app.signUp('Purge Bulk');
  const bulk = await space(stranger, 'Bulk');
  const first = await newPage(bulk, 'Bulk 0');
  const src = db.prepare('SELECT * FROM pages WHERE id = ?').get(first) as Record<string, unknown>;
  const cols = Object.keys(src);
  const insert = db.prepare(`INSERT INTO pages (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
  const version = db.prepare('INSERT INTO page_versions (id, page_id, ydoc, title, author_id, reason, page_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const at = new Date().toISOString();
  const N = 1000;
  for (let i = 0; i < N; i++) {
    const id = crypto.randomUUID();
    const doc = crypto.randomBytes(20_000); // random bytes: nothing matches, so the search reads everything
    insert.run(...cols.map((c) => (c === 'id' ? id : c === 'ydoc' ? doc : c === 'text' ? doc.toString('base64').slice(0, 8000) : c === 'title' ? `Bulk ${i}` : src[c])));
    version.run(crypto.randomUUID(), id, doc, `Bulk ${i}`, stranger.user.id, 'auto', at, at);
  }
  const files: Upload[] = [];
  for (let i = 0; i < 50; i++) {
    const p = await pageWithFile(s, `Timed ${i}`);
    files.push(p.file);
    await toTrash(s, p.page);
  }
  const started = Date.now();
  let searchStarted = 0;
  let searchMs = 0;
  purge.searchHooks.afterRooms = () => {
    searchStarted = Date.now();
  };
  const r = await app.call('DELETE', `/workspaces/${s.ws}/trash`, s.u.token);
  searchMs = Date.now() - searchStarted;
  const total = Date.now() - started;
  purge.searchHooks.afterRooms = null;
  assert.equal(r.status, 200);
  for (const f of files) assert.equal(row(f), undefined);
  await settled();
  for (const f of files) assert.equal(fs.existsSync(f.path), false);
  const line = `Empty Trash, 50 entries / 50 files, ${PG ? 'postgres' : 'sqlite'}: ${total} ms in all; the file search and row deletes (one pass, ${N} pages + ${N} versions, about ${Math.round((N * 2 * 20_000) / 1e6)} MB of documents) at most ${searchMs} ms`;
  t.diagnostic(line);
  console.log(`[timing] ${line}`);
  assert.ok(total < 60_000, 'well inside a request');
});
