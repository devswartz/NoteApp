// What the search for uses of a file, and the collection of kept files, cost on a database of a given shape, by
// route (server/data/files/scan.ts: old, read, filter) and for the real operations: Delete forever of one page, a
// workspace deletion with kept files, one run of the "decide again" job. Each of these runs in one transaction on the
// server's one database connection, so its time is the time every other request waits.
//
// Made-up data only. Documents are Yjs documents of pseudo-random words (they compress about as real text does) in
// sizes spread from a tenth to more than three times the mean, plus, if the shape asks, single large ones.
// The numbers are printed as "COST <shape> <what> {json}" lines. Nothing is checked against the clock: only the
// results (every route must answer the same, and the deletions must do the right thing).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './app.ts';
import { runSync } from '../../server/platform/db/dual.ts';

export interface Fill {
  pages: number;
  /** Of these, pages without a document. */
  emptyPages: number;
  versions: number;
  tasks: number;
  /** Mean bytes of a page document / a version document. */
  pageMean: number;
  versionMean: number;
}
export interface Shape {
  name: string;
  /** The workspace that stays: what a search has to pass. */
  rest: Fill & { revisions: number; largePage: number; largeVersion: number };
  /** The workspaces that are deleted (one per measured deletion). */
  victim: Fill;
}

const PG = process.env.DB_DRIVER === 'postgres';
const WORDS = 'the of and to in is that for it as was with be by on not he this are or his from at which but have an had they you were their one all we can her has there been if more when will would who so no out up into than them only its time some could these two may then do first any my now such like our over man me even most made after also did many before must through back years where much your way well down should because each just those people how too little state good very make world still own see men work long get here between both life being under never day same another know while last might us great old year off come since against go came right used take three'.split(
  ' ',
);
/** `bytes` of words, the same for the same seed. */
function words(bytes: number, seed: number): string {
  let x = (seed * 2654435761 + 12345) >>> 0;
  const out: string[] = [];
  let n = 0;
  while (n < bytes) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    const w = WORDS[(x >>> 8) % WORDS.length];
    out.push(w);
    n += w.length + 1;
  }
  return out.join(' ');
}
/** A page document of about `bytes`, as stored; `link` goes into its last paragraph. */
export function docOf(bytes: number, seed: number, link = ''): Buffer {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment('default');
  const per = 400;
  const paragraphs = Math.max(1, Math.round((bytes * 0.92) / (per + 12)));
  const items: Y.XmlElement[] = [];
  for (let i = 0; i < paragraphs; i++) {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(words(Math.min(per, Math.max(20, bytes - 40)), seed * 7919 + i) + (i === paragraphs - 1 ? ` ${link}` : ''))]);
    items.push(p);
  }
  frag.push(items);
  const out = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return out;
}
// Sizes: twenty steps from 0.1 to 3.5 times the mean (mean of the steps: 1.055).
const STEPS = [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1, 1.2, 1.5, 2, 2.5, 3, 3.5];
const cache = new Map<string, Buffer>();
function sized(mean: number, i: number): Buffer {
  const step = (i * 7) % STEPS.length;
  const key = `${mean}:${step}`;
  let d = cache.get(key);
  if (!d) cache.set(key, (d = docOf(Math.round((mean * STEPS[step]) / 1.055), step + mean)));
  return d;
}

