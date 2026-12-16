// PDF printouts (docs/design/pdf-printout.md): the page-doc helpers (shared/printout.ts) and the
// flattened export (src/printout/exportPdf.ts): original pages kept at their size, ink and text on top.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildPrintoutPdf, type ExportPage, type ExportText } from '../src/printout/exportPdf.ts';
import type { FontManifest, PdfFontSource } from '../src/printout/pdfFonts.ts';
import {
  PRINTOUTS_KEY,
  PX_PER_PT,
  addPrintoutPages,
  dropInvalidPrintouts,
  layoutPrintout,
  movePrintoutSet,
  printoutSets,
  readPrintouts,
  removePrintoutSet,
  rewritePrintoutUrls,
  setPrintoutLocked,
} from '../shared/printout.ts';
import { replacePageContent } from '../shared/pageDoc.ts';

const FILE = '/uploads/0123456789abcdef0123456789abcdef.pdf';
const png = (n: number) => `/uploads/${String(n).padStart(32, 'a')}.png`;

/** A two-page PDF: Letter portrait, then A4 stored with /Rotate 90 (shown landscape). */
async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]);
  p1.drawText('Original page one', { x: 72, y: 700, size: 14, font });
  const p2 = doc.addPage([595, 842]);
  p2.drawText('Original page two', { x: 72, y: 700, size: 14, font });
  p2.setRotation(degrees(90));
  return doc.save();
}

async function pdfText(bytes: Uint8Array): Promise<{ text: string[]; sizes: [number, number][] }> {
  const pdf = await getDocument({ data: bytes.slice(), isEvalSupported: false, useSystemFonts: false, verbosity: 0 } as Parameters<typeof getDocument>[0]).promise;
  const text: string[] = [];
  const sizes: [number, number][] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    sizes.push([Math.round(vp.width), Math.round(vp.height)]);
    const c = await page.getTextContent();
    text.push(c.items.map((it) => ('str' in it ? it.str : '')).join(' '));
  }
  await pdf.destroy();
  return { text, sizes };
}

test('printout pages are stored, read back, grouped, locked, moved and removed', () => {
  const doc = new Y.Doc();
  const rects = layoutPrintout([{ pw: 612, ph: 792 }, { pw: 842, ph: 595 }], 0, 100);
  assert.equal(rects[0]!.w, Math.round(612 * PX_PER_PT));
  assert.ok(rects[1]!.y > rects[0]!.y + rects[0]!.h, 'pages stack downwards');
  let n = 0;
  addPrintoutPages(
    doc,
    rects.map((r, i) => ({ set: 's1', file: FILE, name: 'form.pdf', page: i + 1, pages: 2, src: png(i), ...r, pw: i ? 842 : 612, ph: i ? 595 : 792, locked: true })),
    () => `p${n++}`,
  );
  const pages = readPrintouts(doc);
  assert.equal(pages.length, 2);
  assert.ok(pages.every((p) => p.locked));
  assert.equal(printoutSets(pages).length, 1);
  setPrintoutLocked(doc, 's1', false);
  assert.ok(readPrintouts(doc).every((p) => !p.locked));
  movePrintoutSet(doc, 's1', new Map(pages.map((p) => [p.id, p])), 40, 10);
  assert.deepEqual(
    readPrintouts(doc).map((p) => [p.x, p.y]),
    pages.map((p) => [p.x + 40, p.y + 10]),
  );
  // A version restore brings printouts back.
  const copy = new Y.Doc();
  replacePageContent(copy, doc, 'canvas', () => 'b');
  assert.equal(readPrintouts(copy).length, 2);
  // A workspace import gives uploads new ids: printouts follow, like image links.
  rewritePrintoutUrls(doc, (u) => (u === FILE ? '/uploads/ffffffffffffffffffffffffffffffff.pdf' : u));
  assert.ok(readPrintouts(doc).every((p) => p.file === '/uploads/ffffffffffffffffffffffffffffffff.pdf'));
  removePrintoutSet(doc, 's1');
  assert.equal(readPrintouts(doc).length, 0);
});

test('entries that are not upload paths are refused and dropped', () => {
  const doc = new Y.Doc();
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries({ set: 's', file: FILE, src: 'https://evil.example/pixel.png', page: 1, x: 0, y: 0, w: 10, h: 10 })) m.set(k, v);
  doc.getMap(PRINTOUTS_KEY).set('bad', m);
  assert.equal(readPrintouts(doc).length, 0);
  assert.equal(dropInvalidPrintouts(doc), 1);
  assert.equal(doc.getMap(PRINTOUTS_KEY).size, 0);
});

