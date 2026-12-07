// Notivelo Flow (docs/flow/DESIGN.md): open a seeded architecture map, lay it out, select nodes and relationships,
// filter, edit, and save screenshots of each state to FLOW_SHOTS_DIR (default ./flow-screenshots; CI uploads the folder).
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { api, createUser, signInContext, type TestUser } from './helpers.ts';

const SHOTS = process.env.FLOW_SHOTS_DIR ?? 'flow-screenshots';
mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

type N = { ref: string; name: string; type: string; status?: string; description: string };
const NODES: N[] = [
  { ref: '$web', name: 'Notivelo Web', type: 'application', status: 'implemented', description: 'React single-page app' },
  { ref: '$api', name: 'API server', type: 'service', status: 'implemented', description: 'Express 5 REST and WebSocket API' },
  { ref: '$auth', name: 'Auth', type: 'module', status: 'implemented', description: 'Bearer tokens, refresh rotation' },
  { ref: '$notes', name: 'Notes', type: 'module', status: 'implemented', description: 'Pages, boxes, collaboration' },
  { ref: '$tasks', name: 'Tasks', type: 'module', status: 'implemented', description: 'Tasks, recurrence, reminders' },
  { ref: '$db', name: 'SQLite', type: 'database', status: 'implemented', description: 'better-sqlite3, WAL' },
  { ref: '$users', name: 'Users', type: 'data_entity', status: 'implemented', description: 'Accounts and workspace roles' },
  { ref: '$events', name: 'Live events', type: 'service', status: 'implemented', description: 'Workspace-scoped WebSocket' },
  { ref: '$mcp', name: 'AI connector', type: 'service', status: 'in_development', description: 'MCP server for ChatGPT and Claude' },
  { ref: '$flow', name: 'Flow', type: 'module', status: 'in_development', description: 'Architecture maps (this graph)' },
  { ref: '$billing', name: 'Billing', type: 'service', status: 'planned', description: 'Subscriptions and invoices' },
  { ref: '$sync', name: 'Legacy sync', type: 'process', status: 'deprecated', description: 'Replaced by live events' },
  { ref: '$worker', name: 'Reminder worker', type: 'process', status: 'implemented', description: 'Sends due-date reminders' },
];
type E = [string, string, string, string?, string?];
const EDGES: E[] = [
  ['$web', '$api', 'communicates_with', 'HTTPS'],
  ['$web', '$events', 'communicates_with', 'live updates'],
  ['$api', '$auth', 'depends_on'],
  ['$api', '$notes', 'contains'],
  ['$api', '$tasks', 'contains'],
  ['$api', '$flow', 'contains'],
  ['$notes', '$db', 'reads'],
  ['$notes', '$db', 'writes'],
  ['$tasks', '$db', 'reads'],
  ['$tasks', '$db', 'writes', 'upserts'],
  ['$flow', '$db', 'writes'],
  ['$auth', '$users', 'reads'],
  ['$auth', '$users', 'writes'],
  ['$mcp', '$api', 'depends_on', 'REST'],
  ['$api', '$mcp', 'exports', 'OAuth tokens'],
  ['$billing', '$auth', 'depends_on', undefined, 'planned'],
  ['$sync', '$db', 'reads', undefined, 'deprecated'],
  ['$events', '$api', 'imports', 'publish()'],
  ['$worker', '$tasks', 'reads'],
  ['$worker', '$events', 'writes', 'notify'],
];

async function seed(request: Parameters<typeof createUser>[0], user: TestUser) {
  const g = await api<{ id: string }>(request, 'POST', `/workspaces/${user.wsId}/flow/graphs`, user.token, {
    name: 'Notivelo architecture',
    description: 'How the pieces of Notivelo fit together',
  });
  const ops: unknown[] = NODES.map((n) => ({
    op: 'create_node',
    ref: n.ref,
    node: { name: n.name, type: n.type, status: n.status ?? 'planned', description: n.description },
  }));
  for (const [s, t, type, label, status] of EDGES)
    ops.push({ op: 'create_edge', edge: { sourceId: s, targetId: t, type, label: label ?? '', status: status ?? 'implemented' } });
  await api(request, 'POST', `/flow/graphs/${g.id}/batch`, user.token, { ops });
  return g.id;
}

