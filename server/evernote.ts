// Import from Evernote (.enex files). Owner: Import. Routes in server/routes/evernote.ts; parsing in server/enex.ts.
//
// Flow:
//   1. POST /import/evernote {workspaceId, files:[{name,size}]} → a job (one Evernote import at a time server-wide,
//      rate limited per user, like the OneNote import).
//   2. The browser uploads each file in chunks (≤ limits.chunkBytes) to a private temp directory, in order.
//   3. As soon as a file is complete it is read (streamed: XML is never held whole), one note at a time: each .enex
//      becomes one private notebook with one section "Notes"; each note a page, written through the OneNote
//      importer's shared steps (server/onenote.ts writeImportedPage / storeImportedBytes), so images, attachments,
//      to-dos, file budgets and sanitising are the same. A note that can't be imported is skipped and named in the
//      summary; it never stops the rest.
//   4. The browser polls the job. Cancel, the deadline or an upload that stops keep what was imported, marked
//      "(incomplete)". The temp directory is removed when the job ends.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { newId, now, pickColor } from './db.ts';
import { withOrgScope } from './data/db.ts';
import { HttpError, requireRole } from './data/access/repo.ts';
import * as repo from './data/onenote/repo.ts';
import { publish } from './events.ts';
import { log } from './log.ts';
import { convertEnml, ENEX_RES, readEnex, XmlBad, XmlUnsafe, type EnexNote } from './enex.ts';
import { MAX_PAGES_PER_JOB, storeImportedBytes, warn, writeImportedPage, type ImportJob, type JobStatus } from './onenote.ts';

/** Limits for one Evernote import. Mutable only so tests can shrink them. */
export const limits = {
  maxFiles: 20,
  /** All .enex files of one import together (attachments are base64 inside them, so they are big). */
  maxUploadBytes: 1024 * 1024 * 1024,
  /** One upload request. */
  chunkBytes: 8 * 1024 * 1024,
  /** No chunk for this long while files are still missing: the import ends with what it has. */
  uploadIdleMs: 10 * 60_000,
  /** A job ends as "partial" after this, keeping what it imported. */
  jobDeadlineMs: 60 * 60_000,
};

export interface EvernoteFileStatus {
  name: string;
  size: number;
  received: number;
  /** Read and imported (or given up on, with a warning). */
  done: boolean;
}
export type EvernoteJobStatus = JobStatus & {
  kind: 'evernote';
  files: EvernoteFileStatus[];
  /** Bytes of the files uploaded / read so far. */
  bytes: { total: number; uploaded: number; processed: number };
};

type Job = EvernoteJobStatus & {
  userId: string;
  abort: AbortController;
  dir: string;
  chain: Promise<void>;
  writing: Set<number>;
  unfinished: Set<string>;
  ctx: { bytes: number };
  idle: NodeJS.Timeout | null;
  deadline: NodeJS.Timeout;
  release: () => void;
  ended: boolean;
};
const jobs = new Map<string, Job>();

const sizeMb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
const label = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s) || 'Untitled';

/** The notebook name for a file: its name without ".enex" (an export doesn't carry the notebook's name). */
export function notebookNameFor(fileName: string): string {
  const base = path.basename(fileName.replace(/\\/g, '/')).replace(/\.enex$/i, '').replace(/[\u0000-\u001f]/g, '').trim();
  return base.slice(0, 100) || 'Evernote';
}

function own(id: string, userId: string): Job {
  const j = jobs.get(id);
  if (!j || j.userId !== userId) throw new HttpError(404, 'Import not found');
  return j;
}

export function evernoteJobFor(id: string, userId: string): EvernoteJobStatus {
  const j = own(id, userId);
  return {
    kind: 'evernote', id: j.id, status: j.status, incomplete: j.incomplete, workspaceId: j.workspaceId,
    notebooks: { ...j.notebooks }, pages: { ...j.pages }, images: j.images, attachments: j.attachments, tasks: j.tasks,
    imported: j.imported.map((n) => ({ ...n })), warnings: j.warnings.slice(0, 50), error: j.error, finishedAt: j.finishedAt,
    files: j.files.map((f) => ({ ...f })), bytes: { ...j.bytes },
  };
}

