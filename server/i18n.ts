// Server-side text that reaches people: emails, push notifications, reminders (docs/design/i18n.md, phase P0).
// Same format as the web catalogue (shared/messages.ts); the catalogue is server/i18n/<locale>.json. It is merged
// with the web one into a single catalogue in phase P2. MCP tool descriptions stay English on purpose (the model reads them).
import fs from 'node:fs';
import type { Request } from 'express';
import { createTranslator, type Catalog, type MessageVars } from '../shared/messages.ts';
import { LOCALES, parseAcceptLanguage, resolveLocale, type LocalePreference } from '../shared/locales.ts';

const DIR = new URL('./i18n/', import.meta.url);

function load(locale: string): Catalog | undefined {
  try {
    return JSON.parse(fs.readFileSync(new URL(`${locale}.json`, DIR), 'utf8')) as Catalog;
  } catch {
    return undefined;
  }
}

const catalogs: Record<string, Catalog> = {};
for (const l of LOCALES) {
  const c = load(l);
  if (c) catalogs[l] = c;
}
const translate = createTranslator(catalogs);

/** Text for `key` in `locale` (English where the language or key is missing). */
export function tFor(locale: string | null | undefined, key: string, vars?: MessageVars): string {
  return translate(locale && catalogs[locale] ? locale : 'en', key, vars);
}

/** The language for a request that has no signed-in user (or whose user follows the system): from `Accept-Language`. */
export function requestLocale(req: Pick<Request, 'headers'>, preference?: LocalePreference): string {
  return resolveLocale(preference, parseAcceptLanguage(req.headers['accept-language']));
}

/** Catalogue keys, for tests. */
export function serverCatalogKeys(locale = 'en'): string[] {
  return Object.keys(catalogs[locale] ?? {});
}
