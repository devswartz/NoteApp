// Languages and locale negotiation, shared by the web app and the server (docs/design/i18n.md, phase P0).
//
// A "locale" here is a BCP 47 tag. `LOCALES` lists the languages with a catalogue; `negotiateLocale` picks one for a
// request. Only English ships today; a language joins this list when its catalogue is merged (and, while it is
// AI-drafted and unreviewed, in BETA_LOCALES, which the UI labels "beta").

/** Languages the app has a catalogue for. The first is the fallback. */
export const LOCALES = ['en'] as const;
export type Locale = (typeof LOCALES)[number];
export const FALLBACK_LOCALE: Locale = 'en';

/** Languages whose strings are an unreviewed AI draft: the picker says "(beta)". Empty until the first one ships. */
export const BETA_LOCALES: readonly string[] = [];

/** Pseudo-locale for catching hard-coded text and layout overflow: accented, ≈35 % longer, wrapped in ⟦…⟧. Not offered to users. */
export const PSEUDO_LOCALE = 'en-XA';

/** The user-chosen language: a tag from `LOCALES`, or null/absent for "follow the system". */
export type LocalePreference = string | null | undefined;

/** Canonical form of a tag (`pt-br` → `pt-BR`, `en_US` → `en-US`), or null when it is not a well-formed tag. */
export function normaliseTag(tag: string): string | null {
  const t = tag.trim().replace(/_/g, '-');
  if (!t || t.length > 35 || t === '*') return null;
  try {
    return Intl.getCanonicalLocales(t)[0] ?? null;
  } catch {
    return null;
  }
}

/** `Accept-Language` header → tags in the order of their q-values (highest first; q=0 dropped; ties keep header order). */
export function parseAcceptLanguage(header: string | undefined | null): string[] {
  if (!header) return [];
  const parts: { tag: string; q: number; i: number }[] = [];
  header.split(',').forEach((raw, i) => {
    const [tagPart, ...params] = raw.split(';');
    const tag = tagPart.trim();
    if (!tag || tag === '*') return;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([\d.]+)\s*$/i.exec(p);
      if (m) q = Number(m[1]);
    }
    if (!(q > 0) || !Number.isFinite(q)) return;
    parts.push({ tag, q, i });
  });
  return parts.sort((a, b) => b.q - a.q || a.i - b.i).map((p) => p.tag);
}

/**
 * The best supported language for the wanted tags, tried in order: an exact match, then the same language with
 * the region dropped (`de-AT` → `de`), then a supported regional variant of the language (`pt` → `pt-BR`).
 * Falls back to `FALLBACK_LOCALE`.
 */
export function negotiateLocale(wanted: readonly (string | null | undefined)[], supported: readonly string[] = LOCALES): string {
  const have = supported.map((s) => s.toLowerCase());
  for (const raw of wanted) {
    const tag = raw ? normaliseTag(raw) : null;
    if (!tag) continue;
    const lower = tag.toLowerCase();
    const exact = have.indexOf(lower);
    if (exact >= 0) return supported[exact];
    const lang = lower.split('-')[0];
    const base = have.indexOf(lang);
    if (base >= 0) return supported[base];
    const variant = have.findIndex((h) => h.split('-')[0] === lang);
    if (variant >= 0) return supported[variant];
  }
  return supported[0] ?? FALLBACK_LOCALE;
}

/** Is `tag` something a user may store as their language (a supported catalogue language)? */
export function isSupportedLocale(tag: unknown, supported: readonly string[] = LOCALES): tag is string {
  return typeof tag === 'string' && supported.includes(tag);
}

/**
 * The language to use: the user's own choice if it is still supported, else what the device or request asks for,
 * else English. `deviceTags` is `navigator.languages` on the web and `parseAcceptLanguage(header)` on the server.
 */
export function resolveLocale(preference: LocalePreference, deviceTags: readonly string[], supported: readonly string[] = LOCALES): string {
  if (preference && isSupportedLocale(preference, supported)) return preference;
  return negotiateLocale(deviceTags, supported);
}

// ── The other synced display preferences (null = follow the language/region) ──

/** First day of the week: 0 = Sunday … 6 = Saturday, as `Date.getDay()`. */
export type FirstDayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type TimeFormat = '12' | '24';

export function isFirstDayOfWeek(v: unknown): v is FirstDayOfWeek {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 6;
}
export function isTimeFormat(v: unknown): v is TimeFormat {
  return v === '12' || v === '24';
}

/** The locale's own first day of the week (0 = Sunday … 6), via `Intl.Locale#getWeekInfo`; Monday when the runtime can't say. */
export function localeFirstDay(locale: string): FirstDayOfWeek {
  try {
    const l = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const fd = l.getWeekInfo?.().firstDay ?? l.weekInfo?.firstDay; // ISO: 1 = Monday … 7 = Sunday
    if (typeof fd === 'number') return (fd % 7) as FirstDayOfWeek;
  } catch {
    /* fall through */
  }
  return 1;
}

/** Whether the locale uses a 12-hour clock by default. */
export function localeUses12h(locale: string): boolean {
  try {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12 === true;
  } catch {
    return false;
  }
}
