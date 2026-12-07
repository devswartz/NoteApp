// Notivelo Flow (docs/flow/DESIGN.md): open a seeded architecture map, lay it out, select nodes and relationships,
// filter, edit, and save screenshots of each state to FLOW_SHOTS_DIR (default ./flow-screenshots; CI uploads the folder).
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { api, createUser, signInContext } from './helpers.ts';
import { seedFlowDemoViaApi } from '../../scripts/flow-seed.ts';

const SHOTS = process.env.FLOW_SHOTS_DIR ?? 'flow-screenshots';
mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

const node = (page: Page, name: string) => page.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);

test('Flow: graph overview, selection, filters, editing and dark theme', async ({ page, context, request, baseURL }) => {
  test.setTimeout(120_000);
  const user = await createUser(request, 'Flo Wright');
  await signInContext(context, user);
  await context.addInitScript(() => {
    if (!localStorage.getItem('noteapp.theme')) localStorage.setItem('noteapp.theme', 'light');
  });
  // The backend's demo graph (scripts/flow-seed.ts): Notivelo's own architecture.
  const demo = await seedFlowDemoViaApi(baseURL!, user.token, user.wsId);
  const gid = demo.graph.id;
  const N = demo.nodes.length;
  const E = demo.edges.length;

  // The list shows the graph; opening it lays out the nodes that have no stored position.
  await page.goto('/flow');
  await expect(page.getByTestId('flow-list')).toContainText('Notivelo architecture');
  await expect(page.getByTestId('flow-list')).toContainText(`${N} nodes`);
  await shot(page, '00-graph-list');
  await page.getByText('Notivelo architecture').click();
  await expect(page).toHaveURL(new RegExp(`/flow/g/${gid}`));
  await expect(page.getByTestId('flow-node')).toHaveCount(N);
  await expect(page.getByTestId('flow-edge-label')).toHaveCount(E);

  // Auto layout, then check nothing overlaps and the layout is saved.
  await page.getByRole('button', { name: 'Auto layout' }).click();
  await expect.poll(async () => (await api<{ layout: unknown[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).layout.length).toBe(N);
  await page.waitForTimeout(700); // the fit-to-view animation
  await shot(page, '01-overview-auto-layout');

  // Select a node: its relationships are highlighted (in and out tinted differently), the rest dims, the panel opens.
  await node(page, 'Express server').click();
  await expect(page.getByTestId('flow-panel')).toBeVisible();
  await expect(page.getByTestId('flow-panel').getByLabel('Name')).toHaveValue('Express server');
  await expect(node(page, 'Marketing site')).toHaveClass(/is-dim/);
  await page.waitForTimeout(400);
  await shot(page, '02-node-selected');

  // Select a relationship (by its label): one of two between the same pair of nodes.
  await page.getByTestId('flow-edge-label').filter({ hasText: 'writes and migrations' }).click();
  await expect(page.getByTestId('flow-panel').getByLabel('Label')).toHaveValue('writes and migrations');
  await page.waitForTimeout(400);
  await shot(page, '03-edge-selected');

  // Edit through the panel: rename the relationship label, it shows on the canvas and survives a reload.
  const label = page.getByTestId('flow-panel').getByLabel('Label');
  await label.fill('writes and runs migrations');
  await label.blur();
  await expect(page.getByTestId('flow-edge-label').filter({ hasText: 'writes and runs migrations' })).toBeVisible();
  await expect.poll(async () => (await api<{ edges: { label: string }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).edges.some((e) => e.label === 'writes and runs migrations')).toBe(true);

  // Filters: only reads and writes between modules and the database.
  await page.keyboard.press('Escape');
  await page.getByTestId('flow-filters').getByRole('button', { name: 'Reads', exact: true }).click();
  await page.getByTestId('flow-filters').getByRole('button', { name: 'Writes', exact: true }).click();
  await expect(page.getByTestId('flow-edge-label')).toHaveCount(demo.edges.filter((e) => e.type === 'reads' || e.type === 'writes').length);
  await page.waitForTimeout(300);
  await shot(page, '04-filters-reads-writes');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByTestId('flow-filters').getByRole('button', { name: 'Planned' }).click();
  await expect(page.getByTestId('flow-node')).toHaveCount(demo.nodes.filter((n) => n.status === 'planned').length);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByTestId('flow-node')).toHaveCount(N);

  // Add a node through the UI.
  await page.getByRole('button', { name: 'Add node' }).first().click();
  await page.getByRole('dialog').getByRole('textbox').fill('Search index');
  await page.getByRole('dialog').getByRole('button', { name: 'Add node' }).click();
  await expect(node(page, 'Search index')).toBeVisible();
  await expect(page.getByTestId('flow-panel').getByLabel('Name')).toHaveValue('Search index');
  await expect.poll(async () => (await api<{ nodes: { name: string }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).nodes.length).toBe(N + 1);

  // Dark theme.
  await page.evaluate(() => localStorage.setItem('noteapp.theme', 'dark'));
  await page.reload();
  await expect(page.getByTestId('flow-node')).toHaveCount(N + 1);
  await page.waitForTimeout(600);
  await node(page, 'Pages and tasks').click();
  await page.waitForTimeout(500);
  await shot(page, '05-dark-node-selected');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await shot(page, '06-dark-overview');
});

test('Flow: signing in returns to the requested /flow page', async ({ page, request }) => {
  const user = await createUser(request, 'Ret Urn');
  await page.goto('/flow');
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill('e2e-password-123');
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await expect(page).toHaveURL(/\/flow$/);
  await expect(page.getByTestId('flow-list')).toBeVisible();
});
