#!/usr/bin/env node
// Regenerates public/fonts/pdf/ — the Noto font slices the PDF export embeds for text outside WinAnsi
// (src/printout/pdfFonts.ts, docs/design/pdf-printout.md "Fonts"). Run by hand when updating the fonts:
//
//   node scripts/pdf-fonts.mjs
//
// The fonts come from the Fontsource packages (Noto, SIL Open Font Licence 1.1), downloaded with `npm pack` into a
// temporary folder: they are NOT dependencies of the app. Fontsource cuts each script into unicode-range slices; only
// the slices a document's characters fall in are fetched (and subset again when embedded), so the web app downloads
// a few tens of KB for a page of Japanese rather than the whole font. The result (woff files, the manifest listing
// each slice's code point ranges, and the licence) is committed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public/fonts/pdf');

/** family key -> source. Order is the fallback order the exporter tries (src/printout/pdfFonts.ts). */
const FAMILIES = [
  // Latin extended, Cyrillic, Greek, Vietnamese: the four Latin styles (bold and italic keep working).
  { key: 'sans', pkg: '@fontsource/noto-sans', version: '5.3.1', prefix: 'noto-sans', subsets: ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext', 'greek', 'greek-ext', 'vietnamese'], styles: { regular: '400', bold: '700', italic: '400-italic', boldItalic: '700-italic' } },
  { key: 'symbols', pkg: '@fontsource/noto-sans-symbols', version: '5.3.1', prefix: 'noto-sans-symbols', styles: { regular: '400' } },
  { key: 'symbols2', pkg: '@fontsource/noto-sans-symbols-2', version: '5.3.1', prefix: 'noto-sans-symbols-2', styles: { regular: '400' } },
  { key: 'math', pkg: '@fontsource/noto-sans-math', version: '5.3.1', prefix: 'noto-sans-math', styles: { regular: '400' } },
  // Japanese kana and the CJK ideographs (shared with Chinese); regular only.
  { key: 'cjk', pkg: '@fontsource/noto-sans-jp', version: '5.3.2', prefix: 'noto-sans-jp', styles: { regular: '400' } },
  // Monochrome emoji outlines (an emoji font with colour glyphs is bitmap/COLR, which PDF can't subset).
  { key: 'emoji', pkg: '@fontsource/noto-emoji', version: '5.3.3', prefix: 'noto-emoji', styles: { regular: '400' } },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-fonts-'));
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const manifest = { families: {} };
let licence = '';

/** "U+25ee8,U+26ff6-26ff8" -> merged [[lo, hi], ...]. */
function parseRanges(s) {
  const r = s.split(',').map((p) => {
    const [a, b] = p.trim().replace(/^U\+/i, '').split('-');
    return [parseInt(a, 16), parseInt(b ?? a, 16)];
  });
  r.sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [lo, hi] of r) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

for (const fam of FAMILIES) {
  const dir = path.join(tmp, fam.key);
  fs.mkdirSync(dir);
  execFileSync('npm', ['pack', `${fam.pkg}@${fam.version}`, '--silent'], { cwd: dir, shell: process.platform === 'win32' });
  const tgz = fs.readdirSync(dir).find((f) => f.endsWith('.tgz'));
  execFileSync('tar', ['xzf', tgz], { cwd: dir });
  const pkgDir = path.join(dir, 'package');
  if (!licence) licence = fs.readFileSync(path.join(pkgDir, 'LICENSE'), 'utf8');
  manifest.families[fam.key] = {};
  for (const [style, css] of Object.entries(fam.styles)) {
    const sheet = fs.readFileSync(path.join(pkgDir, `${css}.css`), 'utf8');
    const slices = [];
    for (const m of sheet.matchAll(/@font-face\s*\{[^}]*?url\(\.\/files\/([^)]+?\.woff2)\)[^}]*?unicode-range:\s*([^;]+);/g)) {
      const file = m[1].replace(/.woff2$/, '.woff'); // woff, not woff2: fontkit's subsetter can't read woff2 composite glyphs
      if (fam.subsets && !fam.subsets.some((s) => m[1] === `${fam.prefix}-${s}-${css}-normal.woff2` || m[1] === `${fam.prefix}-${s}-${css.replace('-italic', '')}-italic.woff2`)) continue;
      fs.copyFileSync(path.join(pkgDir, 'files', file), path.join(OUT, file));
      slices.push({ file, ranges: parseRanges(m[2]).map(([lo, hi]) => (lo === hi ? lo.toString(16) : `${lo.toString(16)}-${hi.toString(16)}`)).join(',') });
    }
    if (!slices.length) throw new Error(`no slices for ${fam.key} ${style}`);
    manifest.families[fam.key][style] = slices;
  }
}
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest) + '\n');
fs.writeFileSync(
  path.join(OUT, 'LICENSE.txt'),
  `Noto fonts (Copyright The Noto Project Authors), from the Fontsource packages, used by the PDF export.\nLicensed under the SIL Open Font License, Version 1.1:\n\n${licence}`,
);
fs.rmSync(tmp, { recursive: true, force: true });
const files = fs.readdirSync(OUT).filter((f) => f.endsWith('.woff'));
console.log(`${files.length} font files, ${(files.reduce((n, f) => n + fs.statSync(path.join(OUT, f)).size, 0) / 1e6).toFixed(1)} MB in ${OUT}`);