test('export: original pages at their size, with ink and text flattened on the right page', async () => {
  const original = await samplePdf();
  const rects = layoutPrintout([{ pw: 612, ph: 792 }, { pw: 842, ph: 595 }], 0, 0);
  const pages: ExportPage[] = rects.map((r, i) => ({ ...r, pw: i ? 842 : 612, ph: i ? 595 : 792, file: FILE, page: i + 1 }));
  const p2 = rects[1]!;
  const out = await buildPrintoutPdf({
    pages,
    originals: new Map([[FILE, original]]),
    title: 'Signed form',
    // A signature scribble on page 2 only.
    ink: [{ d: `M ${p2.x + 100} ${p2.y + 300} L ${p2.x + 300} ${p2.y + 320} L ${p2.x + 300} ${p2.y + 324} Z`, r: 0.1, g: 0.1, b: 0.4, opacity: 1, minX: p2.x + 100, minY: p2.y + 300, maxX: p2.x + 300, maxY: p2.y + 324 }],
    text: [
      { x: 120, y: 200, size: 15, text: 'Jane Q. Example' },
      { x: p2.x + 80, y: p2.y + 400, size: 15, text: 'Signed – 8 Dec 2026 ✓', bold: true },
    ],
  });
  const res = await PDFDocument.load(out);
  assert.equal(res.getPageCount(), 2);
  assert.equal(res.getTitle(), 'Signed form');
  const { text, sizes } = await pdfText(out);
  assert.deepEqual(sizes, [
    [612, 792],
    [842, 595],
  ]);
  assert.match(text[0]!, /Original page one/);
  assert.match(text[0]!, /Jane Q\. Example/);
  assert.doesNotMatch(text[0]!, /Signed/);
  assert.match(text[1]!, /Original page two/);
  // Characters the standard font can't draw become "?" instead of failing the export.
  assert.match(text[1]!, /Signed – 8 Dec 2026 \?/);
});

test('export falls back to the rendered image when the original cannot be read', async () => {
  // 1×1 white PNG.
  const img = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64'));
  const out = await buildPrintoutPdf({
    pages: [{ x: 0, y: 0, w: 816, h: 1056, pw: 612, ph: 792, file: FILE, page: 1, image: { bytes: img, type: 'png' } }],
    originals: new Map([[FILE, new TextEncoder().encode('not a pdf')]]),
    ink: [],
    text: [{ x: 50, y: 50, size: 15, text: 'Over a scan' }],
  });
  const { text, sizes } = await pdfText(out);
  assert.deepEqual(sizes, [[612, 792]]);
  assert.match(text[0]!, /Over a scan/);
});

/** The committed Noto slices (public/fonts/pdf), read from disk as the browser reads them over HTTP. */
const FONT_DIR = fileURLToPath(new URL('../public/fonts/pdf/', import.meta.url));
const fontSource: PdfFontSource = {
  manifest: async () => JSON.parse(await readFile(`${FONT_DIR}manifest.json`, 'utf8')) as FontManifest,
  load: async (file) => new Uint8Array(await readFile(`${FONT_DIR}${file}`)),
};

const noSpace = (s: string) => s.replace(/\s+/g, '');
const exportText = async (text: ExportText[], fonts?: PdfFontSource) =>
  buildPrintoutPdf({
    pages: [{ x: 0, y: 0, w: 816, h: 1056, pw: 612, ph: 792, file: FILE, page: 1 }],
    originals: new Map(),
    ink: [],
    text,
    fonts,
  });

test('export embeds Noto fonts: accents, Greek, Cyrillic, CJK and emoji come out as text, not "?"', async () => {
  const sample = 'café ñ ł Ω Ж 日本語 😀';
  const out = await exportText([{ x: 50, y: 100, size: 15, text: sample }], fontSource);
  const { text } = await pdfText(out);
  assert.doesNotMatch(text[0]!, /\?/);
  // (pdf.js may put a space where the font changes, so compare without spaces.)
  assert.equal(noSpace(text[0]!), noSpace(sample));
  // Subset: the PDF carries only the glyphs it uses, not the fonts (the Japanese slices alone are ~35 KB each).
  assert.ok(out.length < 250_000, `PDF is ${out.length} bytes`);
  // Without a font source the same text still exports, with "?" for what Helvetica lacks.
  const plain = await pdfText(await exportText([{ x: 50, y: 100, size: 15, text: sample }]));
  assert.match(plain.text[0]!, /^café ñ \? \? \? \?\?\? \?$/);
});

test('export: plain Latin-1 text stays in Helvetica and fetches no fonts', async () => {
  let fetched = 0;
  const counting: PdfFontSource = { manifest: async () => (fetched++, fontSource.manifest()), load: async (f) => (fetched++, fontSource.load(f)) };
  const out = await exportText([{ x: 50, y: 100, size: 15, text: 'Café déjà vu – “quoted” £5' }], counting);
  assert.equal(fetched, 0);
  assert.match((await pdfText(out)).text[0]!, /Café déjà vu – “quoted” £5/);
});

test('export: bold and italic keep working outside Latin-1 (Cyrillic, Greek, Latin extended)', async () => {
  const out = await exportText(
    [
      { x: 50, y: 100, size: 15, text: 'Привет мир', bold: true },
      { x: 50, y: 140, size: 15, text: 'Γειά σου Κόσμε', italic: true },
      { x: 50, y: 180, size: 15, text: 'Łódź żółć', bold: true, italic: true },
    ],
    fontSource,
  );
  const { text } = await pdfText(out);
  assert.doesNotMatch(text[0]!, /\?/);
  assert.equal(noSpace(text[0]!), noSpace('Привет мир Γειά σου Κόσμε Łódź żółć'));
  // The four Noto Sans cuts are separate fonts in the PDF.
  const doc = await PDFDocument.load(out);
  const names = new Set<string>();
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const m = /NotoSans[A-Za-z-]*/.exec(String((obj as { toString?: () => string }).toString?.() ?? ''));
    if (m) names.add(m[0].replace(/^.*\+/, ''));
  }
  assert.ok(names.size >= 3, `font names: ${[...names]}`);
});
