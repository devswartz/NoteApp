// Independent review of #676 (search speed). Question: can a route of the new search (read, filter) miss a use of a
// file that the old search found? Made-up data only.
//   1. every column of every table the search reads, with rows enough to page, ids at the first, a middle and the
//      last row, composite keys with a shared first column;
//   2. odd forms in text and in binary documents (multi-byte characters around the id, URLs, escapes, zero bytes,
//      a value of the "wrong" storage class);
//   3. real documents written through the editor path, a page in the Trash, an open page;
//   4. a time limit that hits before statement 1, 2, 3, ... of the search and of the collection: never a partial
//      answer.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { runSync } from '../server/platform/db/dual.ts';

const PG = process.env.DB_DRIVER === 'postgres';
const SETTINGS = ['PURGE_DELETES_FILES', 'TRASH_EXPIRY_DELETES_FILES', 'PURGE_FILES_SEARCH_MS', 'PURGE_FILES_SEARCH'];

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let purge: typeof import('../server/data/files/purge.ts');
let scan: typeof import('../server/data/files/scan.ts');
let collab: typeof import('../server/collab.ts');
let tuning: typeof import('../server/data/files/scan.ts').searchTuning;
let defaults: typeof import('../server/data/files/scan.ts').searchTuning;

before(async () => {
  for (const k of SETTINGS) delete process.env[k];
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  purge = await import('../server/data/files/purge.ts');
  scan = await import('../server/data/files/scan.ts');
  collab = await import('../server/collab.ts');
  tuning = scan.searchTuning;
  defaults = { ...tuning };
});
after(() => app.close());
beforeEach(() => {
  for (const k of SETTINGS) delete process.env[k];
  Object.assign(tuning, defaults);
  Object.assign(scan.scanHooks, { where: null, before: null });
  purge.searchHooks.afterRooms = null;
  purge.searchHooks.beforeTable = null;
});

const newId = () => crypto.randomBytes(16).toString('hex');
const sorted = (v: Iterable<string>) => [...v].sort();
const TINY = { docBytes: 50, docRows: 2, filterDocRows: 2, keyRows: 3, textRows: 3 };
const SIZES: Partial<typeof tuning>[] = [{}, TINY, { ...TINY, keyRows: 1, textRows: 1, docRows: 1, filterDocRows: 1 }];
const ROUTES = ['old', 'read', 'filter'] as const;
/** Values the tables' own checks ask for. */
const FIXED: Record<string, Record<string, unknown>> = { flow_nodes: { type: 'service' }, flow_edges: { type: 'reads' }, webhook_deliveries: { status: 'pending' }, notebooks: { visibility: 'shared' } };

async function place(u: TestUser, name: string) {
  const ws = (await app.call('POST', '/workspaces', u.token, { name })).data.id as string;
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const section = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'Section' })).data.id as string;
  return { ws, section };
}
const pageIn = async (u: TestUser, section: string, title = 'Page') => (await app.call('POST', `/sections/${section}/pages`, u.token, { title })).data.id as string;

/** The answer of every route at every size; all must be `want`. */
function everyRoute(ids: string[], want: string[], what: string) {
  for (const size of SIZES)
    for (const route of ROUTES) {
      Object.assign(tuning, defaults, size, { route });
      assert.deepEqual(sorted(runSync(db, purge.filesStillUsed(ids, new Set()))), sorted(want), `${what}: route ${route}, sizes ${JSON.stringify(size)}`);
    }
  Object.assign(tuning, defaults);
}

