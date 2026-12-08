// Flatten a page's printouts into one PDF (docs/design/pdf-printout.md, "Export"): each printed
// page at its original size, with the ink and the text drawn on top of it where they sit on the
// canvas. Pure (no DOM): src/printout/exportPage.ts gathers the inputs in the browser, and
// tests/printoutExport.test.ts runs it in Node.
//
// The original PDF's pages are embedded as vector content (text stays sharp and selectable); a
// page whose original can't be read (encrypted, damaged, missing) falls back to its rendered image.
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

export interface PageImage {
  bytes: Uint8Array;
  type: 'png' | 'jpg';
}

/** One printed page to export: where it is on the canvas and what to draw it from. */
export interface ExportPage {
  /** Canvas rectangle (page px). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Size as displayed, in PDF points. */
  pw: number;
  ph: number;
  /** The original file (a key of `originals`) and 1-based page number. */
  file: string;
  page: number;
  /** The rendered image, used when the original can't be embedded (fetched only then, if a function). */
  image?: PageImage | (() => Promise<PageImage | null>);
}

/** A filled ink outline: an SVG path in canvas px. */
export interface ExportInk {
  d: string;
  /** 0..1 each. */
  r: number;
  g: number;
  b: number;
  opacity: number;
  /** The outline's bounds (canvas px), to skip pages it doesn't touch. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A run of text on one line: its baseline's left end in canvas px, font size in px. */
export interface ExportText {
  x: number;
  y: number;
  size: number;
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** 0..1 each; black when absent. */
  color?: [number, number, number];
}

export interface PrintoutExport {
  pages: ExportPage[];
  /** Original PDFs by file path. */
  originals: Map<string, Uint8Array>;
  ink: ExportInk[];
  text: ExportText[];
  title?: string;
}

const overlaps = (p: ExportPage, x0: number, y0: number, x1: number, y1: number) => x1 >= p.x && x0 <= p.x + p.w && y1 >= p.y && y0 <= p.y + p.h;

/** Text the standard fonts can draw: characters outside WinAnsi become "?". */
function encodable(font: PDFFont, text: string): string {
  const set = new Set(font.getCharacterSet());
  let out = '';
  for (const ch of text.replace(/[   ]/g, ' ')) out += set.has(ch.codePointAt(0)!) ? ch : '?';
  return out;
}

/** Draw an embedded original page filling a page of size pw × ph, undoing its /Rotate. */
async function drawOriginal(out: PDFDocument, page: PDFPage, src: PDFDocument, index: number, pw: number, ph: number) {
  const from = src.getPage(index);
  const box = from.getCropBox();
  const embedded = await out.embedPage(from, { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height });
  const rot = (((from.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  // Scale the unrotated page to the displayed size (they match unless the stored size was changed).
  const [dw, dh] = rot === 90 || rot === 270 ? [box.height, box.width] : [box.width, box.height];
  const sx = pw / dw;
  const sy = ph / dh;
  const w = box.width * (rot === 90 || rot === 270 ? sy : sx);
  const h = box.height * (rot === 90 || rot === 270 ? sx : sy);
  // /Rotate turns the page clockwise for display; drawing it rotated by -angle does the same.
  const at = { 0: { x: 0, y: 0 }, 90: { x: 0, y: ph }, 180: { x: pw, y: ph }, 270: { x: pw, y: 0 } }[rot];
  page.drawPage(embedded, { x: at.x, y: at.y, width: w, height: h, rotate: degrees(-rot) });
}

/** The export as PDF bytes. */
export async function buildPrintoutPdf(input: PrintoutExport): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  if (input.title) out.setTitle(input.title);
  out.setProducer('Notivelo');
  const fonts = {
    regular: await out.embedFont(StandardFonts.Helvetica),
    bold: await out.embedFont(StandardFonts.HelveticaBold),
    italic: await out.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await out.embedFont(StandardFonts.HelveticaBoldOblique),
  };
  const loaded = new Map<string, PDFDocument | null>();
  const original = async (file: string) => {
    if (!loaded.has(file)) {
      const bytes = input.originals.get(file);
      let doc: PDFDocument | null = null;
      if (bytes) {
        try {
          doc = await PDFDocument.load(bytes, { updateMetadata: false });
        } catch {
          doc = null; // encrypted or damaged: the rendered image is used
        }
      }
      loaded.set(file, doc);
    }
    return loaded.get(file)!;
  };

  for (const p of input.pages) {
    const page = out.addPage([p.pw, p.ph]);
    const src = await original(p.file);
    let drawn = false;
    if (src && p.page >= 1 && p.page <= src.getPageCount()) {
      try {
        await drawOriginal(out, page, src, p.page - 1, p.pw, p.ph);
        drawn = true;
      } catch {
        drawn = false;
      }
    }
    const image = drawn || !p.image ? null : typeof p.image === 'function' ? await p.image() : p.image;
    if (image) {
      const img = image.type === 'png' ? await out.embedPng(image.bytes) : await out.embedJpg(image.bytes);
      page.drawImage(img, { x: 0, y: 0, width: p.pw, height: p.ph });
    }
    // Canvas px → points on this page (y flips: PDF y grows upwards).
    const sx = p.pw / p.w;
    const sy = p.ph / p.h;
    for (const s of input.ink) {
      if (!s.d || !overlaps(p, s.minX, s.minY, s.maxX, s.maxY)) continue;
      // drawSvgPath reads the path in SVG coordinates (y down) from (x, y): the canvas origin, mapped onto this page.
      page.drawSvgPath(s.d, { x: -p.x * sx, y: p.ph + p.y * sy, scale: sx, color: rgb(s.r, s.g, s.b), opacity: s.opacity, borderWidth: 0 });
    }
    for (const t of input.text) {
      const size = t.size * sy;
      if (!t.text.trim() || !overlaps(p, t.x, t.y - t.size, t.x + t.text.length * t.size, t.y)) continue;
      const font = t.bold ? (t.italic ? fonts.boldItalic : fonts.bold) : t.italic ? fonts.italic : fonts.regular;
      const [r, g, b] = t.color ?? [0, 0, 0];
      page.drawText(encodable(font, t.text), { x: (t.x - p.x) * sx, y: p.ph - (t.y - p.y) * sy, size, font, color: rgb(r, g, b) });
    }
  }
  return out.save();
}
