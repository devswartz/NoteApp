// /open/<app>/<coreOrgId>#<item route> (src/pages/OpenLink.tsx, src/openLink.ts): the link the Suite apps' AI tools return.
// Like 80-files-module, the "module on" cases add the capability and a core org to the server's own answers in the browser.
import { test, expect, type Page } from '@playwright/test';
import { PASSWORD, createUser, signInContext } from './helpers.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e01';

async function docsOn(page: Page) {
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), 'module:docs'] } });
  });
}
async function coreOrg(page: Page) {
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as Record<string, unknown>[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: ORG, kind: 'personal' })) });
  });
}

// The page goes on loading after a test's last check: a handler still in route.fetch() when the test ends threw
// "route.fetch: Test ended" and failed the run although every test passed (dispatch run 50130445215, 2026-12-17).
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('signed in: /open/docs/<orgId>#… lands in the matching workspace with the same hash', async ({ page, context, request }) => {
  const u = await createUser(request, 'Open Link');
  await signInContext(context, u);
  await docsOn(page);
  await coreOrg(page);
  await page.goto(`/open/docs/${ORG}#/doc/abc123`);
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/docs.*#/doc/abc123$`));
});

test('signed in, no workspace for that org: "You don\'t have access" with a link home', async ({ page, context, request }) => {
  const u = await createUser(request, 'Open NoAccess');
  await signInContext(context, u);
  await docsOn(page);
  await coreOrg(page);
  await page.goto('/open/docs/11111111-1111-1111-1111-111111111111#/doc/x');
  await expect(page.getByRole('heading', { name: /don.t have access to this workspace/ })).toBeVisible();
  await page.getByRole('link', { name: /home/ }).click();
  await expect(page).toHaveURL(/\/w\//);
});

test('unknown app, and a module the server has not switched on: friendly "not available"', async ({ page, context, request }) => {
  const u = await createUser(request, 'Open NotAvail');
  await signInContext(context, u);
  await coreOrg(page);
  await page.goto(`/open/mail/${ORG}#/x`);
  await expect(page.getByTestId('open-unavailable')).toBeVisible();
  await page.goto(`/open/docs/${ORG}#/doc/1`); // SUITE_MODULES is empty on the e2e server
  await expect(page.getByTestId('open-unavailable')).toBeVisible();
});

test('signed out: sign in, and come back to the full /open URL, hash included', async ({ page, request }) => {
  const u = await createUser(request, 'Open RoundTrip');
  await docsOn(page);
  await coreOrg(page);
  await page.goto(`/open/docs/${ORG}#/doc/abc123`);
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email').fill(u.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/docs.*#/doc/abc123$`));
});
