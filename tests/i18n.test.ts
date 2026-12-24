// i18n phase P0 (docs/design/i18n.md): locale negotiation, ICU messages, pseudo-locale, the catalogue lint, the
// account's language preference and the server's translated text.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp } from './helpers/app.ts';
import en from '../src/i18n/en.json' with { type: 'json' };
import serverEn from '../server/i18n/en.json' with { type: 'json' };
import { isFirstDayOfWeek, isTimeFormat, localeFirstDay, localeUses12h, negotiateLocale, normaliseTag, parseAcceptLanguage, resolveLocale } from '../shared/locales.ts';
import { createTranslator, formatMessage, messageVariables, pseudoLocalise } from '../shared/messages.ts';
// @ts-expect-error: plain .mjs build script without types
import { catalogueProblems, hardCodedCode } from '../scripts/i18n.mjs';
import { t, setLocale, getLocale } from '../src/i18n/index.ts';
import { requestLocale, tFor } from '../server/i18n.ts';

test('Accept-Language is sorted by q and ignores q=0 and *', () => {
  assert.deepEqual(parseAcceptLanguage('de;q=0.5, en-GB, fr;q=0.8, *;q=0.1, es;q=0'), ['en-GB', 'fr', 'de']);
  assert.deepEqual(parseAcceptLanguage(undefined), []);
});

test('negotiation: exact, then language, then a regional variant, then the first supported', () => {
  const supported = ['en', 'de', 'pt-BR'];
  assert.equal(negotiateLocale(['de-AT'], supported), 'de');
  assert.equal(negotiateLocale(['pt'], supported), 'pt-BR');
  assert.equal(negotiateLocale(['pt-br'], supported), 'pt-BR');
  assert.equal(negotiateLocale(['ja', 'de'], supported), 'de');
  assert.equal(negotiateLocale(['ja', 'x_y_z!'], supported), 'en');
  assert.equal(negotiateLocale([], supported), 'en');
});

test('a saved choice wins over the device, but only while it is still supported', () => {
  const supported = ['en', 'de'];
  assert.equal(resolveLocale('de', ['en'], supported), 'de');
  assert.equal(resolveLocale(null, ['de-CH'], supported), 'de');
  assert.equal(resolveLocale('xx', ['de'], supported), 'de');
});

test('tags are canonicalised; junk is refused', () => {
  assert.equal(normaliseTag('en_us'), 'en-US');
  assert.equal(normaliseTag('not a tag'), null);
  assert.equal(normaliseTag('*'), null);
});

test('display preference values are validated', () => {
  assert.ok(isFirstDayOfWeek(0) && isFirstDayOfWeek(6) && !isFirstDayOfWeek(7) && !isFirstDayOfWeek('1'));
  assert.ok(isTimeFormat('12') && isTimeFormat('24') && !isTimeFormat(12));
  assert.equal(localeFirstDay('en-US'), 0);
  assert.equal(localeFirstDay('de'), 1);
  assert.equal(localeUses12h('en-US'), true);
  assert.equal(localeUses12h('de'), false);
});

test('ICU plurals, selects and placeholders', () => {
  const m = '{count, plural, one {# page} other {# pages}}';
  assert.equal(formatMessage(m, 'en', { count: 1 }), '1 page');
  assert.equal(formatMessage(m, 'en', { count: 3 }), '3 pages');
  const ru = '{n, plural, one {# страница} few {# страницы} many {# страниц} other {# страницы}}';
  assert.equal(formatMessage(ru, 'ru', { n: 2 }), '2 страницы');
  assert.equal(formatMessage(ru, 'ru', { n: 5 }), '5 страниц');
  assert.equal(formatMessage('Hello {name}', 'en', { name: 'Ann' }), 'Hello Ann');
  assert.equal(formatMessage("It''s {x}", 'en', { x: 1 }), "It's 1");
  assert.equal(formatMessage('plain text', 'en'), 'plain text');
  assert.equal(formatMessage('broken {', 'en'), 'broken {', 'a bad message is shown as written, never throws');
  assert.deepEqual(messageVariables('{a} {n, plural, one {# x {b}} other {#}}'), ['a', 'b', 'n']);
});

test('translator falls back to English, then to the key', () => {
  const tr = createTranslator({ en: { a: 'A {x}', b: 'B' }, de: { a: 'Ä {x}' } });
  assert.equal(tr('de', 'a', { x: 1 }), 'Ä 1');
  assert.equal(tr('de', 'b'), 'B');
  assert.equal(tr('de', 'nope'), 'nope');
  assert.equal(tr('fr', 'a', { x: 2 }), 'A 2');
});