/** Stop a running import (owner only). What's imported so far stays, marked "(incomplete)". */
export function cancelEvernoteJob(id: string, userId: string): EvernoteJobStatus {
  const j = own(id, userId);
  if (j.status === 'running') j.abort.abort('cancelled');
  return evernoteJobFor(id, userId);
}

function prune() {
  const cutoff = Date.now() - 6 * 3600_000;
  for (const [id, j] of jobs) if (j.finishedAt && Date.parse(j.finishedAt) < cutoff) jobs.delete(id);
}

/**
 * Check a start request (member or above; names, sizes, totals) before it takes an import slot, so a refused
 * request costs nothing. Returns the file list for startEvernoteJob.
 */
export async function checkEvernoteStart(userId: string, workspaceId: string, files: unknown): Promise<EvernoteFileStatus[]> {
  await withOrgScope(workspaceId, (db) => requireRole(db, workspaceId, userId, 'member'));
  if (!Array.isArray(files) || !files.length) throw new HttpError(400, 'Pick one or more .enex files');
  if (files.length > limits.maxFiles) throw new HttpError(400, `Import at most ${limits.maxFiles} files at once`);
  const list = files.map((f) => {
    const name = typeof f?.name === 'string' ? f.name.slice(0, 255) : '';
    const size = f?.size;
    if (!name || !Number.isSafeInteger(size) || size <= 0) throw new HttpError(400, 'Each file needs a name and a size');
    if (!/\.enex$/i.test(name)) throw new HttpError(400, `“${label(name)}” isn't an Evernote export (.enex)`);
    return { name, size: size as number, received: 0, done: false };
  });
  const total = list.reduce((s, f) => s + f.size, 0);
  if (total > limits.maxUploadBytes) throw new HttpError(413, `An import can be at most ${sizeMb(limits.maxUploadBytes)} of .enex files`);
  return list;
}

/** Start an import of these files (from checkEvernoteStart) into a workspace. `release` ends the import admission. */
export async function startEvernoteJob(userId: string, workspaceId: string, list: EvernoteFileStatus[], release: () => void): Promise<EvernoteJobStatus> {
  const total = list.reduce((s, f) => s + f.size, 0);
  prune();
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'notivelo-enex-'));
  const abort = new AbortController();
  const job: Job = {
    kind: 'evernote', id: newId(), userId, abort, status: 'running', incomplete: false, workspaceId,
    notebooks: { total: list.length, done: 0 }, pages: { total: 0, done: 0 }, images: 0, attachments: 0, tasks: 0,
    imported: [], warnings: [], error: null, finishedAt: null, files: list, bytes: { total, uploaded: 0, processed: 0 },
    dir, chain: Promise.resolve(), writing: new Set(), unfinished: new Set(), ctx: { bytes: 0 }, idle: null,
    deadline: setTimeout(() => abort.abort('deadline'), limits.jobDeadlineMs), release, ended: false,
  };
  job.deadline.unref();
  jobs.set(job.id, job);
  touch(job);
  // Stopped (cancel, deadline, idle upload): let whatever is being read stop at the next note, then finish.
  abort.signal.addEventListener('abort', () => queue(job, async () => {}, true));
  return evernoteJobFor(job.id, userId);
}

/** Restart the "upload stopped" timer. */
function touch(job: Job) {
  if (job.idle) clearTimeout(job.idle);
  job.idle = null;
  if (job.files.every((f) => f.received >= f.size) || job.status !== 'running') return;
  job.idle = setTimeout(() => job.abort.abort('idle'), limits.uploadIdleMs);
  job.idle.unref();
}

/** Run `step` after what's queued; finish the job once nothing more can come. */
function queue(job: Job, step: () => Promise<void>, force = false) {
  job.chain = job.chain
    .then(step)
    .catch((e) => {
      job.status = 'failed';
      job.error = e instanceof HttpError ? e.message : 'The import stopped unexpectedly';
      log.warn('Evernote import failed', { event: 'evernote_import', jobId: job.id, error: (e as Error).message });
      job.abort.abort('failed');
    })
    .then(() => {
      if (force || job.abort.signal.aborted || job.files.every((f) => f.done)) return finish(job);
    });
}