test('every column of every table the search reads: old, read and filter find the same ids, at every paging size', { skip: PG && 'fills tables through SQLite introspection', timeout: 300_000 }, () => {
  const ROWS = 8;
  const all: string[] = [];
  const skipped: string[] = [];
  let covered = 0;
  db.pragma('foreign_keys = OFF');
  try {
    for (const [table, c] of Object.entries(purge.REFERENCE_COLUMNS)) {
      const key = purge.REFERENCE_KEYS[table] ?? ['id'];
      const info = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[];
      const cols = [...(c.text ?? []), ...(c.blob ?? []), ...(table === 'flow_revisions' ? ['snapshot'] : [])];
      const intKey = /INT/i.test(info.find((i) => i.name === key[0])?.type ?? '') && key.length === 1;
      const shared = newId();
      const tri = cols.map(() => newId());
      const one = cols.map(() => newId());
      const insert = db.transaction(() => {
        for (let r = 0; r < ROWS; r++) {
          const row: Record<string, unknown> = {};
          for (const i of info) {
            if (intKey && i.name === key[0]) continue; // the database numbers it
            if (key.includes(i.name)) row[i.name] = key.length === 2 && i.name === key[0] ? `k-${shared}-${r < 5 ? 'a' : 'b'}` : `k-${crypto.randomUUID()}`;
            else if (i.notnull && i.dflt_value === null) row[i.name] = /INT|REAL|NUM/i.test(i.type) ? r : /BLOB/i.test(i.type) ? Buffer.from(`x${r}`) : `v-${crypto.randomUUID()}`;
          }
          Object.assign(row, FIXED[table] ?? {});
          // Each column names an id of its own in three rows (first, a middle one, last) and another in a single row.
          for (const [n, col] of cols.entries()) {
            const text = r === 0 || r === 4 || r === ROWS - 1 ? `see /api/files/${tri[n]}` : r === 1 + (n % 3) ? `only here ${one[n]}` : `plain ${r}`;
            row[col] = col === 'snapshot' ? zlib.gzipSync(JSON.stringify({ nodes: [{ description: text }] })) : (c.blob ?? []).includes(col) ? Buffer.concat([Buffer.from([0, 255, 92]), Buffer.from(text), Buffer.from([0, 200])]) : text;
          }
          const names = Object.keys(row);
          db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((k) => row[k]));
        }
      });
      try {
        insert();
        covered++;
        all.push(...tri, ...one);
      } catch (e) {
        skipped.push(`${table} (${String((e as Error).message).slice(0, 60)})`);
      }
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
  console.log(`REVIEW tables filled: ${covered} of ${Object.keys(purge.REFERENCE_COLUMNS).length}; ids placed: ${all.length}; not filled: ${skipped.join('; ') || 'none'}`);
  assert.equal(skipped.length, 0, `every table could be filled: ${skipped.join('; ')}`);

  const unused = [newId(), newId()];
  // Every id that was placed is found by every route: nothing "the same nothing".
  everyRoute([...all, ...unused], all, 'all ids at once');
  // Few ids at a time (what the filter is for): each single id, on the filter route and the old one.
  for (const id of all) {
    for (const route of ['old', 'filter'] as const) {
      Object.assign(tuning, defaults, TINY, { route });
      assert.deepEqual(sorted(runSync(db, purge.filesStillUsed([id, unused[0]], new Set()))), [id], `single id, route ${route}`);
    }
  }
});

test('odd forms of an id in text and in a binary document: every route answers as the old search', async () => {
  const u = await app.signUp('Odd');
  const w = await place(u, 'Odd forms');
  const forms: { name: string; text?: (id: string) => string | Buffer; blob?: (id: string) => Buffer | string; found: boolean }[] = [
    { name: 'after multi-byte characters', text: (id) => `é漢字🙂\u{1F9D1}\u200D\u{1F4BB}${id}`, found: true },
    { name: 'before a combining mark', text: (id) => `${id}\u0301 x`, found: true },
    { name: 'percent-encoded URL', text: (id) => `https%3A%2F%2Fexample.test%2Fapi%2Ffiles%2F${id}%3Fdownload`, found: true },
    { name: 'JSON with escaped slashes', text: (id) => JSON.stringify({ src: `/api/files/${id}` }).replace(/\//g, '\\/'), found: true },
    { name: 'quotes and SQL wildcards around', text: (id) => `'%_"${id}"_%'`, found: true },
    { name: 'between line breaks', text: (id) => `a\r\n${id}\r\nb`, found: true },
    { name: 'split by a line break', text: (id) => `${id.slice(0, 16)}\n${id.slice(16)}`, found: false },
    { name: 'split by a soft hyphen', text: (id) => `${id.slice(0, 10)}\u00AD${id.slice(10)}`, found: false },
    { name: 'upper case', text: (id) => id.toUpperCase(), found: false },
    { name: 'one upper-case letter', text: (id) => id.replace(/[a-f]/, (ch) => ch.toUpperCase()), found: false },
    { name: 'only 31 characters', text: (id) => `x${id.slice(0, 31)}x`, found: false },
    { name: 'inside a 64-character hash', text: (id) => `${newId().slice(0, 13)}${id}${newId().slice(0, 19)}`, found: true },
    { name: 'text column holding bytes', text: (id) => Buffer.concat([Buffer.from([0, 255]), Buffer.from(id), Buffer.from([0])]), found: true },
    { name: 'document after high bytes', blob: (id) => Buffer.concat([Buffer.from([0xc3, 0xff, 0xfe, 0x80]), Buffer.from(id)]), found: true },
    { name: 'document, id then a zero byte, twice', blob: (id) => Buffer.concat([Buffer.from(id), Buffer.from([0]), Buffer.from(id), Buffer.from([0])]), found: true },
    { name: 'document, backslash-escaped look-alike before', blob: (id) => Buffer.concat([Buffer.from('\\141\\\\x61\\000'), Buffer.from(id)]), found: true },
    { name: 'document in UTF-16', blob: (id) => Buffer.from(id, 'utf16le'), found: false },
    { name: 'document split by a zero byte', blob: (id) => Buffer.concat([Buffer.from(id.slice(0, 20)), Buffer.from([0]), Buffer.from(id.slice(20))]), found: false },
    { name: 'document column holding text', blob: (id) => `text ${id}`, found: true },
  ];
  const placed: { id: string; name: string; found: boolean }[] = [];
  for (const f of forms) {
    if (PG && typeof (f.text?.('0'.repeat(32)) ?? '') !== 'string') continue; // SQLite storage classes only
    if (PG && typeof (f.blob?.('0'.repeat(32)) ?? Buffer.alloc(0)) === 'string') continue;
    const id = newId();
    const page = await pageIn(u, w.section, f.name);
    if (f.text) db.prepare('UPDATE pages SET text = ? WHERE id = ?').run(f.text(id), page);
    if (f.blob) db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?').run(f.blob(id), page);
    placed.push({ id, name: f.name, found: f.found });
  }
  const ids = placed.map((p) => p.id);
  Object.assign(tuning, defaults, { route: 'old' });
  const old = sorted(runSync(db, purge.filesStillUsed(ids, new Set())));
  const name = (list: string[]) => list.map((id) => placed.find((p) => p.id === id)?.name).sort();
  assert.deepEqual(name(old), name(placed.filter((p) => p.found).map((p) => p.id)), 'what the old search finds');
  everyRoute(ids, old, 'odd forms');
  for (const p of placed)
    for (const route of ROUTES) {
      Object.assign(tuning, defaults, { route });
      assert.deepEqual(sorted(runSync(db, purge.filesStillUsed([p.id], new Set()))), p.found ? [p.id] : [], `${p.name}, alone, route ${route}`);
    }
});

test('documents written through the editor, a page in the Trash and a page that is open: every route answers the same', async () => {
  const u = await app.signUp('Real');
  const w = await place(u, 'Real documents');
  const ids = { link: newId(), typed: newId(), attr: newId(), trash: newId(), version: newId(), open: newId(), nowhere: newId() };

  // A link mark and an image node, as the editor stores them.
  const a = await pageIn(u, w.section, 'Link');
  collab.editPageDoc(a, (doc) => {
    const p = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    t.insert(0, 'a file', { link: { href: `https://app.example.test/api/files/${ids.link}?download=1` } });
    p.insert(0, [t]);
    const img = new Y.XmlElement('image');
    img.setAttribute('src', `/api/files/${ids.attr}`);
    doc.getXmlFragment('default').push([p, img]);
  });
  // Typed one character at a time, each in its own update (the id is spread over 32 updates before they are merged).
  const b = await pageIn(u, w.section, 'Typed');
  collab.editPageDoc(b, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('')]);
    doc.getXmlFragment('default').push([p]);
  });
  for (const [n, ch] of [...ids.typed].entries())
    collab.editPageDoc(b, (doc) => {
      ((doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(n, ch);
    });
  // In the Trash: the page still names its file. And a page whose only mention is in an older version.
  const c = await pageIn(u, w.section, 'Trashed');
  collab.editPageDoc(c, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`/api/files/${ids.trash}`)]);
    doc.getXmlFragment('default').push([p]);
  });
  const now = new Date().toISOString();
  const stored = db.prepare('SELECT ydoc FROM pages WHERE id = ?').get(c) as { ydoc: Uint8Array | null };
  const d = await pageIn(u, w.section, 'Version');
  const vdoc = new Y.Doc();
  vdoc.getXmlFragment('default').push([new Y.XmlText(`was /api/files/${ids.version}`)]);
  db.prepare("INSERT INTO page_versions (id, page_id, ydoc, title, author_id, reason, page_updated_at, created_at) VALUES (?, ?, ?, 'v', ?, 'auto', ?, ?)").run(crypto.randomUUID(), d, Buffer.from(Y.encodeStateAsUpdate(vdoc)), u.user.id, now, now);
  assert.equal((await app.call('DELETE', `/pages/${c}`, u.token)).status, 200);
  assert.equal((await app.call('DELETE', `/pages/${d}`, u.token)).status, 200);

  const all = Object.values(ids);
  const want = all.filter((id) => id !== ids.nowhere && id !== ids.open);
  Object.assign(tuning, defaults, { route: 'old' });
  const old = sorted(runSync(db, purge.filesStillUsed(all, new Set())));
  console.log(`REVIEW stored document of the trashed page: ${stored.ydoc ? 'in the row' : 'not in the row (open room)'}; typed id found by the old search: ${old.includes(ids.typed)}`);
  for (const [k, id] of Object.entries(ids)) if (k !== 'typed' && want.includes(id)) assert.ok(old.includes(id), `the old search finds: ${k}`);
  everyRoute(all, old, 'real documents');

  // A page that is open, with an edit that only its room has: found by every route, though no row names it; and
  // not a use when the page is one of those being deleted.
  const e = await pageIn(u, w.section, 'Open');
  collab.editPageDoc(e, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`/api/files/${ids.open}`)]);
    doc.getXmlFragment('default').push([p]);
  });
  for (const route of ROUTES) {
    Object.assign(tuning, defaults, TINY, { route });
    const got = runSync(db, purge.filesStillUsed([ids.open, ids.nowhere], new Set()));
    assert.deepEqual(sorted(got), [ids.open], `named by page e, route ${route}`);
  }
});

