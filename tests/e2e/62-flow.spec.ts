// Notivelo Flow (docs/flow/DESIGN.md): open the seeded architecture map (three columns, positions only), move a card,
// select nodes and relationships, filter, edit, arrange in a circle, and save screenshots of each state to
// FLOW_SHOTS_DIR (default ./flow-screenshots; CI uploads the folder).
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { api, createUser, signInContext } from './helpers.ts';
import { seedFlowDemoViaApi } from '../../scripts/flow-seed.ts';

const SHOTS = process.env.FLOW_SHOTS_DIR ?? 'flow-screenshots';
mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

const node = (page: Page, name: string) => page.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);

/** Drag a card so its top-left lands `dy` card-heights-plus-gaps (flow units) below another card's top-left. */
async function dragBelow(page: Page, name: string, anchor: string, flowDy: number) {
  const from = (await node(page, name).boundingBox())!;
  const to = (await node(page, anchor).boundingBox())!;
  const zoom = to.width / (await node(page, anchor).evaluate((e) => (e as HTMLElement).offsetWidth));
  const sx = from.x + from.width / 2;
  const sy = from.y + from.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 5, sy + 5, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2 + flowDy * zoom, { steps: 12 });
  await page.mouse.up();
}

test('Flow: overview, moving cards, selection, filters, editing, circle arrangement and dark theme', async ({ page, context, request, baseURL }) => {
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
  // The overview draws every real relationship (floating from the facing sides of its cards), labels only on hover.
  await expect(page.locator('.react-flow__edge')).toHaveCount(E);
  await expect(page.getByTestId('flow-edge-label')).toHaveCount(0);
  // A label with no free place shows as a dot instead, so both count as "the edge is labelled".
  const labels = page.locator('[data-testid="flow-edge-label"], [data-testid="flow-label-dot"]');
  const idOf = (name: string) => demo.nodes.find((n) => n.name === name)!.id;

  // The seeded positions (three columns): no group names, boxes or ports are drawn.
  await expect(page.locator('.react-flow__node-glabel, .react-flow__node-gport')).toHaveCount(0);
  const box = async (name: string) => (await node(page, name).boundingBox())!;
  expect(Math.abs((await box('Web app')).x - (await box('AI agents (MCP)')).x)).toBeLessThan(2); // one column
  expect((await box('API server')).x).toBeGreaterThan((await box('Web app')).x + 100); // Core to the right
  expect((await box('SQLite database')).x).toBeGreaterThan((await box('API server')).x + 100); // Data behind it
  await page.waitForTimeout(700); // the fit-to-view animation
  await shot(page, '01-overview');

  // Dragging a card just saves its x/y; nothing is grouped or inferred from where it ends up.
  const posOf = async (name: string) => {
    const f = await api<{ nodes: { id: string; name: string }[]; layout: { nodeId: string; x: number; y: number }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token);
    const id = f.nodes.find((n) => n.name === name)!.id;
    return f.layout.find((l) => l.nodeId === id);
  };
  await dragBelow(page, 'AI agents (MCP)', 'Notes, tasks & workspaces', 76 + 70);
  await expect.poll(async () => (await posOf('AI agents (MCP)'))?.x).toBeGreaterThan(300);
  await page.waitForTimeout(400);
  await shot(page, '02-dragged-card');
  await dragBelow(page, 'AI agents (MCP)', 'Flow', 76 + 36);
  await expect.poll(async () => (await posOf('AI agents (MCP)'))?.x).toBeLessThan(100);
  await page.waitForTimeout(400);

  // Focus mode: select a node and its real relationships appear with labels (in and out tinted differently), the
  // rest dims, the panel opens. Clicking empty canvas returns to the overview.
  await node(page, 'API server').click();
  await expect(page.getByTestId('flow-panel')).toBeVisible();
  await expect(page.getByTestId('flow-panel').getByLabel('Name')).toHaveValue('API server');
  await expect(node(page, 'AI agents (MCP)')).toHaveClass(/is-dim/);
  await expect(labels).toHaveCount(demo.edges.filter((e) => e.sourceId === idOf('API server') || e.targetId === idOf('API server')).length);
  await page.waitForTimeout(400);
  await shot(page, '03-focus-node');
  await page.locator('.react-flow__pane').click({ position: { x: 24, y: 24 } });
  await expect(page.getByTestId('flow-panel')).toHaveCount(0);
  await expect(labels).toHaveCount(0);

  // "Show all connections": every relationship with its label.
  await page.getByRole('button', { name: 'Show all connections' }).click();
  await expect(labels).toHaveCount(E);

  // Select a relationship (by its label): one of two between the same pair of nodes.
  // (its label may be a dot in a crowded view, so select the edge itself)
  await page.locator(`.react-flow__edge[data-id="${demo.edges.find((e) => e.label === 'writes and migrations')!.id}"]`).dispatchEvent('click');
  await expect(page.getByTestId('flow-panel').getByLabel('Label')).toHaveValue('writes and migrations');
  await page.waitForTimeout(400);
  await shot(page, '05-edge-selected');

  // Edit through the panel: rename the relationship label, it shows on the canvas and survives a reload.
  const label = page.getByTestId('flow-panel').getByLabel('Label');
  await label.fill('writes and runs migrations');
  await label.blur();
  await expect.poll(async () => (await api<{ edges: { label: string }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).edges.some((e) => e.label === 'writes and runs migrations')).toBe(true);

  // Filters: only reads and writes between modules and the database.
  await page.keyboard.press('Escape');
  await page.getByTestId('flow-filters').getByRole('button', { name: 'Reads', exact: true }).click();
  await page.getByTestId('flow-filters').getByRole('button', { name: 'Writes', exact: true }).click();
  await expect(labels).toHaveCount(demo.edges.filter((e) => e.type === 'reads' || e.type === 'writes').length);
  await page.waitForTimeout(300);
  await shot(page, '06-filters-reads-writes');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByTestId('flow-filters').getByRole('button', { name: 'Planned' }).click();
  await expect(page.getByTestId('flow-node')).toHaveCount(demo.nodes.filter((n) => n.status === 'planned').length);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByTestId('flow-node')).toHaveCount(N);
  await page.getByRole('button', { name: 'Overview' }).click();
  await expect(labels).toHaveCount(0);

  // Add a node through the UI.
  await page.getByRole('button', { name: 'Add node' }).first().click();
  await page.getByRole('dialog').getByRole('textbox').fill('Search index');
  await page.getByRole('dialog').getByRole('button', { name: 'Add node' }).click();
  await expect(node(page, 'Search index')).toBeVisible();
  await expect(page.getByTestId('flow-panel').getByLabel('Name')).toHaveValue('Search index');
  await expect.poll(async () => (await api<{ nodes: { name: string }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).nodes.length).toBe(N + 1);

  // Auto layout: every card is laid out afresh and saved.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Auto layout' }).click();
  await expect.poll(async () => (await api<{ layout: unknown[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).layout.length).toBe(N + 1);

  // Snap to grid (a graph setting every user sees): on, with 24px; nothing is grouped.
  await page.getByRole('button', { name: /^Grid/ }).click();
  await page.getByTestId('flow-snap-toggle').check();
  await page.getByRole('button', { name: '24', exact: true }).click();
  await expect.poll(async () => (await api<{ snapToGrid: boolean; gridSize: number }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).gridSize).toBe(24);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await shot(page, '09-snap-grid');

  // Floating edges: AI agents dropped straight below MCP connector, the connection runs straight down.
  await dragBelow(page, 'AI agents (MCP)', 'MCP connector', 76 + 36);
  await page.getByRole('button', { name: 'Show all connections' }).click();
  await page.waitForTimeout(600);
  await shot(page, '10-floating-edges');
  // Every label has its own free spot (or a dot): none sits on a card.
  await page.waitForTimeout(400);
  await shot(page, '12-label-placement');
  await page.getByRole('button', { name: 'Overview' }).click();

  // Cards fit their text (a long title wraps to two lines); a selected card shows resize handles.
  await node(page, 'Notes, tasks & workspaces').click();
  await page.waitForTimeout(500);
  await shot(page, '11-card-sizes');
  await page.keyboard.press('Escape');

  // A circle arrangement made with the circle pattern (what flow_arrange does): API server in the middle.
  const g0 = await api<{ nodes: { id: string; name: string }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token);
  const nid = (n: string) => g0.nodes.find((x) => x.name === n)!.id;
  await api(request, 'PUT', `/flow/graphs/${gid}/arrange`, user.token, {
    pattern: 'circle',
    centreNodeId: nid('API server'),
    nodeIds: g0.nodes.filter((n) => n.name !== 'API server').map((n) => n.id),
    origin: { x: 0, y: 0 },
  });
  await page.reload();
  await expect(page.getByTestId('flow-node')).toHaveCount(N + 1);
  await page.waitForTimeout(900);
  await shot(page, '13-circle-arrangement');

  // Dark theme.
  await page.evaluate(() => localStorage.setItem('noteapp.theme', 'dark'));
  await page.reload();
  await expect(page.getByTestId('flow-node')).toHaveCount(N + 1);
  await page.waitForTimeout(600);
  await node(page, 'Notes, tasks & workspaces').click();
  await page.waitForTimeout(500);
  await shot(page, '07-dark-focus-node');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await shot(page, '08-dark-overview');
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