/**
 * One chunk of file `n`, starting at byte `offset` (must be what has arrived so far; a repeat of the last chunk is
 * accepted and ignored). `last` marks the end of the file: it is then imported.
 */
export async function receiveChunk(id: string, userId: string, n: number, offset: number, last: boolean, body: Buffer): Promise<EvernoteJobStatus> {
  const job = own(id, userId);
  const f = job.files[n];
  if (!f) throw new HttpError(404, 'No such file in this import');
  if (job.status !== 'running' || job.abort.signal.aborted) throw new HttpError(409, 'This import has ended');
  if (job.writing.has(n)) throw new HttpError(409, 'Send the chunks of a file one after another');
  if (offset !== f.received) {
    // The previous chunk again (its answer was lost and the browser retried): already stored.
    if (offset >= 0 && offset < f.received && offset + body.length === f.received) return evernoteJobFor(id, userId);
    throw new HttpError(409, `Expected the chunk at byte ${f.received}`);
  }
  if (f.received >= f.size) throw new HttpError(409, 'This file has already arrived');
  if (body.length > limits.chunkBytes) throw new HttpError(413, 'Chunk too large');
  if (f.received + body.length > f.size) throw new HttpError(413, 'More data than the file size given');
  if (last && f.received + body.length !== f.size) throw new HttpError(400, 'The file is shorter than the size given');
  job.writing.add(n);
  try {
    await fsp.appendFile(path.join(job.dir, `${n}.enex`), body);
  } finally {
    job.writing.delete(n);
  }
  f.received += body.length;
  job.bytes.uploaded += body.length;
  touch(job);
  if (f.received === f.size) queue(job, () => importFile(job, n));
  return evernoteJobFor(id, userId);
}

class Stop extends Error {}

/** Read one uploaded .enex and import its notes. */
async function importFile(job: Job, n: number) {
  const f = job.files[n];
  const file = path.join(job.dir, `${n}.enex`);
  let notebookId: string | null = null;
  let sectionId: string | null = null;
  let count = 0;
  let skipped = 0;
  let stopped = false;
  const name = notebookNameFor(f.name);
  const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });
  try {
    for await (const note of readEnex(stream, (b) => (job.bytes.processed += b))) {
      if (job.abort.signal.aborted) throw new Stop();
      job.pages.total++;
      if (job.pages.done >= MAX_PAGES_PER_JOB) {
        warn(job, `Stopped after ${MAX_PAGES_PER_JOB} notes`);
        job.abort.abort('limit');
        throw new Stop();
      }
      if (!notebookId) {
        const nb = newId();
        const sec = newId();
        const { userId, workspaceId } = job;
        await withOrgScope(workspaceId, async (db) => {
          await repo.insertNotebook(db, { id: nb, workspaceId, name, color: pickColor(), userId, ts: now });
          await repo.insertSection(db, { id: sec, notebookId: nb, parentId: null, name: 'Notes', color: pickColor(), ts: now });
        });
        notebookId = nb;
        sectionId = sec;
        job.imported.push({ id: nb, name });
        job.unfinished.add(nb);
        publish({ type: 'tree', workspaceId });
      }
      try {
        await importNote(job, sectionId!, note);
        count++;
      } catch (e) {
        if (e instanceof Stop) throw e;
        skipped++;
        warn(job, `“${label(note.title)}” in “${name}” couldn't be imported${e instanceof HttpError ? ` (${e.message})` : ''}`);
        log.warn('Evernote import: a note failed', { event: 'evernote_import', jobId: job.id, error: (e as Error).message });
      }
      job.pages.done++;
    }
    if (!count && !skipped) warn(job, `“${label(f.name)}” has no notes`);
    if (notebookId) job.unfinished.delete(notebookId);
  } catch (e) {
    if (e instanceof Stop) {
      stopped = true; // not read to the end: the summary says so (finish)
      return;
    }
    if (!(e instanceof XmlUnsafe || e instanceof XmlBad)) throw e;
    if (e instanceof XmlUnsafe) warn(job, `“${label(f.name)}” was not imported${count ? ' further' : ''}: it declares XML entities or a DTD, which isn't allowed`);
    else warn(job, `“${label(f.name)}” isn't a complete Evernote export (${e.message.toLowerCase()})${count ? `; its first ${count} notes were imported` : ''}`);
    // Notes read before the problem stay; the notebook says it's incomplete.
  } finally {
    stream.destroy();
    if (!stopped) {
      f.done = true;
      job.notebooks.done++;
    }
    await fsp.rm(file, { force: true }).catch(() => {});
    publish({ type: 'tree', workspaceId: job.workspaceId });
  }
}