export function costTest(shape: Shape, opts: { timeoutMs?: number } = {}) {
  let app: TestApp;
  let db: typeof import('../../server/db.ts').db;
  let purge: typeof import('../../server/data/files/purge.ts');
  let scan: typeof import('../../server/data/files/scan.ts');
  let decide: typeof import('../../server/data/files/decide.ts');
  let collab: typeof import('../../server/collab.ts');
  const SETTINGS = ['PURGE_DELETES_FILES', 'TRASH_EXPIRY_DELETES_FILES', 'PURGE_FILES_SEARCH_MS', 'PURGE_FILES_SEARCH'];

  before(async () => {
    for (const k of SETTINGS) delete process.env[k];
    app = await startTestApp();
    ({ db } = await import('../../server/db.ts'));
    purge = await import('../../server/data/files/purge.ts');
    scan = await import('../../server/data/files/scan.ts');
    decide = await import('../../server/data/files/decide.ts');
    collab = await import('../../server/collab.ts');
  });
  after(() => app.close());

  const count = (sql: string, ...params: unknown[]) => Number((db.prepare(sql).get(...params) as { n: number }).n);
  const ms = (from: number) => Math.round(performance.now() - from);
  const mb = (n: number) => +(n / 1e6).toFixed(2);
  const say = (what: string, fields: Record<string, unknown>) => console.log(`COST ${shape.name} ${what} ${JSON.stringify({ driver: process.env.DB_DRIVER || 'sqlite', ...fields })}`);

  test(`cost (${shape.name}): search and collection by route, Delete forever, workspace deletion and the job, old against new`, { timeout: opts.timeoutMs ?? 900_000 }, async () => {
    const alice: TestUser = await app.signUp('Alice');
    const now = new Date().toISOString();
    const defaults = { ...scan.searchTuning };
    // Measured, not limited: the time limit is far away, so that a slow route shows its time instead of "files kept".
    // (On Postgres a single statement still ends at the connection's own statement timeout.)
    process.env.PURGE_FILES_SEARCH_MS = '600000';

    const mk = async (name: string) => {
      const ws = (await app.call('POST', '/workspaces', alice.token, { name })).data.id as string;
      const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, alice.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
      const section = (await app.call('POST', `/notebooks/${nb}/sections`, alice.token, { name: 'Section' })).data.id as string;
      return { ws, section };
    };
    const page = db.prepare("INSERT INTO pages (id, section_id, title, kind, ydoc, text, position, created_by, created_at, updated_at, updated_by) VALUES (?, ?, ?, 'canvas', ?, ?, ?, ?, ?, ?, ?)");
    const version = db.prepare("INSERT INTO page_versions (id, page_id, ydoc, title, author_id, reason, page_updated_at, created_at) VALUES (?, ?, ?, ?, ?, 'auto', ?, ?)");
    const task = db.prepare('INSERT INTO tasks (id, workspace_id, title, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const total = { pages: 0, versions: 0, tasks: 0, pageBytes: 0, versionBytes: 0, textBytes: 0, largestPage: 0, largestVersion: 0 };
    const addPage = (section: string, i: number, body: Buffer | null) => {
      const id = crypto.randomUUID();
      const text = body ? words(Math.round(body.length * 0.8), i) : '';
      page.run(id, section, `Page ${i}`, body, text, i + 10, alice.user.id, now, now, alice.user.id);
      total.pages++;
      total.pageBytes += body?.length ?? 0;
      total.textBytes += text.length;
      total.largestPage = Math.max(total.largestPage, body?.length ?? 0);
      return id;
    };
    const addVersion = (pageId: string, body: Buffer) => {
      version.run(crypto.randomUUID(), pageId, body, 'Version', alice.user.id, now, now);
      total.versions++;
      total.versionBytes += body.length;
      total.largestVersion = Math.max(total.largestVersion, body.length);
    };
    const fill = (where: { ws: string; section: string }, f: Fill): string[] => {
      const ids: string[] = [];
      for (let i = 0; i < f.pages; i++) ids.push(addPage(where.section, i, i < f.emptyPages ? null : sized(f.pageMean, i)));
      for (let v = 0; v < f.versions; v++) addVersion(ids[v % ids.length], sized(f.versionMean, v));
      for (let i = 0; i < f.tasks; i++) {
        task.run(crypto.randomUUID(), where.ws, `Task ${i}`, words(60 + (i % 9) * 40, i), alice.user.id, now, now);
        total.tasks++;
      }
      return ids;
    };
    const keptFile = async (): Promise<string> => {
      const r = await fetch(`${app.origin}/api/uploads`, {
        method: 'POST',
        headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
        body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
      });
      assert.equal(r.status, 200, 'upload');
      const { id } = (await r.json()) as { id: string };
      db.prepare('UPDATE files SET detached_at = ? WHERE id = ? AND workspace_id IS NULL AND page_id IS NULL').run(now, id);
      return id;
    };
    const upload = async (ws: string, pageId: string): Promise<{ id: string; url: string }> => {
      const r = await fetch(`${app.origin}/api/workspaces/${ws}/files?pageId=${pageId}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
        body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
      });
      assert.equal(r.status, 200, 'upload');
      return (await r.json()) as { id: string; url: string };
    };
    const write = (pageId: string, text: string) =>
      collab.editPageDoc(pageId, (doc) => {
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [new Y.XmlText(text)]);
        doc.getXmlFragment('default').push([p]);
      });

    // ── The data ──
    let t = performance.now();
    const rest = await mk('Rest');
    const restPages = fill(rest, shape.rest);
    let large: string | null = null;
    if (shape.rest.largePage) {
      large = addPage(rest.section, 999_999, docOf(shape.rest.largePage, 1));
      if (shape.rest.largeVersion) addVersion(large, docOf(shape.rest.largeVersion, 2));
    }
    if (shape.rest.revisions) {
      const graph = await app.call('POST', `/workspaces/${rest.ws}/flow/graphs`, alice.token, { name: 'Graph', description: '' });
      assert.equal(graph.status, 200, JSON.stringify(graph.data));
      for (let i = 0; i < shape.rest.revisions; i++) {
        const b = await app.call('POST', `/flow/graphs/${graph.data.id}/batch`, alice.token, { ops: [{ op: 'create_node', ref: '$n', node: { name: `Service ${i}`, type: 'service', description: words(120, i) } }] });
        assert.equal(b.status, 200, JSON.stringify(b.data));
      }
    }
    const plain = await mk('Plain');
    fill(plain, shape.victim);
    const victim = async (name: string) => {
      const w = await mk(name);
      const pages = fill(w, shape.victim);
      return { ...w, pages };
    };
    const first = await victim('Deleted by the old code');
    const revisions = count('SELECT COUNT(*) AS n FROM flow_revisions');
    say('data', {
      pages: total.pages,
      versions: total.versions,
      tasks: total.tasks,
      flowRevisions: revisions,
      pageDocumentMB: mb(total.pageBytes),
      versionDocumentMB: mb(total.versionBytes),
      pageTextMB: mb(total.textBytes),
      largestPageKB: Math.round(total.largestPage / 1000),
      largestVersionKB: Math.round(total.largestVersion / 1000),
      meanPageKB: +(shape.rest.pageMean / 1000).toFixed(1),
      meanVersionKB: +(shape.rest.versionMean / 1000).toFixed(1),
      inWorkspaces: { stays: shape.rest.pages, deleted: shape.victim.pages },
      insertMs: ms(t),
    });

    // ── Routes ──
    interface Variant {
      name: string;
      route: 'old' | 'read' | 'filter' | null;
      blobFilter?: 'escape' | 'position' | 'copy';
    }
    // The filter routes get ten seconds per question here: where they are far slower than reading (many ids, a large
    // database) the answer is "timed out", which is all the measurement needs. SQLite never filters by itself and
    // cannot end a statement early, so on a large database its filter is left out.
    const FILTER_MS = 10_000;
    const variants: Variant[] = [
      { name: 'old', route: 'old' },
      { name: 'read', route: 'read' },
      ...(PG ? (['escape', 'position', 'copy'] as const).map((b): Variant => ({ name: `filter-${b}`, route: 'filter', blobFilter: b })) : shape.rest.pages > 1000 ? [] : [{ name: 'filter', route: 'filter' } as Variant]),
    ];
    const budget = (v: Variant) => scan.newBudget(v.route === 'filter' ? FILTER_MS : 600_000);
    const use = (v: Variant) => Object.assign(scan.searchTuning, defaults, { route: v.route }, v.blobFilter ? { blobFilter: v.blobFilter } : {});
    const AUTO: Variant = { name: 'new', route: null };
    const OLD: Variant = variants[0];
    type Budget = ReturnType<typeof scan.newBudget>;
    /** Runs `fn` and says what it cost; a timeout is a result, not a failure. */
    const probe = <T>(fn: (b: Budget) => T, b: Budget = scan.newBudget(600_000)): { cost: Record<string, unknown>; result: T | undefined } => {
      Object.assign(scan.scanHooks, { statements: 0, rows: 0, bytes: 0, largestRead: 0, longestMs: 0 });
      const t0 = performance.now();
      let result: T | undefined;
      let timedOut = false;
      try {
        result = fn(b);
      } catch (e) {
        if (!scan.isTimeout(e)) throw e;
        timedOut = true;
      }
      if (b.deadline === 0) timedOut = true; // a collection out of time answers with what it has and uses the time up
      const h = scan.scanHooks;
      return {
        result,
        cost: { ms: ms(t0), ...(timedOut ? { timedOut } : {}), ...(h.statements ? { statements: h.statements, rows: h.rows, documentMBToServer: mb(h.bytes), largestReadMB: mb(h.largestRead), longestStatementMs: Math.round(h.longestMs) } : {}) },
      };
    };
    const probeAsync = async <T>(fn: () => Promise<T>): Promise<{ cost: Record<string, unknown>; result: T }> => {
      Object.assign(scan.scanHooks, { statements: 0, rows: 0, bytes: 0, largestRead: 0, longestMs: 0 });
      const t0 = performance.now();
      const result = await fn();
      const h = scan.scanHooks;
      return { result, cost: { holdMs: ms(t0), ...(h.statements ? { statements: h.statements, rows: h.rows, documentMBToServer: mb(h.bytes), largestReadMB: mb(h.largestRead), longestStatementMs: Math.round(h.longestMs) } : {}) } };
    };

    // 0. For comparison: a workspace deletion with nothing to collect and nothing to search (no kept file exists).
    use(AUTO);
    t = performance.now();
    assert.equal((await app.call('DELETE', `/workspaces/${plain.ws}`, alice.token)).status, 200);
    const plainMs = ms(t);
    say('workspace-deletion-without-files', { pages: shape.victim.pages, holdMs: plainMs });

    // 1. Search and collection by route, with 1, 20 and 200 kept files that nothing names: the worst case, every
    //    place is read to its end. One more kept file is named by a page that stays, to see that each route finds it.
    const named = await keptFile();
    db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?').run(docOf(3000, 5, `/api/files/${named}`), restPages[restPages.length - 1]);
    const unnamed: string[] = [];
    for (const n of [1, 20, 200]) {
      while (unnamed.length < n) unnamed.push(await keptFile());
      for (const v of variants) {
        use(v);
        const search = probe((b) => runSync(db, purge.filesStillUsed([...unnamed], new Set(), b)), budget(v));
        if (search.result) assert.equal(search.result.size, 0, `${v.name}: nothing names these files`);
        say('search-whole-database', { route: v.name, ids: n, ...search.cost });
        if (n === 1) {
          const found = probe((b) => runSync(db, purge.filesStillUsed([named], new Set(), b)), budget(v));
          if (found.result) assert.deepEqual([...found.result], [named], `${v.name}: the named file is found`);
          say('search-one-named-file', { route: v.name, ...found.cost });
        }
        const fromPages = probe((b) => runSync(db, purge.purgeCandidates(first.pages, '', b)), budget(v));
        if (fromPages.result) assert.deepEqual(fromPages.result, [], `${v.name}: the workspace names no kept file`);
        say('collection-pages-of-workspace', { route: v.name, keptFilesInDatabase: n + 1, pages: first.pages.length, ...fromPages.cost });
        const fromRest = probe((b) => runSync(db, purge.namedByWorkspaces([rest.ws], b)), budget(v));
        if (fromRest.result) assert.deepEqual(fromRest.result, [], `${v.name}: tasks and flow graphs name no kept file`);
        say('collection-tasks-and-flow-of-workspace', { route: v.name, keptFilesInDatabase: n + 1, ...fromRest.cost });
        if (large) {
          // The single large documents alone: one page and its versions.
          const one = probe((b) => runSync(db, purge.purgeCandidates([large!], '', b)), budget(v));
          if (one.result) assert.deepEqual(one.result, [], v.name);
          say('collection-large-documents', { route: v.name, keptFilesInDatabase: n + 1, ...one.cost });
        }
      }
    }
    // Back to a database with few kept files, as a real one has.
    db.prepare(`DELETE FROM files WHERE id IN (${unnamed.map(() => '?').join(',')})`).run(...unnamed);

    // 2. The real operations, with the old code and with the new.
    const hubOf = async (w: { section: string }) => {
      const kept: string[] = [];
      for (let i = 0; i < 20; i++) kept.push(await keptFile());
      addPage(w.section, 888_888, docOf(4000, 9, kept.map((k) => `/api/files/${k}`).join(' ')));
      return kept;
    };
    const operations = async (v: Variant, w: { ws: string; section: string; pages: string[] }) => {
      const kept = await hubOf(w);
      const pagesBefore = count('SELECT COUNT(*) AS n FROM pages');

      // Delete forever of one page with one file that nothing else names.
      const p = (await app.call('POST', `/sections/${rest.section}/pages`, alice.token, { title: 'One' })).data.id as string;
      const f = await upload(rest.ws, p);
      write(p, f.url);
      assert.equal((await app.call('DELETE', `/pages/${p}`, alice.token)).status, 200);
      use(v);
      const forever = await probeAsync(() => app.call('DELETE', `/trash/page/${p}`, alice.token));
      assert.equal(forever.result.status, 200, JSON.stringify(forever.result.data));
      assert.equal(count('SELECT COUNT(*) AS n FROM files WHERE id = ?', f.id), 0, `${v.name}: the file went with its page`);
      say('delete-forever-one-page', { code: v.name, pagesInDatabase: pagesBefore, ...forever.cost });

      // One run of the job with 20 files waiting.
      use(AUTO);
      const more = (await app.call('POST', `/sections/${rest.section}/pages`, alice.token, { title: 'More' })).data.id as string;
      for (let i = 0; i < 20; i++) await upload(rest.ws, more);
      purge.searchHooks.beforeTable = () => {
        throw new Error('test: a table could not be read');
      };
      assert.equal((await app.call('DELETE', `/pages/${more}`, alice.token)).status, 200);
      assert.equal((await app.call('DELETE', `/trash/page/${more}`, alice.token)).status, 200);
      purge.searchHooks.beforeTable = null;
      use(v);
      const job = await probeAsync(() => decide.decideFilesAgain(new Date(Date.now() + 3600_000)));
      assert.equal(job.result.removed, 20, JSON.stringify(job.result));
      say('decide-again-job', { code: v.name, waiting: job.result.due, removed: job.result.removed, pagesInDatabase: pagesBefore, ...job.cost });

      // The workspace deletion: collection, search, the deletion itself.
      const del = await probeAsync(() => app.call('DELETE', `/workspaces/${w.ws}`, alice.token));
      assert.equal(del.result.status, 200, `workspace deleted: ${JSON.stringify(del.result.data)}`);
      assert.equal(count(`SELECT COUNT(*) AS n FROM files WHERE id IN (${kept.map(() => '?').join(',')})`, ...kept), 0, `${v.name}: nothing names the kept files any more, they went with the workspace`);
      say('workspace-deletion-with-kept-files', { code: v.name, pages: w.pages.length + 1, keptFiles: kept.length, pagesInDatabase: pagesBefore, ...del.cost, withoutFilesMs: plainMs });
    };
    await operations(OLD, first);
    await operations(AUTO, await victim('Deleted by the new code'));
    assert.equal(count('SELECT COUNT(*) AS n FROM files WHERE id = ?', named), 1, 'the file a remaining page names is still there');
    Object.assign(scan.searchTuning, defaults);
    delete process.env.PURGE_FILES_SEARCH_MS;
  });
}
