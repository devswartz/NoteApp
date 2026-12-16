// RTL spike: fills a canvas page with Arabic, Hebrew and mixed text, then takes screenshots and
// records how the caret moves, for each way of running the app:
//   ltr-today  the app as shipped (no dir anywhere)
//   ltr-bidi   English interface, dir="auto" on each editor block (src/editor/bidiAuto.ts)
//   rtl-raw    <html dir="rtl"> only, nothing else changed
//   rtl-bidi   <html dir="rtl"> + dir="auto" on each block
// RTL_STAGE names the build being shot (a: before the CSS move to logical properties, b: after).
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, createPage, createUser, createTask, openPage, settleCaret, addInlineTask, tasksUrl, firstEditor } from '../../../tests/e2e/helpers.ts';

const STAGE = process.env.RTL_STAGE ?? 'a';
const OUT = join(import.meta.dirname, '..', 'shots');
mkdirSync(OUT, { recursive: true });

const AR = 'مرحبا بالعالم، هذه فقرة عربية قصيرة للتجربة.';
const MIXED = 'اجتماع مع Devon الساعة 10:30 حول Notivelo v2.1 غدا.';
const HE = 'שלום עולם, זו פסקה בעברית עם 3 משימות.';
const EN = 'An English paragraph in the same box (with ملاحظة inside).';

const VARIANTS: Record<string, string> = {
  'ltr-today': '?dir=ltr&bidi=0',
  'ltr-bidi': '?dir=ltr&bidi=1',
  'rtl-raw': '?dir=rtl&bidi=0',
  'rtl-bidi': '?dir=rtl&bidi=1',
};

async function fill(page: Page) {
  const ed = firstEditor(page);
  await ed.click();
  await settleCaret(page);
  const k = page.keyboard;
  for (const line of [AR, MIXED, HE, EN]) {
    await k.insertText(line);
    await k.press('Enter');
  }
  await k.type('- ');
  await k.insertText('عنصر أول في القائمة');
  await k.press('Enter');
  await k.insertText('Second item, in English');
  await k.press('Enter');
  await k.insertText('العنصر 3 مع 42 رقما');
  await k.press('Enter');
  await k.press('Enter');
  await k.type('1. ');
  await k.insertText('الخطوة الأولى');
  await k.press('Enter');
  await k.insertText('الخطوة الثانية');
  await k.press('Enter');
  await k.press('Enter');
  await k.type('/checklist');
  await expect(page.locator('.slash-menu .slash-title').first()).toHaveText('Checklist');
  await k.press('Enter');
  await k.insertText('شراء الحليب');
  await k.press('Enter');
  await k.insertText('Call the bank');
  await k.press('Enter');
  await k.press('Enter');
  await addInlineTask(page, 'مراجعة التقرير الشهري');
}

/** Caret facts in the paragraph starting with `start` (runs in the page). */
function probe(start: string) {
  const s = getSelection()!;
  const r = s.getRangeAt(0).cloneRange();
  const p = [...document.querySelectorAll('.canvas-box .ProseMirror p')].find((e) => (e.textContent ?? '').startsWith(start)) as HTMLElement;
  const pre = document.createRange();
  pre.selectNodeContents(p);
  pre.setEnd(r.endContainer, r.endOffset);
  const rect = r.getClientRects()[0] ?? r.getBoundingClientRect();
  const pr = p.getBoundingClientRect();
  return {
    offset: pre.toString().length,
    len: (p.textContent ?? '').length,
    caretX: Math.round(rect.left - pr.left),
    width: Math.round(pr.width),
    dir: getComputedStyle(p).direction,
    align: getComputedStyle(p).textAlign,
  };
}

async function caretWalk(page: Page, start: string, keys: string[]) {
  const p = page.locator('.canvas-box .ProseMirror p', { hasText: start.slice(0, 12) }).first();
  await p.click();
  await settleCaret(page);
  const steps: { key: string; offset: number; caretX: number; len: number; width: number; dir: string; align: string }[] = [];
  for (const key of keys) {
    await page.keyboard.press(key);
    await settleCaret(page);
    steps.push({ key, ...(await page.evaluate(probe, start)) });
  }
  return steps;
}

for (const [name, query] of Object.entries(VARIANTS)) {
  test(`rtl spike ${name}`, async ({ page, request, browserName }) => {
    test.skip(browserName === 'webkit' && (name === 'ltr-bidi' || name === 'rtl-raw'), 'webkit: only the shipped and the full variant');
    const tag = `${STAGE}-${browserName}-${name}`;
    const shot = (what: string) => join(OUT, `${tag}-${what}.png`);
    const user = await createUser(request, 'سارة كوهين');
    const tree = await createPage(request, user, { notebook: 'دفتر الاجتماعات', page: 'ملاحظات الاجتماع' });
    const today = new Date().toISOString().slice(0, 10);
    for (const title of ['إرسال العرض إلى Devon', 'לקבוע פגישה עם הצוות', 'Review the Q3 budget']) await createTask(request, user, user.wsId, { title, dueDate: today });
    await api(request, 'GET', '/workspaces', user.token);

    await page.addInitScript((t) => localStorage.setItem('noteapp.refreshToken', t), user.refreshToken);
    await page.goto('/' + query);
    await openPage(page, user.wsId, tree.pageId);
    await fill(page);
    // A second, small box placed by clicking below and to the side of the main one.
    const surface = page.locator('.canvas-surface');
    const sb = (await surface.boundingBox())!;
    const main = (await page.locator('.canvas-box').first().boundingBox())!;
    await page.mouse.click(sb.x + 420, main.y + main.height + 60);
    await settleCaret(page);
    await page.keyboard.insertText('صندوق ثان على الصفحة');
    await page.keyboard.press('Escape');
    await page.mouse.click(sb.x + sb.width - 20, main.y + main.height + 220);
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot('page') });
    await page.locator('.canvas-box').first().screenshot({ path: shot('box') });

    // Caret: Home, two ArrowLefts, End, ArrowRight in an Arabic paragraph; ArrowLeft across the mixed one.
    const facts = {
      arabic: await caretWalk(page, AR, ['Home', 'ArrowLeft', 'ArrowLeft', 'End', 'ArrowRight']),
      mixed: await caretWalk(page, MIXED, ['Home', ...Array(16).fill('ArrowLeft')]),
      english: await caretWalk(page, EN, ['Home', 'ArrowRight', 'End']),
    };
    // Selection from the start of the mixed line across its first Latin run.
    await page.locator('.canvas-box .ProseMirror p', { hasText: MIXED.slice(0, 12) }).first().click();
    await page.keyboard.press('Home');
    for (let i = 0; i < 16; i++) await page.keyboard.press('Shift+ArrowLeft');
    await settleCaret(page);
    await page.locator('.canvas-box').first().screenshot({ path: shot('selection') });
    writeFileSync(join(OUT, `${tag}-caret.json`), JSON.stringify(facts, null, 1));

    await page.goto(tasksUrl(user.wsId, 'today'));
    await expect(page.getByText('Review the Q3 budget').first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: shot('tasks') });
  });
}
