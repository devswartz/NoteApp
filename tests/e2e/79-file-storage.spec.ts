// Uploaded files on the default disk store (docs/design/file-storage.md): content-addressed, so the same bytes
// uploaded by two people are stored once. Each person's copy downloads on its own; deleting one person's copy (with
// their workspace) leaves the other's working. The server keeps uploading through itself (no direct uploads on disk).
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { signUploadPath, type FileKey } from '../../shared/fileLinks.ts';
import { api, createPage, createUser, focusEnd, openPage, signInContext, type TestUser } from './helpers.ts';

// A 2×2 red PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAxMDAAAAX/gH+7ff6xwAAAABJRU5ErkJggg==',
  'base64',
);

async function loaded(page: Page, selector: string) {
  await expect
    .poll(() => page.locator(selector).first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 10_000 })
    .toBe(true);
}

/** Uploads through the server's upload endpoint, as the web app does on disk storage. */
async function upload(request: APIRequestContext, user: TestUser, wsId: string, pageId: string, name: string) {
  const res = await request.post(`/api/workspaces/${wsId}/files?pageId=${pageId}`, {
    headers: { authorization: `Bearer ${user.token}`, 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) },
    data: PNG,
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as { id: string; url: string; size: number };
}

async function signedUrl(request: APIRequestContext, user: TestUser, url: string) {
  const key = await api<FileKey>(request, 'GET', '/files/key', user.token);
  return signUploadPath(url, key);
}

test('disk storage: upload, download, dedup across people, and deleting one copy keeps the other', async ({ page, context, request }) => {
  const storage = await api<{ provider: string; direct: boolean }>(request, 'GET', '/files/storage', (await createUser(request, 'Probe')).token);
  expect(storage).toMatchObject({ provider: 'local', direct: false });

  // Ann inserts a picture into a note through the editor.
  const ann = await createUser(request, 'Ann Files');
  const { pageId } = await createPage(request, ann, { page: 'Pictures' });
  await signInContext(context, ann);
  const editor = await openPage(page, ann.wsId, pageId);
  await focusEnd(page);
  await page.keyboard.type('/image');
  await expect(page.locator('.slash-menu .slash-item').first()).toBeVisible();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')]);
  await fc.setFiles({ name: 'red.png', mimeType: 'image/png', buffer: PNG });
  const img = editor.locator('img').first();
  await expect(img).toBeVisible();
  await loaded(page, '.ProseMirror img');
  const annSrc = (await img.getAttribute('src'))!;
  const annGet = await page.request.get(annSrc);
  expect(annGet.status()).toBe(200);
  expect(Buffer.from(await annGet.body()).equals(PNG)).toBe(true);
  await page.waitForTimeout(1500); // the collab server saves 1 s after the last edit

  // Bob uploads the same bytes into a workspace of his own: a file of his, same content.
  const bob = await createUser(request, 'Bob Files');
  const { id: bobWs } = await api<{ id: string }>(request, 'POST', '/workspaces', bob.token, { name: 'Bob scratch' });
  const bobTree = await createPage(request, bob, { wsId: bobWs, page: 'Copy' });
  const bobFile = await upload(request, bob, bobWs, bobTree.pageId, 'same.png');
  expect(bobFile.size).toBe(PNG.length);
  expect(annSrc).not.toContain(bobFile.id);
  const bobUrl = await signedUrl(request, bob, bobFile.url);
  const bobGet = await request.get(bobUrl);
  expect(bobGet.status()).toBe(200);
  expect(Buffer.from(await bobGet.body()).equals(PNG)).toBe(true);
  expect(bobGet.headers()['x-content-type-options']).toBe('nosniff');

  // Each copy is private to its owner's workspace.
  expect((await request.get(await signedUrl(request, ann, bobFile.url))).status()).toBe(403);

  // Bob deletes his workspace: his file goes, Ann's (the same stored bytes) stays.
  await api(request, 'DELETE', `/workspaces/${bobWs}`, bob.token);
  expect([403, 404]).toContain((await request.get(await signedUrl(request, bob, bobFile.url))).status());
  expect((await request.get(annSrc)).status()).toBe(200);
  await page.reload();
  await expect(page.locator('.sync-live')).toBeAttached({ timeout: 15_000 });
  await loaded(page, '.ProseMirror img');
  const again = await page.request.get((await page.locator('.ProseMirror img').first().getAttribute('src'))!);
  expect(Buffer.from(await again.body()).equals(PNG)).toBe(true);
});