async function importNote(job: Job, sectionId: string, note: EnexNote) {
  if (note.error) throw new HttpError(413, note.error);
  const title = label(note.title);
  for (const s of note.skippedResources.slice(0, 5)) warn(job, `“${title}”: a file was skipped: ${s}`);
  const page = convertEnml(note);
  const byHash = new Map(note.resources.map((r) => [r.hash, r]));
  const done = new Map<string, Record<string, unknown> | null>(); // the same resource shown twice is stored once
  await writeImportedPage(
    job as ImportJob,
    sectionId,
    page,
    async (pageId, r) => {
      if (!r.url.startsWith(ENEX_RES)) return null; // only the note's own files (no remote images)
      if (done.has(r.url)) return done.get(r.url)!;
      const res = byHash.get(r.url.slice(ENEX_RES.length));
      if (!res) {
        warn(job, `“${title}”: an image or attachment is missing from the export`);
        done.set(r.url, null);
        return null;
      }
      const attrs = await storeImportedBytes(job as ImportJob, job.ctx, job.workspaceId, pageId, { kind: r.kind, type: res.mime || r.type, name: res.fileName || r.name }, res.data);
      done.set(r.url, attrs);
      return attrs;
    },
    { created: note.created, updated: note.updated },
  );
}

async function finish(job: Job) {
  if (job.ended) return;
  job.ended = true;
  clearTimeout(job.deadline);
  if (job.idle) clearTimeout(job.idle);
  const reason = job.abort.signal.reason;
  if (job.status === 'running' && job.abort.signal.aborted && reason !== 'limit') {
    if (reason === 'cancelled') {
      job.status = 'cancelled';
      job.error = 'Cancelled';
    } else if (reason === 'idle') {
      job.status = 'partial';
      job.error = 'The upload stopped before all files arrived';
    } else {
      job.status = 'partial';
      job.error = `Stopped after ${Math.round(limits.jobDeadlineMs / 60_000)} minutes`;
    }
  }
  if (job.status === 'running') job.status = 'done';
  for (const f of job.files) if (!f.done) warn(job, f.received < f.size ? `“${label(f.name)}” didn't finish uploading and wasn't imported` : `“${label(f.name)}” wasn't imported completely`);
  if (job.status !== 'done' || job.unfinished.size) {
    job.incomplete = true;
    for (const nb of job.imported) {
      if (!job.unfinished.has(nb.id)) continue;
      nb.name = `${nb.name} (incomplete)`.slice(0, 100);
      try {
        await withOrgScope(job.workspaceId, (db) => repo.renameNotebook(db, nb.id, nb.name));
      } catch (err) {
        log.error('Evernote import: marking a notebook incomplete failed', { notebookId: nb.id, err });
      }
    }
  }
  job.finishedAt = now();
  await fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
  job.release();
  publish({ type: 'tree', workspaceId: job.workspaceId });
}

/** Tests only: wait for a job's queued work. */
export async function settledEvernote(id: string) {
  const j = jobs.get(id);
  if (j) await j.chain;
}

/** Tests only. */
export function resetEvernote() {
  for (const j of jobs.values()) {
    clearTimeout(j.deadline);
    if (j.idle) clearTimeout(j.idle);
    j.ended = true;
    j.release(); // the import slot (ratelimit.ts)
  }
  jobs.clear();
}
