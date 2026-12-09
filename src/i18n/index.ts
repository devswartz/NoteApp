// The string catalog (docs/i18n.md). New user-facing text goes through t(): add the key and its English text to
// en.json, use t('area.key', { vars }) in the component, and run `npm run i18n` (scripts/i18n.mjs) before committing.
// Only English ships today; other languages will be en.json's siblings (es.json, …) picked by `locale`.
import en from './en.json';

export type MessageKey = keyof typeof en;
type Catalog = Record<MessageKey, string>;

const catalogs: Record<string, Partial<Catalog>> = { en };
let locale = 'en';

/** The language strings come from; unknown languages and missing keys fall back to English. */
export function setLocale(next: string) {
  locale = catalogs[next] ? next : 'en';
}

export function getLocale() {
  return locale;
}

/** The catalog text for `key`, with {name} placeholders replaced from `vars`. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const text = catalogs[locale]?.[key] ?? en[key] ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}
