// "On this page" outline and full-width (OneNote-style) pages. Owner: Editor & Notes (agent 2), coordinated with QA.
import { test, expect, type Page } from '@playwright/test';
import { createPage, createUser, eventually, focusEnd, listTasks, openPage, signInContext } from './helpers.ts';

/** Paste n sections (a heading and long paragraphs each) at the end of the page in one go. */
async function writeSections(page: Page, n: number) {
  await focusEnd(page);
  await page.waitForTimeout(150);
  await page.evaluate((count) => {
    let html = '';
    for (let i = 1; i <= count; i++) {
      html += `<h2>Section ${i}</h2>`;
      for (let j = 0; j < 8; j++) html += `<p>${`Paragraph ${j} of section ${i}. `.repeat(6)}</p>`;
    }
    const dt = new DataTransfer();
    dt.setData('text/html', html);
    dt.setData('text/plain', 'sections');
    document.querySelector('.ProseMirror')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, n);
  await expect(page.locator('.ProseMirror h2', { hasText: `Section ${n}` })).toBeVisible();
}

test.describe('outline and full width', () => {
  test.use({ viewport: { width: 1800, height: 900 } });

  test('the outline lists headings, jumps to them, and tracks the section in view', async ({ page, context, request }) => {
    const user = await createUser(request, 'Out Line');
    const { pageId } = await createPage(request, user, { page: 'Long page' });
    await signInContext(context, user);
    const editor = await openPage(page, user.wsId, pageId);
    // Two headings: no outline yet (it appears at three).
    await focusEnd(page);
    await page.keyboard.type('## One', { delay: 20 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('## Two', { delay: 20 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    await expect(page.getByRole('navigation', { name: 'On this page' })).toHaveCount(0);
    await writeSections(page, 4);

    const nav = page.getByRole('navigation', { name: 'On this page' });
    await expect(nav.getByRole('button')).toHaveText(['One', 'Two', 'Section 1', 'Section 2', 'Section 3', 'Section 4']);
    await nav.getByRole('button', { name: 'Section 3' }).click();
    const heading = editor.locator('h2', { hasText: 'Section 3' });
    // Near the top of the page scroller (which starts under the full-width ribbon).
    const scrollerTop = (await page.locator('.page-scroll').boundingBox())!.y;
    await expect.poll(async () => Math.round((await heading.boundingBox())!.y - scrollerTop)).toBeLessThan(120);
    await expect(nav.locator('.is-active')).toHaveText('Section 3');
    // The cursor lands in the heading, so you can start typing there.
    await expect(editor).toBeFocused();
    await page.keyboard.type('!');
    await expect(heading).toHaveText('!Section 3');
  });

  test('pages are left-aligned and full width (OneNote-style), with the outline in the right margin', async ({ page, context, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const user = await createUser(request, 'Full Width');
    const { pageId } = await createPage(request, user, { page: 'Wide' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await writeSections(page, 3);
    await expect(page.getByRole('navigation', { name: 'On this page' })).toBeVisible();
    // No "Full width" setting any more: it is always on.
    await page.locator('.page-topbar').getByTitle('Page options').click();
    await expect(page.getByRole('menuitem', { name: 'Version history' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Full width/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    const area = (await page.locator('.page-scroll').boundingBox())!;
    const box = (await page.locator('.canvas-box.is-wide').first().boundingBox())!;
    expect(box.x - area.x).toBeLessThan(60);
    expect(area.x + area.width - (box.x + box.width)).toBeLessThan(60);
    const title = (await page.locator('.page-title').boundingBox())!;
    expect(title.x - area.x).toBeLessThan(60);
    // The box follows the window.
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect
      .poll(async () => {
        const a = (await page.locator('.page-scroll').boundingBox())!;
        const b = (await page.locator('.canvas-box.is-wide').first().boundingBox())!;
        return Math.round(a.x + a.width - (b.x + b.width));
      })
      .toBeLessThan(60);
  });
});

test('fast typing with Markdown shortcuts in the middle of a long page lands in the right place', async ({ page, context, request }) => {
  const user = await createUser(request, 'Long Typer');
  const { pageId } = await createPage(request, user, { page: 'Very long' });
  await signInContext(context, user);
  const editor = await openPage(page, user.wsId, pageId);
  // 30 sections × 9 blocks: well past the long-page threshold (150 top-level blocks).
  await writeSections(page, 30);
  await expect(editor).toHaveClass(/is-long/);
  // A short, single-line block (End goes to the end of the visual line, so avoid wrapped paragraphs).
  const anchor = editor.locator('h2', { hasText: /^Section 15$/ });
  // Off-screen blocks settle their real sizes as they scroll in, so a click can land
  // before the heading stops moving: wait until the cursor really is in it.
  // The caret must end up at the end of the heading (a block settling its size can still move it).
  await expect(async () => {
    await anchor.click();
    await page.keyboard.press('End');
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const s = getSelection();
            const h2 = s?.anchorNode?.parentElement?.closest('h2');
            return h2 ? `${h2.textContent}@${s!.anchorNode === h2.lastChild || s!.anchorNode?.parentElement === h2 ? s!.anchorOffset : -1}` : '';
          }),
        { timeout: 500 },
      )
      .toBe('Section 15@10');
  }).toPass({ timeout: 10_000 });
  // Typed fast, but each Markdown shortcut is checked before the next key: on a long page a block that settles its
  // size can re-render under the caret, and keys sent into that gap landed in the wrong block.
  await page.keyboard.press('Enter');
  await page.keyboard.type('## Inserted heading');
  await expect(editor.locator('h2:has-text("Section 15") + h2')).toHaveText('Inserted heading');
  await page.keyboard.press('Enter');
  // The caret is in the new block right under the inserted heading.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const n = getSelection()?.anchorNode;
        const block = (n instanceof Element ? n : n?.parentElement)?.closest('.ProseMirror > *');
        return block?.previousElementSibling?.textContent ?? '';
      }),
    )
    .toBe('Inserted heading');
  await page.keyboard.type('- first item');
  await expect(editor.locator('h2:has-text("Inserted heading") + ul li')).toHaveText(['first item']);
  await page.keyboard.press('Enter');
  await page.keyboard.type('second item');
  await expect(editor.locator('h2', { hasText: 'Inserted heading' })).toHaveText('Inserted heading');
  const list = editor.locator('h2:has-text("Inserted heading") + ul li');
  await expect(list).toHaveText(['first item', 'second item']);
  await expect(editor.locator('h2', { hasText: /^Section 15$/ })).toHaveCount(1);
  await expect(editor.locator('h2:has-text("Section 15") + h2')).toHaveText('Inserted heading');
});

test('a ?task= deep link lands on a task at the bottom of a long page', async ({ page, context, request }) => {
  const user = await createUser(request, 'Deep Linker');
  const { pageId } = await createPage(request, user, { page: 'Long with a task' });
  await signInContext(context, user);
  const editor = await openPage(page, user.wsId, pageId);
  await writeSections(page, 30);
  await expect(editor).toHaveClass(/is-long/);
  await page.getByRole('button', { name: 'Add a task to this page' }).click();
  const title = page.locator('.task-ref-title:focus');
  await title.fill('Bottom task');
  await title.press('Enter');
  const ref = editor.locator('.task-ref', { has: page.locator('.task-ref-title[data-value="Bottom task"]') });
  const taskId = await ref.getAttribute('data-task-id');
  expect(taskId).toBeTruthy();
  await eventually(() => listTasks(request, user), (ts) => ts.some((t) => t.title === 'Bottom task'), 'task saved');
  await page.waitForTimeout(1500); // the server persists the doc 1 s after the last edit

  await page.goto(`/w/${user.wsId}/p/${pageId}?task=${taskId}`);
  const target = page.locator(`.task-ref[data-task-id="${taskId}"]`);
  await expect(target).toBeInViewport();
  await expect(page).toHaveURL(new RegExp(`/p/${pageId}$`));
  await page.waitForTimeout(500); // still there after the settle frames and any late layout
  await expect(target).toBeInViewport();
});
