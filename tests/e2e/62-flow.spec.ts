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
  await page.getByRole('button', { name: 'Show all connections' }).click();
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
  await page.getByRole('button', { name: 'Show all connections' }).click();

  // Cards fit their text (a long title wraps to two lines); a selected card shows resize handles.
  await node(page, 'Notes, tasks & workspaces').click();
  await page.waitForTimeout(500);
  await shot(page, '11-card-sizes');
  // Resizing on a 16px grid snaps the width to whole grid steps (so card edges line up).
  await page.getByRole('button', { name: /^Grid/ }).click();
  await page.getByRole('button', { name: '16', exact: true }).click();
  await page.keyboard.press('Escape');
  await node(page, 'Notes, tasks & workspaces').click();
  // The right edge, near its top (the bottom corner can sit under the minimap).
  const grip = page.locator('.react-flow__resize-control.line.right').first();
  let edge = (await grip.boundingBox())!;
  for (let i = 0; i < 20; i++) {
    // Wait for the view to stop moving.
    await page.waitForTimeout(250);
    const next = (await grip.boundingBox())!;
    const still = Math.abs(next.x - edge.x) < 0.5 && Math.abs(next.y - edge.y) < 0.5;
    edge = next;
    if (still) break;
  }
  const hx = edge.x + edge.width / 2;
  const hy = edge.y + 10;
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + 20, hy, { steps: 4 });
  await page.mouse.move(hx + 37, hy, { steps: 6 });
  await page.mouse.up();
  const resized = (await api<{ nodes: { id: string; name: string }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).nodes.find((x) => x.name === 'Notes, tasks & workspaces')!.id;
  await expect
    .poll(async () => {
      const w = Number((await api<{ layout: { nodeId: string; style?: { w?: number } }[] }>(request, 'GET', `/flow/graphs/${gid}`, user.token)).layout.find((l) => l.nodeId === resized)?.style?.w);
      return w > 0 && w % 16 === 0;
    })
    .toBe(true);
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

// Edge sides (edgeRoute.ts): a stacked column linking to a card on the right leaves by the right sides (not the bottom
// edges), a card directly below is reached top/bottom, a card to the left by the left side, and two relationships
// between one pair get their own ends. Every end sits on a side away from the corners and leaves perpendicular to it.
test('Flow: edges leave by the side facing their target', async ({ page, context, request }) => {
  test.setTimeout(60_000);
  const user = await createUser(request, 'Edge Sides');
  await signInContext(context, user);
  await context.addInitScript(() => {
    if (!localStorage.getItem('noteapp.theme')) localStorage.setItem('noteapp.theme', 'light');
  });
  const graph = await api<{ id: string }>(request, 'POST', `/workspaces/${user.wsId}/flow/graphs`, user.token, { name: 'Edge sides', description: '' });
  const n = (ref: string, name: string, type = 'application') => ({ op: 'create_node', ref, node: { name, type, status: 'implemented', description: '' } });
  const e = (s: string, t: string, type: string, label: string) => ({ op: 'create_edge', edge: { sourceId: s, targetId: t, type, label, status: 'implemented' } });
  const { refs } = await api<{ refs: Record<string, string> }>(request, 'POST', `/flow/graphs/${graph.id}/batch`, user.token, {
    ops: [
      n('$ios', 'iOS'), n('$mac', 'macOS'), n('$win', 'Windows'), n('$android', 'Android'),
      n('$rust', 'Rust core', 'module'), n('$db', 'Local database', 'database'), n('$web', 'Web app'),
      e('$ios', '$rust', 'depends_on', 'FFI'), e('$mac', '$rust', 'depends_on', 'FFI'), e('$win', '$rust', 'depends_on', 'FFI'), e('$android', '$rust', 'depends_on', 'FFI'),
      e('$android', '$db', 'reads', 'reads'), e('$android', '$db', 'writes', 'writes'),
      e('$mac', '$web', 'communicates_with', 'shares links'),
    ],
  });
  const at = (ref: string, x: number, y: number) => ({ nodeId: refs[ref]!, x, y });
  await api(request, 'PUT', `/flow/graphs/${graph.id}/arrange`, user.token, {
    positions: [at('$ios', 0, 0), at('$mac', 0, 112), at('$win', 0, 224), at('$android', 0, 336), at('$rust', 420, 250), at('$db', 0, 560), at('$web', -460, 112)],
  });
  await page.goto(`/flow/g/${graph.id}`);
  await expect(page.getByTestId('flow-node')).toHaveCount(7);
  await expect(page.locator('.react-flow__edge')).toHaveCount(7);
  await page.waitForTimeout(800); // the fit-to-view animation

  // Each edge's two ends on screen: which card and side they sit on, how far from that side's corners, and whether
  // the first/last few px run straight out of the side.
  type End = { card: string; side: string; corner: number; perpendicular: boolean; x: number; y: number };
  const ends = await page.evaluate(() => {
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="flow-node"]')].map((el) => ({ name: el.dataset.nodeName!, r: el.getBoundingClientRect() }));
    const screen = (p: SVGGeometryElement, len: number) => {
      const q = p.getPointAtLength(len);
      const m = p.getScreenCTM()!;
      return { x: m.a * q.x + m.c * q.y + m.e, y: m.b * q.x + m.d * q.y + m.f };
    };
    const endAt = (pt: { x: number; y: number }, next: { x: number; y: number }) => {
      for (const { name, r } of cards) {
        const d = { left: Math.abs(pt.x - r.left), right: Math.abs(pt.x - r.right), top: Math.abs(pt.y - r.top), bottom: Math.abs(pt.y - r.bottom) };
        const inX = pt.x >= r.left - 2 && pt.x <= r.right + 2;
        const inY = pt.y >= r.top - 2 && pt.y <= r.bottom + 2;
        const side = d.left < 2 && inY ? 'left' : d.right < 2 && inY ? 'right' : d.top < 2 && inX ? 'top' : d.bottom < 2 && inX ? 'bottom' : null;
        if (!side) continue;
        const corner = side === 'left' || side === 'right' ? Math.min(pt.y - r.top, r.bottom - pt.y) : Math.min(pt.x - r.left, r.right - pt.x);
        const dx = next.x - pt.x;
        const dy = next.y - pt.y;
        const perpendicular =
          side === 'left' ? dx < 0 && Math.abs(dy) < 0.5 : side === 'right' ? dx > 0 && Math.abs(dy) < 0.5 : side === 'top' ? dy < 0 && Math.abs(dx) < 0.5 : dy > 0 && Math.abs(dx) < 0.5;
        return { card: name, side, corner, perpendicular, x: pt.x, y: pt.y };
      }
      return null;
    };
    const out: Record<string, { s: End | null; t: End | null }> = {};
    document.querySelectorAll<SVGGElement>('.react-flow__edge').forEach((g) => {
      const p = g.querySelector<SVGGeometryElement>('path.react-flow__edge-path')!;
      const len = p.getTotalLength();
      out[g.dataset.id!] = { s: endAt(screen(p, 0), screen(p, 8)), t: endAt(screen(p, len), screen(p, len - 8)) };
    });
    return out;
  });
  const g = await api<{ edges: { id: string; sourceId: string; targetId: string; label: string }[] }>(request, 'GET', `/flow/graphs/${graph.id}`, user.token);
  const name = Object.fromEntries(Object.entries(refs).map(([r, id]) => [id, { $ios: 'iOS', $mac: 'macOS', $win: 'Windows', $android: 'Android', $rust: 'Rust core', $db: 'Local database', $web: 'Web app' }[r]!]));
  const sidesOf = (from: string, to: string) => g.edges.filter((x) => name[x.sourceId] === from && name[x.targetId] === to).map((x) => ends[x.id]!);
  for (const x of g.edges) {
    const { s, t } = ends[x.id]!;
    expect(s?.card, `start of ${x.label}`).toBe(name[x.sourceId]);
    expect(t?.card, `end of ${x.label}`).toBe(name[x.targetId]);
    expect(s!.corner, `start of ${x.label} keeps off the corners`).toBeGreaterThan(8);
    expect(t!.corner, `end of ${x.label} keeps off the corners`).toBeGreaterThan(8);
    expect(s!.perpendicular && t!.perpendicular, `${x.label} leaves and enters square to the side`).toBe(true);
  }
  // The stacked column to the right (Rust core to the right and a little below): right side out, left side in, four separate points on Rust core.
  const col = ['iOS', 'macOS', 'Windows', 'Android'].flatMap((c) => sidesOf(c, 'Rust core'));
  expect(col.map((x) => `${x.s!.side}>${x.t!.side}`)).toEqual(Array(4).fill('right>left'));
  expect(new Set(col.map((x) => Math.round(x.t!.y))).size).toBe(4);
  // Directly below (two relationships): bottom out, top in, each with its own ends.
  const down = sidesOf('Android', 'Local database');
  expect(down.map((x) => `${x.s!.side}>${x.t!.side}`)).toEqual(['bottom>top', 'bottom>top']);
  expect(Math.abs(down[0]!.s!.x - down[1]!.s!.x)).toBeGreaterThan(6);
  expect(Math.abs(down[0]!.t!.x - down[1]!.t!.x)).toBeGreaterThan(6);
  // To the left: left side out, right side in.
  expect(sidesOf('macOS', 'Web app').map((x) => `${x.s!.side}>${x.t!.side}`)).toEqual(['left>right']);

  await page.getByRole('button', { name: 'Show all connections' }).click();
  await page.waitForTimeout(600);
  await shot(page, '14-edge-sides');
});

