// PDF printouts on canvas pages (docs/design/pdf-printout.md): a PDF inserted like OneNote's
// File Printout. Each PDF page is shown as a page-sized image on the canvas, under the text
// boxes and ink, so people can sign with ink or fill in a form with text boxes on top.
//
// Storage: the `printouts` Y.Map of the page's Y.Doc, one entry per printed page:
//   printout id → Y.Map {
//     set:    id shared by the pages of one insert (they move, lock and go together)
//     file:   "/uploads/<id>.pdf"  the original PDF (an attachment; the header chip links to it)
//     name:   the original's file name
//     page:   1-based page number in the original
//     pages:  how many pages of the original this set shows
//     src:    "/uploads/<id>.png|.jpg"  the page rendered once, at insert time, by the inserting client
//     x, y, w, h: where the image sits on the canvas (page px)
//     pw, ph: the page's size in PDF points as displayed (rotation applied); exports use it
//     locked: true unless unlocked (a locked printout can't be moved or removed, and clicks
//             go through it to the canvas, so a text box starts where you click)
//   }
// It is not a content field: pageFragments() and every text reader skip it. Apps that don't
// know it leave it alone (Yjs keeps root types it doesn't read). Only stored upload paths are
// accepted for `file` and `src` (see isPrintoutValue), so a page can't point at outside images.
import * as Y from 'yjs';
import { UPLOAD_PATH } from './fileLinks.ts';

export const PRINTOUTS_KEY = 'printouts';

/** Most pages one insert prints (a longer PDF prints its first pages; the chip still links the whole file). */
export const MAX_PRINTOUT_PAGES = 50;
/** Largest PDF accepted (the upload limit, server/routes/files.ts). */
export const MAX_PRINTOUT_MB = 25;
/** CSS px per PDF point: a page is shown at its real size (US Letter is 816 px wide). */
export const PX_PER_PT = 96 / 72;
/** Space between the pages of a printout (page px). */
export const PRINTOUT_GAP = 16;
/** Room above a printout's first page for its header chip (page px). */
export const PRINTOUT_HEADER_H = 32;

