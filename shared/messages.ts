// The message format shared by the web app and the server (docs/design/i18n.md, phase P0).
//
// Catalogue files are flat JSON, `"area.thing": "ICU MessageFormat text"`. Plain `{name}` placeholders keep working;
// plurals and selects use ICU: `{count, plural, one {# page} other {# pages}}`. A literal apostrophe before `{` or `}`
// must be doubled (`''`), as in any ICU message.
import { IntlMessageFormat } from 'intl-messageformat';
import { PSEUDO_LOCALE } from './locales.ts';

export type MessageVars = Record<string, string | number | boolean | Date | null | undefined>;
export type Catalog = Record<string, string>;

const cache = new Map<string, IntlMessageFormat>();

function compile(text: string, locale: string): IntlMessageFormat {
  const k = `${locale}\u0000${text}`;
  let f = cache.get(k);
  if (!f) {
    f = new IntlMessageFormat(text, locale);
    cache.set(k, f);
  }
  return f;
}

/** `text` formatted for `locale` with `vars`. A message that fails to parse or format is returned as written (never throws). */
export function formatMessage(text: string, locale: string, vars?: MessageVars): string {
  // Fast path: no placeholders and no ICU syntax.
  if (!/[{}']/.test(text)) return text;
  try {
    const out = compile(text, locale === PSEUDO_LOCALE ? 'en' : locale).format(vars ?? {});
    return typeof out === 'string' ? out : String(out);
  } catch {
    return text;
  }
}

/** Names of the variables a message uses (`{name}`, `{count, plural, …}`), for checking translations against English. */
export function messageVariables(text: string): string[] {
  const found = new Set<string>();
  const walk = (nodes: unknown[]) => {
    for (const n of nodes as Array<{ type: number; value?: string; children?: unknown[]; options?: Record<string, { value: unknown[] }> }>) {
      // IntlMessageFormat AST types: 0 literal, 1 argument, 2 number, 3 date, 4 time, 5 select, 6 plural, 7 pound, 8 tag
      if (n.type === 0 || n.type === 7) continue;
      if (n.value) found.add(n.value);
      if (n.options) for (const o of Object.values(n.options)) walk(o.value);
      if (n.children) walk(n.children);
    }
  };
  walk(new IntlMessageFormat(text, 'en').getAst() as unknown[]);
  return [...found].sort();
}

// ── Pseudo-localisation: `Settings` → `⟦Šéééttííííngs⟧` ──
const ACCENTS: Record<string, string> = {
  a: 'á', b: 'ƀ', c: 'ç', d: 'ð', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'í', j: 'ĵ', k: 'ķ', l: 'ļ', m: 'ɱ', n: 'ñ', o: 'ó', p: 'þ',
  q: 'ǫ', r: 'ŕ', s: 'š', t: 'ţ', u: 'ú', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž',
  A: 'Á', B: 'Ɓ', C: 'Ç', D: 'Ð', E: 'É', F: 'Ƒ', G: 'Ĝ', H: 'Ĥ', I: 'Í', J: 'Ĵ', K: 'Ķ', L: 'Ļ', M: 'Ṁ', N: 'Ñ', O: 'Ó', P: 'Þ',
  Q: 'Ǫ', R: 'Ŕ', S: 'Š', T: 'Ţ', U: 'Ú', V: 'Ṽ', W: 'Ŵ', X: 'Ẋ', Y: 'Ý', Z: 'Ž',
};

/** Accent the letters, stretch vowels so the text is ≈35 % longer, and wrap it in ⟦…⟧ so un-wrapped text stands out. */
export function pseudoLocalise(text: string): string {
  const out = [...text].map((ch) => {
    const a = ACCENTS[ch];
    if (!a) return ch;
    return /[aeiouAEIOU]/.test(ch) ? a + a : a;
  });
  return `⟦${out.join('')}⟧`;
}

/**
 * A translator over per-language catalogues. Lookup order: the language, English, then the key itself. In the pseudo
 * language the English text is formatted first, then pseudo-localised.
 */
export function createTranslator(catalogs: Record<string, Catalog>, fallback = 'en') {
  return function translate(locale: string, key: string, vars?: MessageVars): string {
    const pseudo = locale === PSEUDO_LOCALE;
    const text = (pseudo ? undefined : catalogs[locale]?.[key]) ?? catalogs[fallback]?.[key] ?? key;
    const out = formatMessage(text, pseudo ? fallback : catalogs[locale]?.[key] !== undefined ? locale : fallback, vars);
    return pseudo ? pseudoLocalise(out) : out;
  };
}
