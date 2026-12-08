// One link editor for web links and page links (src/editor/LinkEditor.tsx): words in the Address field search pages (title + path)
// and offer "Create page"; picking one turns the selected text into a page link (the same node [[ makes). On a page link, the same
// editor opens with Remove. Set E2E_SHOTS=<dir> to save a screenshot of the page results.
import { expect, test } from '@playwright/test';
import { api, createPage, createUser, focusEnd, openPage, settleCaret, signInContext } from './helpers.ts';

test('Ctrl+K with text selected: typing a page name lists pages, Enter makes a page link; on it, the editor offers Remove', async ({ page, context, request }) => {
  const user = await createUser(request, 'Lina Linker');
  const { pageId, sectionId } = await createPage(request, user, { notebook: 'Plans', page: 'Weekly' });
  await api(request, 'POST', `/sections/${sectionId}/pages`, user.token, { title: 'Roadmap 2027' });
  await signInContext(context, user);
  const editor = await openPage(page, user.wsId, pageId);
  await focusEnd(page);
  await page.keyboard.type('See the plan');
  for (let i = 0; i < 'plan'.length; i++) await page.keyboard.press('Shift+ArrowLeft');
  await settleCaret(page);
  await page.keyboard.press('ControlOrMeta+k');

  const address = page.getByRole('textbox', { name: 'Address' });
  await expect(address).toBeFocused();
  await page.keyboard.type('road');
  const results = page.getByRole('listbox', { name: 'Pages' });
  await expect(results.getByRole('option').first()).toContainText('Roadmap 2027');
  await expect(results.getByRole('option').first()).toContainText('Plans'); // its path
  await expect(results.getByRole('option').last()).toContainText('Create page “road”');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/link-editor-pages.png` });
  await page.keyboard.press('Enter');

  const link = editor.locator('.page-link');
  await expect(link).toHaveText('Roadmap 2027');
  await expect(editor).toContainText('See the Roadmap 2027');
  await expect(editor).not.toContainText('plan');

  // The caret beside the page link and Ctrl+K: the same editor, for that link, with Remove.
  await page.keyboard.press('ArrowLeft'); // past the space after it, beside the link
  await settleCaret(page);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog', { name: 'Edit page link' })).toContainText('Links to Roadmap 2027');
  await page.getByRole('button', { name: 'Remove link' }).click();
  await expect(link).toHaveCount(0);
  await expect(editor).toContainText('See the Roadmap 2027');
});
