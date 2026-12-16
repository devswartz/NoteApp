// Fonts for the PDF export's text (docs/design/pdf-printout.md, "Fonts"). Text in WinAnsi (Latin-1 plus the usual
// punctuation) is drawn in the standard Helvetica, as before. A run with anything else is drawn character by character
// in Noto: Sans for Latin extended / Cyrillic / Greek / Vietnamese (regular, bold, italic, bold italic), then Symbols,
// Math, Japanese (kana and the CJK ideographs) and monochrome Emoji, whichever has the character first.
//
// The Noto files are woff2 slices by code point range (scripts/pdf-fonts.mjs → public/fonts/pdf/). Only the slices
// the text falls in are fetched, from the app's own static files, and each is subset again when embedded (pdf-lib +
// fontkit), so a PDF carries only the glyphs it uses. Pure (no DOM): the caller supplies how to read a slice.
import fontkit from '@pdf-lib/fontkit';
import { StandardFonts, type PDFDocument, type PDFFont } from 'pdf-lib';

export type FontStyle = 'regular' | 'bold' | 'italic' | 'boldItalic';

interface RawSlice {
  file: string;
  /** Hex code point ranges, "41-5a,61". */
  ranges: string;
}
export interface FontManifest {
  families: Record<string, Partial<Record<FontStyle, RawSlice[]>>>;
}
export interface PdfFontSource {
  /** The slice list; read only when a run needs more than Helvetica. */
  manifest(): Promise<FontManifest | null>;
  /** The bytes of a slice (a file name from the manifest), or null when it can't be read. */
  load(file: string): Promise<Uint8Array | null>;
}

/** The order families are tried in. */
const CHAIN = ['sans', 'symbols', 'symbols2', 'math', 'cjk', 'emoji'];

interface Slice {
  file: string;
  ranges: [number, number][];
}
const parsed = new WeakMap<FontManifest, Map<string, Slice[]>>();
function slicesOf(m: FontManifest, family: string, style: FontStyle): Slice[] {
  let byKey = parsed.get(m);
  if (!byKey) parsed.set(m, (byKey = new Map()));
  const key = `${family}/${style}`;
  let list = byKey.get(key);
  if (!list) {
    list = (m.families[family]?.[style] ?? []).map((s) => ({
      file: s.file,
      ranges: s.ranges.split(',').map((r) => {
        const [lo, hi] = r.split('-');
        return [parseInt(lo!, 16), parseInt(hi ?? lo!, 16)] as [number, number];
      }),
    }));
    byKey.set(key, list);
  }
  return list;
}
const covers = (s: Slice, cp: number) => s.ranges.some(([lo, hi]) => cp >= lo && cp <= hi);

/** Characters that only shape their neighbours (variation selectors, joiners): dropped, not drawn. */
const INVISIBLE = /[​-‍⁠︀-️]/g;

const STANDARD: Record<FontStyle, StandardFonts> = {
  regular: StandardFonts.Helvetica,
  bold: StandardFonts.HelveticaBold,
  italic: StandardFonts.HelveticaOblique,
  boldItalic: StandardFonts.HelveticaBoldOblique,
};

/** A piece of a line in one font. */
export interface TextPiece {
  font: PDFFont;
  text: string;
}

/** Embeds fonts into one PDF as the text needs them. */
export class PdfFonts {
  private standard = new Map<FontStyle, PDFFont>();
  private custom = new Map<string, Promise<PDFFont | null>>();
  private registered = false;
  private manifest?: FontManifest | null;

  constructor(
    private out: PDFDocument,
    private source?: PdfFontSource,
  ) {}

  private async helvetica(style: FontStyle): Promise<PDFFont> {
    let f = this.standard.get(style);
    if (!f) this.standard.set(style, (f = await this.out.embedFont(STANDARD[style])));
    return f;
  }

  private embedSlice(file: string): Promise<PDFFont | null> {
    let p = this.custom.get(file);
    if (!p) {
      p = (async () => {
        const bytes = await this.source!.load(file);
        if (!bytes) return null;
        if (!this.registered) {
          this.out.registerFontkit(fontkit);
          this.registered = true;
        }
        try {
          return await this.out.embedFont(bytes, { subset: true });
        } catch {
          return null; // a damaged slice: its characters fall back to "?"
        }
      })();
      this.custom.set(file, p);
    }
    return p;
  }

  /** The text split into pieces, each in a font that has its characters. Never throws for odd characters: "?" instead. */
  async pieces(text: string, style: FontStyle): Promise<TextPiece[]> {
    const clean = text.normalize('NFC').replace(/[   ]/g, ' ').replace(INVISIBLE, '');
    const helv = await this.helvetica(style);
    const chars = [...clean];
    const winAnsi = new Set(helv.getCharacterSet());
    // The common case (and no font source): Helvetica, with "?" for what it lacks.
    if (!this.source || chars.every((c) => winAnsi.has(c.codePointAt(0)!))) {
      return [{ font: helv, text: chars.map((c) => (winAnsi.has(c.codePointAt(0)!) ? c : '?')).join('') }];
    }
    if (this.manifest === undefined) this.manifest = await this.source.manifest();
    const out: TextPiece[] = [];
    for (const ch of chars) {
      const font = (await this.fontFor(ch.codePointAt(0)!, style)) ?? helv;
      const text = font === helv && !winAnsi.has(ch.codePointAt(0)!) ? '?' : ch;
      const last = out[out.length - 1];
      if (last && last.font === font) last.text += text;
      else out.push({ font, text });
    }
    return out;
  }

  private sets = new WeakMap<PDFFont, Set<number>>();
  private has(font: PDFFont, cp: number): boolean {
    let set = this.sets.get(font);
    if (!set) this.sets.set(font, (set = new Set(font.getCharacterSet())));
    return set.has(cp);
  }

  private async fontFor(cp: number, style: FontStyle): Promise<PDFFont | null> {
    const m = this.manifest;
    if (!m) return null;
    for (const family of CHAIN) {
      // A family without this style (only Sans has bold/italic) is used in its regular cut.
      const use = m.families[family]?.[style] ? style : 'regular';
      const slice = slicesOf(m, family, use).find((s) => covers(s, cp));
      if (!slice) continue;
      const font = await this.embedSlice(slice.file);
      // A slice can list a code point its font lacks (the ranges are Fontsource's): try the next family then.
      if (font && this.has(font, cp)) return font;
    }
    return null;
  }
}