test('a time limit or an error before any statement of the search: never a partial answer; of the collection: what follows keeps the files', async () => {
  const u = await app.signUp('Time');
  const w = await place(u, 'Time');
  const pages: string[] = [];
  for (let i = 0; i < 9; i++) pages.push(await pageIn(u, w.section, `P ${i}`));
  const ids = [newId(), newId(), newId()];
  db.prepare('UPDATE pages SET text = ? WHERE id = ?').run(`x ${ids[0]}`, pages[1]);
  db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?').run(Buffer.from(`doc ${ids[1]}`), pages[7]);
  // The third is named only by a row read late: a tag's name (one of the last tables), or a notebook's.
  const tag = (await app.call('POST', `/workspaces/${w.ws}/tags`, u.token, { name: `t ${ids[2]}` })).status;
  const lateNamed = tag === 200 || tag === 201;
  if (!lateNamed) db.prepare('UPDATE notebooks SET name = ? WHERE workspace_id = ?').run(`n ${ids[2]}`, w.ws);

  for (const route of ['read', 'filter'] as const) {
    Object.assign(tuning, defaults, TINY, { route });
    Object.assign(scan.scanHooks, { statements: 0 });
    assert.deepEqual(sorted(runSync(db, purge.filesStillUsed(ids, new Set()))), sorted(ids), `${route}: the full answer`);
    const total = scan.scanHooks.statements;
    assert.ok(total >= 5, `${route}: several statements (${total})`);
    for (const how of ['time', 'error'] as const)
      for (let stop = 1; stop <= total; stop++) {
        let n = 0;
        const budget = scan.newBudget(60_000);
        scan.scanHooks.before = () => {
          if (++n !== stop) return;
          if (how === 'time') budget.deadline = Date.now() - 1;
          else throw new Error('test: the place could not be read');
        };
        let got: Set<string> | null = null;
        let err: unknown = null;
        try {
          got = runSync(db, purge.filesStillUsed(ids, new Set(), budget));
        } catch (e) {
          err = e;
        }
        scan.scanHooks.before = null;
        assert.ok(err, `${route}, ${how} before statement ${stop} of ${total}: the search must not answer (it answered ${JSON.stringify(got && [...got])})`);
        assert.equal(scan.isTimeout(err), how === 'time', `${route}, ${how}: told apart`);
      }
  }

  // The collection: kept files named by the pages. Stopped before statement k, it returns what it had, and the
  // budget is used up, so a search with that budget does not answer.
  const kept: string[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${app.origin}/api/uploads`, { method: 'POST', headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'n.txt' }, body: new Uint8Array(Buffer.from(`f ${crypto.randomUUID()}`)) });
    assert.equal(r.status, 200);
    const { id } = (await r.json()) as { id: string };
    db.prepare('UPDATE files SET detached_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    kept.push(id);
  }
  db.prepare('UPDATE pages SET title = ? WHERE id = ?').run(`t ${kept[0]}`, pages[0]);
  db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?').run(Buffer.from(`doc ${kept[1]}`), pages[4]);
  db.prepare('UPDATE pages SET text = ? WHERE id = ?').run(`x ${kept[2]}`, pages[8]);
  for (const route of ['read', 'filter'] as const) {
    Object.assign(tuning, defaults, TINY, { route });
    Object.assign(scan.scanHooks, { statements: 0 });
    assert.deepEqual(sorted(runSync(db, purge.purgeCandidates(pages, ''))), sorted(kept), `${route}: the full collection`);
    const total = scan.scanHooks.statements;
    for (let stop = 1; stop <= total; stop++) {
      let n = 0;
      const budget = scan.newBudget(60_000);
      scan.scanHooks.before = () => {
        if (++n === stop) budget.deadline = Date.now() - 1;
      };
      const part = runSync(db, purge.purgeCandidates(pages, '', budget));
      scan.scanHooks.before = null;
      assert.ok(part.every((id) => kept.includes(id)), `${route}: only kept files`);
      assert.throws(() => runSync(db, purge.filesStillUsed(kept, new Set(), budget)), (e) => scan.isTimeout(e), `${route}, collection stopped before statement ${stop}: the search that shares the budget does not answer`);
    }
    // An error that is not a time limit is not swallowed by the collection.
    scan.scanHooks.before = () => {
      throw new Error('test: the place could not be read');
    };
    assert.throws(() => runSync(db, purge.purgeCandidates(pages, '', scan.newBudget(60_000))), /could not be read/, `${route}: an error in the collection is thrown`);
    scan.scanHooks.before = null;
  }
});
