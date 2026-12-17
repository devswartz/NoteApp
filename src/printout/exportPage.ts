// Export → PDF on a page with printouts (docs/design/pdf-printout.md, "Export"): gathers the
// printed pages, their original PDFs, the ink and the text boxes' text where it sits on screen,
// and hands them to buildPrintoutPdf (exportPdf.ts). Loaded on first use.
import * as Y from 'yjs';
import { fileUrl } from '../api.ts';
import { readPrintouts, type PrintoutPage } from '../../shared/printout.ts';
import { boxField, boxGeoms, fragmentIsEmpty, pageInk } from '../../shared/pageDoc.ts';
import { TOOL, loadInk } from '../ink/engine.ts';
import { canvasView, toPage } from '../editor/canvasGeom.ts';
import type { FontManifest, PdfFontSource } from './pdfFonts.ts';
import { buildPrintoutPdf, type ExportInk, type ExportPage, type ExportText } from './exportPdf.ts';

async function fetchBytes(path: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(fileUrl(path));
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** The Noto font slices the export embeds for text Helvetica can't draw: the app's own static files, fetched as needed. */
const FONT_DIR = `${import.meta.env.BASE_URL}fonts/pdf/`;
const fontSource: PdfFontSource = {
  async manifest() {
    try {
      const res = await fetch(`${FONT_DIR}manifest.json`);
      return res.ok ? ((await res.json()) as FontManifest) : null;
    } catch {
      return null;
    }
  },
  async load(file) {
    try {
      const res = await fetch(FONT_DIR + file);
      return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    } catch {
      return null;
    }
  },
};

/** The ink as filled outlines (stored colours, highlighters under pens). */
async function inkOutlines(doc: Y.Doc): Promise<ExportInk[]> {
  const strokes = pageInk(doc);
  if (!strokes.length) return [];
  const engine = await loadInk();
  const items = strokes
    .map((s) => ({ data: s.data, info: engine.info(s.data) }))
    .filter((s): s is typeof s & { info: NonNullable<typeof s.info> } => !!s.info && s.info.count > 0 && engine.valid(s.data))
    .sort((a, b) => (a.info.tool === TOOL.highlighter ? 0 : 1) - (b.info.tool === TOOL.highlighter ? 0 : 1) || (a.info.z < b.info.z ? -1 : a.info.z > b.info.z ? 1 : 0));
  return items.flatMap(({ data, info }) => {
    const d = engine.svg(data);
    if (!d) return [];
    const c = info.color;
    return [{ d, r: ((c >>> 24) & 255) / 255, g: ((c >>> 16) & 255) / 255, b: ((c >>> 8) & 255) / 255, opacity: (c & 255) / 255, ...info.bounds }];
  });
}

const rgbOf = (css: string): [number, number, number] | null => {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?/.exec(css);
  if (!m) return null;
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
  return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255];
};

/**
 * Text as laid out on screen: one run per line, placed where the browser drew it, so wrapping,
 * lists, headings and line spacing match what the person sees. Only boxes over a printed page.
 */
function screenText(surface: HTMLElement, pages: PrintoutPage[]): { runs: ExportText[]; done: Set<string> } {
  const view = canvasView(surface.getBoundingClientRect());
  const runs: ExportText[] = [];
  const done = new Set<string>();
  const range = document.createRange();
  for (const box of surface.querySelectorAll<HTMLElement>('.canvas-box[data-box-id]')) {
    const pm = box.querySelector<HTMLElement>('.ProseMirror');
    const id = box.dataset.boxId!;
    if (!pm) continue; // not mounted yet: laid out from the doc instead
    done.add(id);
    const br = box.getBoundingClientRect();
    const a = toPage(view, br.left, br.top);
    if (!pages.some((p) => a.x < p.x + p.w && a.x + br.width > p.x && a.y < p.y + p.h && a.y + br.height > p.y)) continue;
    const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => ((n.parentElement?.closest('[aria-hidden="true"], .ProseMirror-widget, .collaboration-cursor__caret, .collaboration-carets__caret') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)),
    });
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const text = node.data;
      if (!text.trim()) continue;
      const cs = getComputedStyle(node.parentElement!);
      const color = rgbOf(cs.color);
      if (!color || cs.visibility === 'hidden') continue;
      const size = parseFloat(cs.fontSize) || 15;
      const bold = (parseInt(cs.fontWeight, 10) || 400) >= 600;
      const italic = cs.fontStyle === 'italic' || cs.fontStyle.startsWith('oblique');
      // Walk the characters: a new run starts at each line (the browser's wrapping is kept).
      let run: ExportText | null = null;
      let lastTop = NaN;
      let lastRight = NaN;
      for (let i = 0, n = 0; i < text.length; i += n) {
        const ch = String.fromCodePoint(text.codePointAt(i)!);
        n = ch.length; // a code point, not a UTF-16 unit: emoji are two
        range.setStart(node, i);
        range.setEnd(node, i + ch.length);
        const r = range.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        const newLine = Math.abs(r.top - lastTop) > size * 0.5 || r.left < lastRight - 1;
        if (/\s/.test(ch)) {
          // Spaces stay in the run (text stays copyable as words); a wrap starts a new run.
          if (run && !newLine) run.text += ' ';
          lastTop = r.top;
          lastRight = r.right;
          continue;
        }
        if (!run || newLine) {
          if (run) run.text = run.text.trimEnd();
          const p = toPage(view, r.left, r.bottom - size * 0.24);
          run = { x: p.x, y: p.y, size, text: '', bold, italic, color };
          runs.push(run);
        }
        run.text += ch;
        lastTop = r.top;
        lastRight = r.right;
      }
    }
  }
  range.detach();
  return { runs, done };
}