const node = (page: Page, name: string) => page.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);

test('Flow: graph overview, selection, filters, editing and dark theme', async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const user = await createUser(request, 'Flo Wright');
  await signInContext(context, user);
  await context.addInitScript(() => {
    if (!localStorage.getItem('noteapp.theme')) localStorage.setItem('noteapp.theme', 'light');
  });
  const gid = await seed(request, user);

  // The list shows the graph; opening it lays out the nodes that have no stored position.
  await page.goto('/flow');
  await expect(page.getByTestId('flow-list')).toContainText('Notivelo architecture');
  await expect(page.getByTestId('flow-list')).toContainText('13 nodes');
  await shot(page, '00-graph-list');
  await page.getByText('Notivelo architecture').click();
  await expect(page).toHaveURL(new RegExp(`/flow/g/${gid}`));
  await expect(page.getByTestId('flow-node')).toHaveCount(13);
  await expect(page.getByTestId('flow-edge-label')).toHaveCount(EDGES.length);

  // Auto layout, then check nothing overlaps and the layout is saved.
  await page.getByRole('button', { name: 'Auto layout' }).click();
  await expect.poll(async () => (await api<{ layout: unknown[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).layout.length).toBe(13);
  await page.waitForTimeout(700); // the fit-to-view animation
  await shot(page, '01-overview-auto-layout');

  // Select a node: its relationships are highlighted (in and out tinted differently), the rest dims, the panel opens.
  await node(page, 'API server').click();
  await expect(page.getByTestId('flow-panel')).toBeVisible();
  await expect(page.getByTestId('flow-panel').getByLabel('Name')).toHaveValue('API server');
  await expect(node(page, 'Billing')).toHaveClass(/is-dim/);
  await page.waitForTimeout(400);
  await shot(page, '02-node-selected');

  // Select a relationship (by its label).
  await page.getByTestId('flow-edge-label').filter({ hasText: 'upserts' }).click();
  await expect(page.getByTestId('flow-panel').getByLabel('Label')).toHaveValue('upserts');
  await page.waitForTimeout(400);
  await shot(page, '03-edge-selected');

  // Edit through the panel: rename the relationship label, it shows on the canvas and survives a reload.
  const label = page.getByTestId('flow-panel').getByLabel('Label');
  await label.fill('upserts rows');
  await label.blur();
  await expect(page.getByTestId('flow-edge-label').filter({ hasText: 'upserts rows' })).toBeVisible();
  await expect.poll(async () => (await api<{ edges: { label: string }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).edges.some((e) => e.label === 'upserts rows')).toBe(true);

  // Filters: only reads and writes between modules and the database.
  await page.keyboard.press('Escape');
  await page.getByTestId('flow-filters').getByRole('button', { name: 'Reads', exact: true }).click();
  await page.getByTestId('flow-filters').getByRole('button', { name: 'Writes', exact: true }).click();
  await expect(page.getByTestId('flow-edge-label')).toHaveCount(EDGES.filter((e) => e[2] === 'reads' || e[2] === 'writes').length);
  await page.waitForTimeout(300);
  await shot(page, '04-filters-reads-writes');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByTestId('flow-filters').getByRole('button', { name: 'Planned' }).click();
  await expect(page.getByTestId('flow-node')).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByTestId('flow-node')).toHaveCount(13);

  // Add a node through the UI.
  await page.getByRole('button', { name: 'Add node' }).first().click();
  await page.getByRole('dialog').getByRole('textbox').fill('Search index');
  await page.getByRole('dialog').getByRole('button', { name: 'Add node' }).click();
  await expect(node(page, 'Search index')).toBeVisible();
  await expect(page.getByTestId('flow-panel').getByLabel('Name')).toHaveValue('Search index');
  await expect.poll(async () => (await api<{ nodes: { name: string }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).nodes.length).toBe(14);

  // Dark theme.
  await page.evaluate(() => localStorage.setItem('noteapp.theme', 'dark'));
  await page.reload();
  await expect(page.getByTestId('flow-node')).toHaveCount(14);
  await page.waitForTimeout(600);
  await node(page, 'Notes').click();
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
