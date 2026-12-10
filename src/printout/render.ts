// Render a PDF's pages to images with pdf.js, in the browser, once, when the PDF is inserted
// (docs/design/pdf-printout.md, "Rendering"). The images are uploaded like any other, so every
// app (web, native, exports, older clients) shows a printout as plain images and nobody needs a
// PDF renderer to view a page. Loaded on first use only: pdf.js is not in the main bundle.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PX_PER_PT } from '../../shared/printout.ts';

/** Image pixels per page px: sharp on 2× screens and when zoomed a little; a Letter page is 1632 × 2112. */
export const RENDER_SCALE = 2;
/** Longest side of a rendered page (px): big posters are scaled down to this. */
const MAX_SIDE = 4096;
/** A PNG bigger than this (a scan, a photo) is stored as JPEG instead. */
const PNG_LIMIT = 1.5 * 1024 * 1024;

// pdf.js's data files (standard fonts, CMaps for CJK text, the JPEG 2000 / JBIG2 / colour decoders), fetched only if a PDF needs them.
const DATA = import.meta.glob(['/node_modules/pdfjs-dist/standard_fonts/*', '/node_modules/pdfjs-dist/cmaps/*', '/node_modules/pdfjs-dist/wasm/*', '/node_modules/pdfjs-dist/iccs/*'], {
  query: '?url',
  import: 'default',
}) as Record<string, () => Promise<string>>;
const byName = new Map(Object.entries(DATA).map(([path, load]) => [path.slice(path.lastIndexOf('/') + 1), load]));

/** Hands pdf.js its data files from our bundle (it asks by file name). */
class BundledData {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const load = byName.get(filename);
    if (!load) throw new Error(`pdf.js data file not bundled: ${filename}`);
    const res = await fetch(await load());
    if (!res.ok) throw new Error(`Could not load ${filename}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

let lib: Promise<typeof import('pdfjs-dist')> | null = null;
function pdfjs() {
  lib ??= Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]).then(([m, worker]) => {
    m.GlobalWorkerOptions.workerSrc = worker.default;
    return m as unknown as typeof import('pdfjs-dist');
  });
  return lib;
}

export interface PdfInfo {
  doc: PDFDocumentProxy;
  /** Sizes of every page as displayed (rotation applied), in PDF points. */
  sizes: { pw: number; ph: number }[];
}

/** Open a PDF (throws a readable error for a password-protected or damaged file). */
export async function openPdf(bytes: Uint8Array, maxPages: number): Promise<PdfInfo> {
  const m = await pdfjs();
  let doc: PDFDocumentProxy;
  try {
    doc = await m.getDocument({
      data: bytes,
      isEvalSupported: false,
      useWorkerFetch: false,
      BinaryDataFactory: BundledData,
      // Ask for "dirname/" style URLs that BundledData maps to bundled files.
      cMapUrl: 'pdfjs/cmaps/',
      standardFontDataUrl: 'pdfjs/standard_fonts/',
      wasmUrl: 'pdfjs/wasm/',
      iccUrl: 'pdfjs/iccs/',
    } as Parameters<typeof m.getDocument>[0]).promise;
  } catch (e) {
    const name = (e as { name?: string } | null)?.name;
    if (name === 'PasswordException') throw new Error('This PDF is password-protected. Remove the password, then insert it again.');
    throw new Error('This file could not be read as a PDF.');
  }
  const sizes: { pw: number; ph: number }[] = [];
  for (let i = 1; i <= Math.min(doc.numPages, maxPages); i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    sizes.push({ pw: Math.round(vp.width * 100) / 100, ph: Math.round(vp.height * 100) / 100 });
    page.cleanup();
  }
  return { doc, sizes };
}

/** One page as an image file (PNG, or JPEG when the PNG would be big), on white. */
export async function renderPage(doc: PDFDocumentProxy, pageNumber: number): Promise<File> {
  const page = await doc.getPage(pageNumber);
  try {
    const base = page.getViewport({ scale: 1 });
    let scale = PX_PER_PT * RENDER_SCALE;
    scale = Math.min(scale, MAX_SIDE / Math.max(base.width, base.height));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d', { alpha: false })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport: vp, background: '#fff' } as Parameters<typeof page.render>[0]).promise;
    const blob = (type: string, q?: number) => new Promise<Blob | null>((res) => canvas.toBlob(res, type, q));
    let out = await blob('image/png');
    let ext = 'png';
    if (!out || out.size > PNG_LIMIT) {
      const jpg = await blob('image/jpeg', 0.88);
      if (jpg) {
        out = jpg;
        ext = 'jpg';
      }
    }
    canvas.width = canvas.height = 0; // free the bitmap now (iPad Safari keeps a small canvas budget)
    if (!out) throw new Error('Could not render the page');
    return new File([out], `page-${pageNumber}.${ext}`, { type: out.type });
  } finally {
    page.cleanup();
  }
}
