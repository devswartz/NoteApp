export async function coreApps(page, tag, snap) {
  await page.goto('https://id-staging.notiveloapp.com/account/apps', { waitUntil: 'networkidle' });
  const { coreLogin } = await import('./lib.mjs');
  if (await coreLogin(page)) await page.goto('https://id-staging.notiveloapp.com/account/apps', { waitUntil: 'networkidle' });
  await snap(page, tag);
  return (await page.locator('main, body').first().innerText()).replace(/\s+/g, ' ');
}
