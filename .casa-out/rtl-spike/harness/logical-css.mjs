// RTL spike codemod: physical CSS (left/right) → logical properties (inline-start/end).
// Identical rendering left to right; mirrors under dir="rtl". Usage:
//   node .casa-out/rtl-spike/harness/logical-css.mjs [--write] <file.css>...
// Prints, per file, what it converted and what it left for a person (it never guesses those):
//   - rules with a transform (translateX(-50%) centring would point the wrong way once mirrored),
//   - 4-value margin/padding/inset shorthands whose left and right differ,
//   - background-position / gradients "to right" / box-shadow x offsets (direction-dependent art).
import { readFileSync, writeFileSync } from 'node:fs';

const write = process.argv.includes('--write');
const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const DECL = [
  [/(^|[\s;{])margin-left(\s*:)/g, '$1margin-inline-start$2'],
  [/(^|[\s;{])margin-right(\s*:)/g, '$1margin-inline-end$2'],
  [/(^|[\s;{])padding-left(\s*:)/g, '$1padding-inline-start$2'],
  [/(^|[\s;{])padding-right(\s*:)/g, '$1padding-inline-end$2'],
  [/(^|[\s;{])border-left(-width|-color|-style)?(\s*:)/g, '$1border-inline-start$2$3'],
  [/(^|[\s;{])border-right(-width|-color|-style)?(\s*:)/g, '$1border-inline-end$2$3'],
  [/(^|[\s;{])border-top-left-radius(\s*:)/g, '$1border-start-start-radius$2'],
  [/(^|[\s;{])border-top-right-radius(\s*:)/g, '$1border-start-end-radius$2'],
  [/(^|[\s;{])border-bottom-left-radius(\s*:)/g, '$1border-end-start-radius$2'],
  [/(^|[\s;{])border-bottom-right-radius(\s*:)/g, '$1border-end-end-radius$2'],
  [/(^|[\s;{])text-align(\s*:\s*)left\b/g, '$1text-align$2start'],
  [/(^|[\s;{])text-align(\s*:\s*)right\b/g, '$1text-align$2end'],
  [/(^|[\s;{])float(\s*:\s*)left\b/g, '$1float$2inline-start'],
  [/(^|[\s;{])float(\s*:\s*)right\b/g, '$1float$2inline-end'],
];
const POS = [
  [/(^|[\s;{])left(\s*:)/g, '$1inset-inline-start$2'],
  [/(^|[\s;{])right(\s*:)/g, '$1inset-inline-end$2'],
];
const count = (s, re) => (s.match(new RegExp(re.source, 'g')) ?? []).length;
let total = { converted: 0, skippedTransform: 0, shorthand: 0, art: 0 };

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const stats = { converted: 0, skippedTransform: 0, shorthand: 0, art: 0 };
  // Innermost blocks only (no nested braces): one rule's declarations.
  const out = src.replace(/\{[^{}]*\}/g, (block) => {
    let b = block;
    for (const [re, to] of DECL) {
      stats.converted += count(b, re);
      b = b.replace(re, to);
    }
    const transformed = /transform\s*:|translate\s*:|translateX|scaleX/.test(b);
    for (const [re, to] of POS) {
      if (transformed) stats.skippedTransform += count(b, re);
      else {
        stats.converted += count(b, re);
        b = b.replace(re, to);
      }
    }
    for (const m of b.matchAll(/(?:^|[\s;{])(?:margin|padding|inset)\s*:\s*([^;}]+)/g)) {
      const v = m[1].trim().split(/\s+(?![^(]*\))/);
      if (v.length === 4 && v[1] !== v[3]) stats.shorthand++;
    }
    stats.art += count(b, /background-position[^;]*(left|right)|to (left|right)|box-shadow\s*:\s*-?[1-9]/);
    return b;
  });
  for (const k of Object.keys(total)) total[k] += stats[k];
  console.log(`${file}: converted ${stats.converted}, left for a person: ${stats.skippedTransform} left/right next to a transform, ${stats.shorthand} asymmetric 4-value shorthands, ${stats.art} direction-dependent backgrounds/shadows`);
  if (write && out !== src) writeFileSync(file, out);
}
console.log('TOTAL', JSON.stringify(total));