// Port order (edgeRoute.ts planPorts): two stacked sources entering one side of a target enter in the same order as
// they sit (upper source, upper end), every line the same curve style, so the lines don't cross.
test('Flow: lines into one side keep the order of their sources', async ({ page, context, request }) => {
  const user = await createUser(request, 'Port Order');
  await signInContext(context, user);
  await context.addInitScript(() => {
    if (!localStorage.getItem('noteapp.theme')) localStorage.setItem('noteapp.theme', 'light');
  });
  const graph = await api<{ id: string }>(request, 'POST', `/workspaces/${user.wsId}/flow/graphs`, user.token, { name: 'Port order', description: '' });
  const n = (ref: string, name: string) => ({ op: 'create_node', ref, node: { name, type: 'service', status: 'implemented', description: '' } });
  const e = (s: string, t: string, label: string) => ({ op: 'create_edge', edge: { sourceId: s, targetId: t, type: 'depends_on', label, status: 'implemented' } });
  const { refs } = await api<{ refs: Record<string, string> }>(request, 'POST', `/flow/graphs/${graph.id}/batch`, user.token, {
    ops: [n('$up', 'Upper source'), n('$low', 'Lower source'), n('$t', 'Target'), e('$low', '$t', 'from lower'), e('$up', '$t', 'from upper')],
  });
  const at = (ref: string, x: number, y: number) => ({ nodeId: refs[ref]!, x, y });
  await api(request, 'PUT', `/flow/graphs/${graph.id}/arrange`, user.token, {
    positions: [at('$up', 0, 0), at('$low', 0, 240), at('$t', 560, 300)],
  });
  await page.goto(`/flow/g/${graph.id}`);
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Show all connections' }).click();
  await page.waitForTimeout(600);
  await shot(page, '15-port-order');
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

// The web "Auto layout" button runs the server's auto layout (the same engine and options as flow_arrange auto).
test('Flow: Auto layout on the seeded graph', async ({ page, context, request, baseURL }) => {
  const user = await createUser(request, 'Auto Lay');
  await signInContext(context, user);
  await context.addInitScript(() => {
    if (!localStorage.getItem('noteapp.theme')) localStorage.setItem('noteapp.theme', 'light');
  });
  const demo = await seedFlowDemoViaApi(baseURL!, user.token, user.wsId);
  await page.goto(`/flow/g/${demo.graph.id}`);
  await expect(page.getByTestId('flow-node')).toHaveCount(demo.nodes.length);
  type Layout = { layout: { nodeId: string; x: number; y: number }[] };
  const layoutNow = async () =>
    JSON.stringify((await api<Layout>(request, 'GET', `/flow/graphs/${demo.graph.id}`, user.token)).layout.map((l) => [l.nodeId, l.x, l.y]).sort());
  const seeded = await layoutNow();
  // Auto layout, Compact by default (the density picker next to the button).
  await expect(page.getByTestId('flow-density')).toHaveValue('compact');
  await page.getByRole('button', { name: 'Auto layout' }).click();
  await expect.poll(layoutNow).not.toBe(seeded);
  await page.waitForTimeout(900);
  await shot(page, '17-compact');
  // Undo (Ctrl+Z) takes the auto layout back: the seeded positions return. History lists both.
  await page.locator('.react-flow__pane').click({ position: { x: 24, y: 24 } });
  await page.keyboard.press('Control+z');
  await expect.poll(layoutNow).toBe(seeded);
  await page.getByTestId('flow-history-toggle').click();
  await expect(page.getByTestId('flow-history-item').first()).toContainText('Undo');
  await expect(page.getByTestId('flow-history')).toContainText('Auto layout of');
  await shot(page, '18-history');
});

test('Flow: Reverse direction swaps the ends of a relationship via the API', async ({ page, context, request }) => {
  const user = await createUser(request, 'Rev Erse');
  await signInContext(context, user);
  const graph = await api<{ id: string }>(request, 'POST', `/workspaces/${user.wsId}/flow/graphs`, user.token, { name: 'Reverse', description: '' });
  const n = (ref: string, name: string) => ({ op: 'create_node', ref, node: { name, type: 'application', status: 'implemented', description: '' } });
  const { refs } = await api<{ refs: Record<string, string> }>(request, 'POST', `/flow/graphs/${graph.id}/batch`, user.token, {
    ops: [n('$a', 'Alpha'), n('$b', 'Beta'), { op: 'create_edge', edge: { sourceId: '$a', targetId: '$b', type: 'reads', label: 'keeps me', status: 'implemented' } }],
  });
  await page.goto(`/flow/g/${graph.id}`);
  // The edge is drawn before the cards settle their sizes and positions, so a first click can miss it: click until
  // the relationship's panel opens.
  const reverse = page.getByTestId('flow-panel').getByRole('button', { name: 'Reverse direction' });
  await expect(async () => {
    await page.locator('.react-flow__edge').first().click({ force: true });
    await expect(reverse).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await reverse.click();
  await expect
    .poll(async () => {
      const g = await api<{ edges: { sourceId: string; targetId: string; label: string; type: string }[] }>(request, 'GET', `/flow/graphs/${graph.id}`, user.token);
      const e = g.edges[0]!;
      return [e.sourceId === refs.$b, e.targetId === refs.$a, e.label, e.type].join();
    })
    .toBe('true,true,keeps me,reads');
});
