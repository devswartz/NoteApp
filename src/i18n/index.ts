// The string catalog (docs/i18n.md, docs/design/i18n.md). New user-facing text goes through t(): add the key and its English text to
// en.json, use t('area.key', { vars }) in the component, and run `npm run i18n` (scripts/i18n.mjs) before committing.
// Values are ICU MessageFormat (shared/messages.ts): `{name}` placeholders and `{count, plural, one {# page} other {# pages}}`.
// Other languages are en.json's siblings (es.json, …), registered in `catalogs` and listed in shared/locales.ts.
import en from './en.json';
import { createTranslator, type MessageVars } from '../../shared/messages.ts';
import { PSEUDO_LOCALE, resolveLocale, type LocalePreference } from '../../shared/locales.ts';

export type MessageKey = keyof typeof en;

const catalogs: Record<string, Partial<Record<MessageKey, string>>> = { en };
const translate = createTranslator(catalogs as Record<string, Record<string, string>>);
let locale = 'en';
const listeners = new Set<() => void>();

/** The language strings come from; unknown languages and missing keys fall back to English. `en-XA` is the pseudo-language. */
export function setLocale(next: string) {
  const resolved = catalogs[next] || next === PSEUDO_LOCALE ? next : 'en';
  if (resolved === locale) return;
  locale = resolved;
  if (typeof document !== 'undefined') document.documentElement.lang = resolved === PSEUDO_LOCALE ? 'en' : resolved;
  for (const l of listeners) l();
}

export function getLocale() {
  return locale;
}

/** Subscribe to language changes (for `useSyncExternalStore`). */
export function onLocaleChange(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Pick the language for this device: `?locale=en-XA` (pseudo-locale, remembered for the tab), else the signed-in
 * user's saved choice, else the browser's languages, else English.
 */
export function applyLocale(preference: LocalePreference) {
  let forced: string | null = null;
  if (typeof window !== 'undefined') {
    const q = new URLSearchParams(window.location.search).get('locale');
    if (q === PSEUDO_LOCALE) forced = q;
  }
  const device = typeof navigator !== 'undefined' ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : [];
  setLocale(forced ?? resolveLocale(preference, device.filter(Boolean), Object.keys(catalogs)));
}

/** The catalog text for `key`, with ICU placeholders and plurals filled in from `vars`. */
export function t(key: MessageKey, vars?: MessageVars): string {
  return translate(locale, key, vars);
}