test('pseudo-locale wraps and lengthens text and keeps the variables', () => {
  const p = pseudoLocalise('Settings');
  assert.ok(p.startsWith('⟦') && p.endsWith('⟧'));
  assert.ok(p.length >= 'Settings'.length * 1.35);
  const tr = createTranslator({ en: { n: '{count, plural, one {# page} other {# pages}}' } });
  assert.match(tr('en-XA', 'n', { count: 2 }), /^⟦2 þ.*⟧$/);
});

test('every web and server catalogue message is valid ICU and formats with its own variables', () => {
  for (const cat of [en as Record<string, string>, serverEn as Record<string, string>]) {
    for (const [k, text] of Object.entries(cat)) {
      const vars: Record<string, number> = {};
      for (const v of messageVariables(text)) vars[v] = 2;
      const out = formatMessage(text, 'en', vars);
      assert.ok(out.length > 0 || text === '', k);
      assert.ok(!/\{\w+\}/.test(out), `${k} left a placeholder unfilled: ${out}`);
    }
  }
});

test('the web t() follows setLocale and falls back to English', () => {
  assert.equal(getLocale(), 'en');
  assert.equal(t('language.title'), 'Language');
  setLocale('en-XA');
  assert.match(t('language.title'), /^⟦.*⟧$/);
  setLocale('zz');
  assert.equal(getLocale(), 'en');
  assert.equal(t('language.beta', { name: 'Deutsch' }), 'Deutsch (beta)');
});

test('the catalogue check flags bad ICU, orphaned translations and changed variables', () => {
  const problems = catalogueProblems({
    'x/i18n/en.json': { ok: 'Hi {name}', bad: 'Oops {', pl: '{n, plural, one {# a} other {# b}}' },
    'x/i18n/de.json': { ok: 'Hallo {name}', pl: '{count, plural, one {# a} other {# b}}', orphan: 'Waise' },
  });
  assert.equal(problems.length, 3);
  assert.ok(problems.some((p: string) => p.includes('"bad"') && p.includes('ICU')));
  assert.ok(problems.some((p: string) => p.includes('"pl"') && p.includes('{count}')));
  assert.ok(problems.some((p: string) => p.includes('"orphan"')));
});

test('the hard-coded-string check sees toast calls and label properties in .ts code, and honours i18n-ignore', () => {
  const src = [
    "toast('Saved your changes');",
    "const x = { label: 'Due today', id: 'due-today' };",
    "const y = { label: 'internal-only' }; // i18n-ignore",
    "toast(t('a.b'));",
    "const z = { title: t('a.c') };",
  ].join('\n');
  assert.deepEqual(hardCodedCode(src), ['Saved your changes', 'Due today']);
});

test('server text: translated per user language with English fallback; Accept-Language is read', () => {
  assert.equal(tFor(null, 'reminders.digest.title', { count: 1, overdue: 0 }), 'Today: 1 task');
  assert.equal(tFor('de', 'reminders.digest.title', { count: 3, overdue: 2 }), 'Today: 3 tasks (2 overdue)');
  assert.equal(requestLocale({ headers: { 'accept-language': 'fr;q=0.9, en;q=0.8' } }), 'en');
  assert.equal(requestLocale({ headers: {} }, 'en'), 'en');
});

let app: TestApp;
before(async () => {
  app = await startTestApp();
});
after(() => app.close());

test('the language and display preferences are saved on the account and come back from /me and login', async () => {
  const u = await app.signUp('Lena', 'lena-i18n@example.com');
  assert.equal(u.user.locale ?? null, null);
  const bad = await app.call('PATCH', '/me', u.token, { locale: 'xx' });
  assert.equal(bad.status, 400);
  assert.equal((await app.call('PATCH', '/me', u.token, { firstDayOfWeek: 9 })).status, 400);
  assert.equal((await app.call('PATCH', '/me', u.token, { timeFormat: '13' })).status, 400);
  const ok = await app.call('PATCH', '/me', u.token, { locale: 'en', firstDayOfWeek: 0, timeFormat: '12' });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.data.locale, ok.data.firstDayOfWeek, ok.data.timeFormat], ['en', 0, '12']);
  const me = await app.call('GET', '/me', u.token);
  assert.deepEqual([me.data.locale, me.data.firstDayOfWeek, me.data.timeFormat], ['en', 0, '12']);
  const login = await app.call('POST', '/auth/login', undefined, { email: 'lena-i18n@example.com', password: 'password123' });
  assert.deepEqual([login.data.user.locale, login.data.user.firstDayOfWeek, login.data.user.timeFormat], ['en', 0, '12']);
  // A field left out is unchanged; null clears it back to "follow the device".
  const cleared = await app.call('PATCH', '/me', u.token, { locale: null });
  assert.deepEqual([cleared.data.locale, cleared.data.firstDayOfWeek, cleared.data.timeFormat], [null, 0, '12']);
});
