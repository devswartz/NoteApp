import { writeFile, readFile } from 'node:fs/promises';
import { buildPrintoutPdf } from '../src/printout/exportPdf.ts';
const D = new URL('../public/fonts/pdf/', import.meta.url);
const fonts = { manifest: async () => JSON.parse(await readFile(new URL('manifest.json', D), 'utf8')), load: async (f: string) => new Uint8Array(await readFile(new URL(f, D))) };
const lines: [string, boolean, boolean][] = [['café ñ ł Ω Ж 日本語 😀', false, false], ['Привет мир — bold', true, false], ['Γειά σου Κόσμε — italic', false, true], ['Łódź żółć — bold italic', true, true], ['Plain Latin-1 stays Helvetica: Café déjà vu', false, false], ['Math ∑ ∞ ≠ and symbols ✓ ★ → ♥', false, false]];
const out = await buildPrintoutPdf({ pages: [{ x: 0, y: 0, w: 816, h: 1056, pw: 612, ph: 792, file: 'x', page: 1 }], originals: new Map(), ink: [], title: 'Non-Latin export sample', fonts,
  text: lines.map(([text, bold, italic], i) => ({ x: 60, y: 100 + i * 40, size: 20, text, bold, italic })) });
await writeFile(new URL('../.casa-out/non-latin-export-sample.pdf', import.meta.url), out);
console.log(out.length);
