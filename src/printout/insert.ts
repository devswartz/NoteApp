// Insert → PDF printout (docs/design/pdf-printout.md): upload the PDF as an attachment, render
// each page to an image (src/printout/render.ts), upload the images, then place the pages on the
// canvas in one undoable step, stacked under what's there and locked.
//
// The open canvas registers itself here (CanvasEditor), so the ribbon, the slash menu, a drop and
// a paste can all reach it without knowing about it.
import { create } from 'zustand';
import type * as Y from 'yjs';
import { platform } from '../platform/index.ts';
import { errorToast, toast } from '../store.ts';
import { uploadFile } from '../editor/upload.ts';
import { newBoxId } from '../editor/canvasGeom.ts';
import { GEOM_ORIGIN } from '../editor/canvasUndo.ts';
import { MAX_PRINTOUT_MB, MAX_PRINTOUT_PAGES, addPrintoutPages, layoutPrintout, readPrintouts } from '../../shared/printout.ts';
import { BOXES_KEY, DEFAULT_FIELD, boxField, boxGeoms, fragmentIsEmpty, pageInk } from '../../shared/pageDoc.ts';

/** What the open canvas offers for inserting a printout. */
export interface PrintoutTarget {
  pageId: string;
  workspaceId: string;
  doc: Y.Doc;
  /** Where a printout goes: under everything on the page (page px). */
  placeAt: () => { x: number; y: number };
  /** Before and after the write, so it is one undo step of its own. */
  stopCapturing: () => void;
}

/** Printouts on their way in, per page (shown as a progress chip on the canvas). */
export interface PendingPrintout {
  key: number;
  name: string;
  done: number;
  total: number;
  y: number;
}
export const usePendingPrintouts = create<{ byPage: Record<string, PendingPrintout[]> }>(() => ({ byPage: {} }));

const targets = new Map<string, PrintoutTarget>();
let current: string | null = null;

/** A PDF picked before its page existed (Import → PDF…: pick, create the page, open it); inserted once the canvas registers. */
const pendingImports = new Map<string, File>();
export const setPendingPrintout = (pageId: string, file: File) => void pendingImports.set(pageId, file);

/** The canvas registers while it is open; returns the unregister. */
export function registerPrintoutTarget(t: PrintoutTarget): () => void {
  targets.set(t.pageId, t);
  current = t.pageId;
  const waiting = pendingImports.get(t.pageId);
  if (waiting) {
    pendingImports.delete(t.pageId);
    void insertPrintouts([waiting], t.pageId);
  }
  return () => {
    if (targets.get(t.pageId) === t) targets.delete(t.pageId);
    if (current === t.pageId) current = null;
  };
}

/** Can a printout be inserted on this page (or the open one) right now? */
export const canInsertPrintout = (pageId?: string | null) => !!targets.get(pageId ?? current ?? '');

export const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

/** Ribbon / slash menu: pick PDFs and insert each. */
export async function pickPrintout(pageId?: string | null) {
  const t = targets.get(pageId ?? current ?? '');
  if (!t) return;
  const files = await platform.pickFiles({ accept: '.pdf,application/pdf', multiple: true });
  await insertPrintouts(files.filter(isPdf), t.pageId);
}

let seq = 0;

/**
 * The page holds nothing but empty text boxes (a new page's first box, clicked into but never typed in):
 * their ids, so an insert removes them and puts the printout at the top. Null when there is content.
 */
export function blankBoxes(doc: Y.Doc): string[] | null {
  if (readPrintouts(doc).length || pageInk(doc).length || !fragmentIsEmpty(doc.getXmlFragment(DEFAULT_FIELD))) return null;
  const ids = boxGeoms(doc).map((b) => b.id);
  return ids.every((id) => fragmentIsEmpty(doc.getXmlFragment(boxField(id)))) ? ids : null;
}

/** Insert each PDF as a printout on the page (the open one by default). Returns how many were placed. */
export async function insertPrintouts(files: File[], pageId?: string | null): Promise<number> {
  let placed = 0;
  for (const file of files) {
    const t = targets.get(pageId ?? current ?? '');
    if (!t) break;
    try {
      if (await insertOne(t, file)) placed++;
    } catch (e) {
      errorToast(e);
    }
  }
  return placed;
}

async function insertOne(t: PrintoutTarget, file: File): Promise<boolean> {
  if (file.size > MAX_PRINTOUT_MB * 1024 * 1024) throw new Error(`“${file.name}” is larger than ${MAX_PRINTOUT_MB} MB`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { openPdf, renderPage } = await import('./render.ts');
  const { doc: pdf, sizes } = await openPdf(bytes.slice(), MAX_PRINTOUT_PAGES);
  if (!sizes.length) throw new Error(`“${file.name}” has no pages`);
  const at = blankBoxes(t.doc) ? { x: 0, y: 0 } : t.placeAt();
  const pending: PendingPrintout = { key: ++seq, name: file.name, done: 0, total: sizes.length, y: at.y };
  const show = (p: PendingPrintout | null) =>
    usePendingPrintouts.setState((s) => {
      const list = (s.byPage[t.pageId] ?? []).filter((x) => x.key !== pending.key);
      return { byPage: { ...s.byPage, [t.pageId]: p ? [...list, p] : list } };
    });
  show(pending);
  try {
    const original = await uploadFile(file, t.workspaceId, t.pageId);
    const srcs: string[] = new Array(sizes.length);
    // Render one page at a time (memory on phones and iPads), uploading while the next one renders.
    const uploads: Promise<void>[] = [];
    for (let i = 0; i < sizes.length; i++) {
      const img = await renderPage(pdf, i + 1);
      uploads.push(
        uploadFile(img, t.workspaceId, t.pageId).then((r) => {
          srcs[i] = r.url;
          show({ ...pending, done: srcs.filter(Boolean).length });
        }),
      );
      if (uploads.length >= 3) await Promise.all(uploads.splice(0));
    }
    await Promise.all(uploads);
    const set = newBoxId();
    // Looked at again now: someone may have typed (or emptied the page) while the pages uploaded.
    // A page with only empty boxes loses them, and the printout goes at the top (no blank box above it).
    const blank = blankBoxes(t.doc);
    const top = blank ? { x: 0, y: 0 } : t.placeAt();
    const rects = layoutPrintout(sizes, top.x, top.y);
    t.stopCapturing();
    t.doc.transact(() => {
      if (blank) {
        const boxes = t.doc.getMap<unknown>(BOXES_KEY);
        for (const id of blank) {
          boxes.delete(id);
          const frag = t.doc.getXmlFragment(boxField(id));
          if (frag.length) frag.delete(0, frag.length);
        }
      }
      addPrintoutPages(
        t.doc,
        rects.map((r, i) => ({ set, file: original.url, name: file.name, page: i + 1, pages: sizes.length, src: srcs[i]!, ...r, ...sizes[i]!, locked: true })),
        newBoxId,
        GEOM_ORIGIN,
      );
    }, GEOM_ORIGIN);
    t.stopCapturing();
    // The empty box may have had the focus: leave the page with none, so no caret blinks above the printout.
    if (blank?.length && document.activeElement instanceof HTMLElement && document.activeElement.closest('.canvas-box')) document.activeElement.blur();
    const more = pdf.numPages > sizes.length ? ` (the first ${sizes.length} of ${pdf.numPages} pages)` : '';
    toast(`Inserted ${file.name} as a printout${more}`);
    return true;
  } finally {
    show(null);
    void pdf.destroy();
  }
}