/** Plain text of a box's blocks, a line per paragraph (for boxes not on screen). */
function blockLines(frag: Y.XmlFragment): string[] {
  const lines: string[] = [];
  const walk = (n: Y.XmlElement | Y.XmlFragment) => {
    let line = '';
    let hasBlock = false;
    for (const c of n.toArray()) {
      if (c instanceof Y.XmlText) {
        line += (c.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join('');
      } else if (c instanceof Y.XmlElement) {
        hasBlock = true;
        walk(c);
      }
    }
    if (!hasBlock || line) lines.push(line);
  };
  walk(frag);
  return lines.filter((l, i) => l || i > 0);
}

/** Boxes that aren't on screen (stacked phone layout, or not mounted yet): their text in lines from the box's top left. */
function docText(doc: Y.Doc, skip: Set<string>, pages: PrintoutPage[]): ExportText[] {
  const SIZE = 15;
  const LINE = SIZE * 1.6;
  const CHAR = SIZE * 0.5;
  const out: ExportText[] = [];
  for (const b of boxGeoms(doc)) {
    if (skip.has(b.id)) continue;
    const frag = doc.getXmlFragment(boxField(b.id));
    if (fragmentIsEmpty(frag)) continue;
    if (!pages.some((p) => b.x < p.x + p.w && b.x + b.w > p.x && b.y < p.y + p.h && b.y + 40 > p.y)) continue;
    const perLine = Math.max(8, Math.floor((b.w - 22) / CHAR));
    let y = b.y + 7 + SIZE;
    for (const para of blockLines(frag)) {
      const words = para.split(/\s+/);
      let line = '';
      const flush = () => {
        if (line) out.push({ x: b.x + 11, y, size: SIZE, text: line });
        y += LINE;
        line = '';
      };
      for (const w of words) {
        if (line && (line + ' ' + w).length > perLine) flush();
        line = line ? `${line} ${w}` : w;
      }
      flush();
    }
  }
  return out;
}

/** Build the page's flattened PDF. `surface` is the canvas surface when the boxes are placed on screen (null when stacked). */
export async function exportPrintoutPdf(doc: Y.Doc, title: string, surface: HTMLElement | null): Promise<Uint8Array> {
  const printed = readPrintouts(doc);
  if (!printed.length) throw new Error('This page has no PDF printout to export.');
  const files = [...new Set(printed.map((p) => p.file))];
  const originals = new Map<string, Uint8Array>();
  await Promise.all(
    files.map(async (f) => {
      const b = await fetchBytes(f);
      if (b) originals.set(f, b);
    }),
  );
  const pages: ExportPage[] = printed.map((p) => ({
    x: p.x,
    y: p.y,
    w: p.w,
    h: p.h,
    pw: p.pw,
    ph: p.ph,
    file: p.file,
    page: p.page,
    image: async () => {
      const bytes = await fetchBytes(p.src);
      return bytes ? { bytes, type: /\.png$/i.test(p.src) ? ('png' as const) : ('jpg' as const) } : null;
    },
  }));
  const shown = surface ? screenText(surface, printed) : { runs: [], done: new Set<string>() };
  const text = [...shown.runs, ...docText(doc, shown.done, printed)];
  return buildPrintoutPdf({ pages, originals, ink: await inkOutlines(doc), text, title, fonts: fontSource });
}