export interface PrintoutPage {
  id: string;
  set: string;
  file: string;
  name: string;
  page: number;
  pages: number;
  src: string;
  x: number;
  y: number;
  w: number;
  h: number;
  pw: number;
  ph: number;
  locked: boolean;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isUpload = (v: unknown): v is string => typeof v === 'string' && UPLOAD_PATH.test(v);

/** A stored entry's fields (a Y.Map, or a plain object in JSON). */
function fields(v: unknown): Record<string, unknown> | null {
  if (v instanceof Y.Map) return v.toJSON() as Record<string, unknown>;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Can this value be a printout entry? Upload paths only, sane sizes. */
export function isPrintoutValue(v: unknown): boolean {
  const f = fields(v);
  if (!f) return false;
  return (
    typeof f.set === 'string' &&
    f.set.length > 0 &&
    f.set.length <= 64 &&
    isUpload(f.file) &&
    isUpload(f.src) &&
    finite(f.page) &&
    f.page >= 1 &&
    finite(f.x) &&
    finite(f.y) &&
    finite(f.w) &&
    finite(f.h) &&
    f.w > 0 &&
    f.h > 0 &&
    f.w <= 20_000 &&
    f.h <= 20_000
  );
}

/** The page's printed pages, in set order then page order (invalid entries skipped). */
export function readPrintouts(doc: Y.Doc): PrintoutPage[] {
  const out: PrintoutPage[] = [];
  doc.getMap<unknown>(PRINTOUTS_KEY).forEach((v, id) => {
    if (!isPrintoutValue(v)) return;
    const f = fields(v)!;
    out.push({
      id,
      set: f.set as string,
      file: f.file as string,
      name: typeof f.name === 'string' && f.name ? f.name.slice(0, 200) : 'document.pdf',
      page: Math.floor(f.page as number),
      pages: finite(f.pages) && f.pages >= 1 ? Math.floor(f.pages) : 1,
      src: f.src as string,
      x: f.x as number,
      y: f.y as number,
      w: f.w as number,
      h: f.h as number,
      pw: finite(f.pw) && f.pw > 0 ? f.pw : (f.w as number) / PX_PER_PT,
      ph: finite(f.ph) && f.ph > 0 ? f.ph : (f.h as number) / PX_PER_PT,
      locked: f.locked !== false,
    });
  });
  return out.sort((a, b) => a.y - b.y || a.x - b.x || (a.set < b.set ? -1 : a.set > b.set ? 1 : a.page - b.page));
}

/** Does the page hold any printout? */
export const hasPrintouts = (doc: Y.Doc): boolean => readPrintouts(doc).length > 0;

/** Printed pages grouped by set (each set's pages in page order), sets top to bottom. */
export function printoutSets(pages: PrintoutPage[]): PrintoutPage[][] {
  const sets = new Map<string, PrintoutPage[]>();
  for (const p of pages) sets.set(p.set, [...(sets.get(p.set) ?? []), p]);
  return [...sets.values()].map((s) => s.sort((a, b) => a.page - b.page)).sort((a, b) => a[0]!.y - b[0]!.y || a[0]!.x - b[0]!.x);
}

/** Where a new printout's pages go: stacked under `top`, at x, at real size. Sizes in PDF points (as displayed). */
export function layoutPrintout(sizes: { pw: number; ph: number }[], x: number, top: number): { x: number; y: number; w: number; h: number }[] {
  let y = top + PRINTOUT_HEADER_H;
  return sizes.map(({ pw, ph }) => {
    const r = { x, y, w: Math.round(pw * PX_PER_PT), h: Math.round(ph * PX_PER_PT) };
    y += r.h + PRINTOUT_GAP;
    return r;
  });
}

/** Write a set's pages in one transaction. */
export function addPrintoutPages(doc: Y.Doc, pages: Omit<PrintoutPage, 'id'>[], newId: () => string, origin: unknown = null): string[] {
  const map = doc.getMap<unknown>(PRINTOUTS_KEY);
  const ids: string[] = [];
  doc.transact(() => {
    for (const p of pages) {
      const m = new Y.Map<unknown>();
      for (const [k, v] of Object.entries(p)) m.set(k, v);
      const id = newId();
      map.set(id, m);
      ids.push(id);
    }
  }, origin);
  return ids;
}

function eachOfSet(doc: Y.Doc, set: string, fn: (m: Y.Map<unknown>, id: string) => void) {
  doc.getMap<unknown>(PRINTOUTS_KEY).forEach((v, id) => {
    if (v instanceof Y.Map && v.get('set') === set) fn(v, id);
  });
}

/** Lock or unlock every page of a set. */
export function setPrintoutLocked(doc: Y.Doc, set: string, locked: boolean, origin: unknown = null) {
  doc.transact(() => eachOfSet(doc, set, (m) => m.get('locked') !== locked && m.set('locked', locked)), origin);
}

/** Move a set's pages by (dx, dy) from the positions in `from` (id → {x, y}, taken when the drag started). */
export function movePrintoutSet(doc: Y.Doc, set: string, from: Map<string, { x: number; y: number }>, dx: number, dy: number, origin: unknown = null) {
  doc.transact(
    () =>
      eachOfSet(doc, set, (m, id) => {
        const p = from.get(id);
        if (!p) return;
        const x = Math.max(0, Math.round(p.x + dx));
        const y = Math.max(0, Math.round(p.y + dy));
        if (m.get('x') !== x) m.set('x', x);
        if (m.get('y') !== y) m.set('y', y);
      }),
    origin,
  );
}

/** Remove a set's pages (its uploaded files stay, like a removed image's). */
export function removePrintoutSet(doc: Y.Doc, set: string, origin: unknown = null) {
  const map = doc.getMap<unknown>(PRINTOUTS_KEY);
  const ids: string[] = [];
  eachOfSet(doc, set, (_m, id) => ids.push(id));
  if (ids.length) doc.transact(() => ids.forEach((id) => map.delete(id)), origin);
}

/** The bottom-right corner of everything printed, header included (page px); 0, 0 without printouts. */
export function printoutExtent(pages: PrintoutPage[]): { w: number; h: number } {
  let w = 0;
  let h = 0;
  for (const p of pages) {
    w = Math.max(w, p.x + p.w);
    h = Math.max(h, p.y + p.h);
  }
  return { w, h };
}

/** Remove entries that aren't valid printout pages (from a hand-built update or import); returns how many. */
export function dropInvalidPrintouts(doc: Y.Doc, origin: unknown = null): number {
  const map = doc.getMap<unknown>(PRINTOUTS_KEY);
  const bad = [...map.entries()].filter(([, v]) => !isPrintoutValue(v)).map(([k]) => k);
  if (bad.length) doc.transact(() => bad.forEach((k) => map.delete(k)), origin);
  return bad.length;
}

/** Rewrite every printout's `file` and `src` with `fn` (a workspace import gives uploads new ids). */
export function rewritePrintoutUrls(doc: Y.Doc, fn: (url: string) => string, origin: unknown = null) {
  doc.transact(() => {
    doc.getMap<unknown>(PRINTOUTS_KEY).forEach((v) => {
      if (!(v instanceof Y.Map)) return;
      for (const k of ['file', 'src']) {
        const cur = v.get(k);
        if (typeof cur !== 'string') continue;
        const next = fn(cur);
        if (next !== cur) v.set(k, next);
      }
    });
  }, origin);
}

/** Make `target`'s printouts the same as `source`'s (a version restore). */
export function replacePrintouts(target: Y.Doc, source: Y.Doc) {
  const to = target.getMap<unknown>(PRINTOUTS_KEY);
  const from = new Map<string, Record<string, unknown>>();
  source.getMap<unknown>(PRINTOUTS_KEY).forEach((v, id) => {
    if (isPrintoutValue(v)) from.set(id, fields(v)!);
  });
  for (const id of [...to.keys()]) if (!from.has(id)) to.delete(id);
  for (const [id, f] of from) {
    const cur = fields(to.get(id));
    if (cur && JSON.stringify(cur) === JSON.stringify(f)) continue;
    const m = new Y.Map<unknown>();
    for (const [k, v] of Object.entries(f)) m.set(k, v);
    to.set(id, m);
  }
}

/** A line per printout for text exports (Markdown, the AI connector): "📄 name (N pages)". */
export function printoutSummary(doc: Y.Doc): string[] {
  return printoutSets(readPrintouts(doc)).map((s) => `📄 ${s[0]!.name} (printout, ${s.length} page${s.length === 1 ? '' : 's'})`);
}

/** Does a rectangle (page px) overlap any printed page? A box on a page is part of the printout (filled-in text). */
export function overPrintout(r: { x: number; y: number; w: number; h: number }, pages: Pick<PrintoutPage, 'x' | 'y' | 'w' | 'h'>[]): boolean {
  return pages.some((p) => r.x < p.x + p.w && r.x + r.w > p.x && r.y < p.y + p.h && r.y + r.h > p.y);
}
