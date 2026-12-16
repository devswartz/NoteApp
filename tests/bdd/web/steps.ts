// The web BDD step registry (docs/testing/bdd.md, sections 5 and 8): vocabulary step id -> code that drives the app.
// Each scenario gets a fresh account with the sample data (POST /api/__test/bdd-fixture, server/bddFixture.ts, only on a
// server started with E2E_TEST_HOOKS=1 and a non-production NODE_ENV) and signs in by seeding its refresh token, as
// tests/e2e/helpers.ts signInContext does. Elements are found by role and name where the app has them, else by the class
// names the e2e suite uses (tests/e2e/helpers.ts). A step id missing here reports the scenario pending.
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import type { World } from './runtime';

export type StepFn = (world: World, ...args: string[]) => Promise<void> | void;

const REFRESH_KEY = 'noteapp.refreshToken';
const LOCKED_NOTES_PASSWORD = 'bdd-locked-notes-1';

/** features/fixtures: the scenarios' own (bdd.yml checks features_ref out into .bdd/), else this checkout's. */
export function fixturesDir(): string {
  const cands = [process.env.NV_BDD_FIXTURES, '.bdd/features/fixtures', 'features/fixtures'].filter(Boolean) as string[];
  return path.resolve(cands.find((d) => fs.existsSync(path.join(d, 'sample-data.json'))) ?? 'features/fixtures');
}

interface Seeded {
  user: { id: string; name: string; email: string };
  accessToken: string;
  refreshToken: string;
  workspaceId: string;
  ids: Record<string, string>;
}

interface State {
  fx: Seeded;
  /** Page title → real page id (the sample data's pages). */
  pages: Map<string, string>;
  picks: string[];
  strokes: number;
}

const state = (w: World): State => {
  const s = w.noted.bdd as State | undefined;
  if (!s) throw new Error('the scenario has no sample data (step "I am signed in with sample data" first)');
  return s;
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (s: string) => new RegExp(`^\\s*${esc(s)}\\s*$`);

// ── Elements ──

const ribbon = (page: Page) => page.getByRole('toolbar', { name: 'Ribbon' });
const topbar = (page: Page) => page.locator('.page-topbar');
const pagesPanel = (page: Page) => page.locator('.pages-panel');
const pageRow = (page: Page, title: string) => pagesPanel(page).locator('.page-row').filter({ has: page.locator('.sb-label', { hasText: exact(title) }) });
const sectionRow = (page: Page, name: string) => page.locator('.sec-row').filter({ has: page.locator('.sb-label', { hasText: exact(name) }) });
const editors = (page: Page) => page.locator('.canvas-box .ProseMirror');
const boxWith = (page: Page, text: string) => page.locator('.canvas-box').filter({ has: page.locator('.ProseMirror', { hasText: text }) }).first();
const taskTitle = (page: Page, title: string) => page.locator(`.task-ref-title[data-value="${title.replace(/"/g, '\\"')}"]`).first();
const taskRef = (page: Page, title: string) =>
  page.locator('.task-ref').filter({ has: page.locator(`.task-ref-title[data-value="${title.replace(/"/g, '\\"')}"]`) }).first();
const taskCheck = (page: Page, title: string) => taskRef(page, title).locator('.task-check').first();
const bell = (page: Page) => page.locator('.bell-btn:visible').first();
const inbox = (page: Page) => page.locator('.inbox-pop');
const inboxRow = (page: Page, text: string) => inbox(page).locator('.inbox-item').filter({ hasText: text });
// Menus: role="menu" lists, and the Dropdown popovers (the page "⋯" menu: a .popover with menuitems, no menu role).
const openMenu = (page: Page) => page.locator('[role="menu"]:visible, .popover:visible:has([role="menuitem"])').last();
const menuItem = (page: Page, label: string) => openMenu(page).getByRole('menuitem', { name: new RegExp(`^\\s*${esc(label)}`) }).first();
/** An entry of the main navigation by its label: the rail's views and suite modules, or the phone tab bar's tabs. */
const navEntry = (page: Page, label: string) =>
  page
    .locator('.rail .rail-views .rail-btn:visible, .tabbar .tab:visible')
    .filter({ has: page.locator('span', { hasText: exact(label) }) });
const resizer = (page: Page, which: string) =>
  page.getByRole('separator', { name: which === 'sidebar' ? 'Resize sidebar' : which === 'pages panel' ? 'Resize pages panel' : which });

/** The page id in the address bar. */
const currentPageId = (page: Page) => page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? null;

/** Lets the editor take in a caret move (tests/e2e/helpers.ts settleCaret). */
const settle = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

/** The open page is up: its title (or its lock screen), and for an editable page the live connection. */
async function pageReady(page: Page) {
  await expect(page.locator('.page-title, .lock-screen').first()).toBeVisible({ timeout: 15_000 });
  if (await page.locator('.lock-screen').count()) return;
  await expect(page.locator('.sync-live')).toBeAttached({ timeout: 15_000 });
}

/** Counts from the page's doc on the server (test-only GET /api/__test/bdd-page/:id). */
async function serverCounts(w: World): Promise<{ ink: number; boxes: number; printouts: number }> {
  const id = currentPageId(w.page);
  if (!id) throw new Error('no page is open');
  const res = await w.page.request.get(`/api/__test/bdd-page/${id}`);
  if (!res.ok()) throw new Error(`bdd-page ${id}: ${res.status()} ${await res.text()}`);
  return res.json();
}

/** Click at the end of the visible text `text` (the last character's right edge), as a user would. */
async function clickTextEnd(page: Page, scope: Locator, text: string) {
  const at = await scope.evaluate((root, t) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const s = n.textContent ?? '';
      const i = s.indexOf(t);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i + t.length - 1);
      r.setEnd(n, i + t.length);
      const rect = [...r.getClientRects()].pop() ?? r.getBoundingClientRect();
      (n.parentElement ?? (root as HTMLElement)).scrollIntoView({ block: 'center' });
      const after = [...r.getClientRects()].pop() ?? r.getBoundingClientRect();
      return { x: after.right - 1, y: after.top + after.height / 2, ok: rect.width >= 0 };
    }
    return null;
  }, text);
  if (!at) throw new Error(`no text "${text}" on the page`);
  await page.mouse.click(at.x, at.y);
  await settle(page);
}

/** The text lines of a box: its paragraphs and headings, in order (list items and table cells hold paragraphs too). */
const boxLines = (box: Locator) =>
  box.locator('.ProseMirror').first().evaluate((pm) => [...pm.querySelectorAll('p, h1, h2, h3, h4, h5, h6')].map((e) => (e.textContent ?? '').replace(/​/g, '')));

async function openSection(page: Page, name: string) {
  const row = sectionRow(page, name).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(pagesPanel(page).locator('.panel-title')).toHaveText(exact(name));
}

async function openPage(w: World, title: string) {
  const { page } = w;
  const row = pageRow(page, title).first();
  if (await row.isVisible().catch(() => false)) await row.click();
  else {
    const id = state(w).pages.get(title);
    if (!id) throw new Error(`no page "${title}" in the page list or the sample data`);
    await page.goto(`/w/${state(w).fx.workspaceId}/p/${id}`);
  }
  // The page's title field, or a locked page's lock screen, shows the title (both checked together: while the page changes,
  // neither may be there for a moment, so deciding on one of them early raced the switch).
  await expect
    .poll(
      async () => {
        const field = page.locator('.page-title');
        if ((await field.count()) && (await field.first().inputValue().catch(() => null)) === title) return true;
        const lock = page.locator('.lock-screen .lock-title');
        return (await lock.count()) > 0 && ((await lock.first().textContent().catch(() => null)) ?? '').trim() === title;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  await pageReady(page);
}

/** Read twice, 250 ms apart, until the value stops changing. */
async function still<T>(read: () => Promise<T>): Promise<T> {
  let last = await read();
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const v = await read();
    if (JSON.stringify(v) === JSON.stringify(last)) return v;
    last = v;
  }
  return last;
}

const scrollTop = (page: Page) => page.locator('.page-scroll').first().evaluate((e) => Math.round(e.scrollTop));
const resizerWidth = async (page: Page, which: string) => Number(await resizer(page, which).getAttribute('aria-valuenow'));

const RIBBON_NAMES: Record<string, RegExp> = {
  Task: /^Task$/,
  'Task menu': /^Task menu$/,
  Bullets: /^Bulleted list/,
  Numbering: /^Numbered list/,
  Table: /^Table$/,
  Image: /^Image$/,
};


// ── Tasks view ──
const TASK_VIEWS: Record<string, string> = { 'My Tasks': 'my', Today: 'today', Upcoming: 'upcoming', 'All tasks': 'all', Team: 'team' };
const TASK_GROUPS: Record<string, string> = { None: 'none', 'Due date': 'due', Assignee: 'assignee', Team: 'team', Page: 'note', 'Workspace & page': 'place', Priority: 'priority' };
const taskGroup = (page: Page, title: string) => page.locator('section.task-group').filter({ has: page.locator('.group-title .group-label', { hasText: exact(title) }) }).first();
const groupChevron = (page: Page, title: string) => taskGroup(page, title).locator('.group-title .group-chevron');

export const steps: Record<string, StepFn> = {
  // ── Tasks view ──
  'tasks.open_grouped': async (w, view, group) => {
    const v = TASK_VIEWS[view];
    const g = TASK_GROUPS[group];
    if (!v || !g) throw new Error(`unknown Tasks view "${view}" or group "${group}"`);
    await w.page.goto(`/w/${state(w).fx.workspaceId}/tasks/${v}`);
    await expect(w.page.locator('section.task-group').first()).toBeVisible({ timeout: 15_000 });
    // Group by is a ribbon menu (it stays open while an option is picked).
    await ribbon(w.page).getByRole('button', { name: 'Group by' }).click();
    await w.page.getByRole('menuitem', { name: group, exact: true }).click();
    await w.page.keyboard.press('Escape');
    expect(g).toBeTruthy();
  },
  'tasks.click_group_heading': async (w, title) => {
    await taskGroup(w.page, title).locator('.group-title .group-label').click();
  },
  'tasks.click_group_chevron': async (w, title) => {
    await groupChevron(w.page, title).click();
  },
  'tasks.group_folded': async (w, title) => {
    await expect(groupChevron(w.page, title)).toHaveAttribute('aria-expanded', 'false');
    await expect(taskGroup(w.page, title).locator('.task-row')).toHaveCount(0);
  },
  'tasks.group_open': async (w, title) => {
    await expect(groupChevron(w.page, title)).toHaveAttribute('aria-expanded', 'true');
  },
  'tasks.group_shows': async (w, title, task) => {
    await expect(taskGroup(w.page, title).locator('.task-row').filter({ hasText: task })).toBeVisible();
  },
  'tasks.group_hides': async (w, title, task) => {
    await expect(taskGroup(w.page, title).locator('.task-row').filter({ hasText: task })).toHaveCount(0);
  },
  'tasks.group_count': async (w, title, n) => {
    await expect(taskGroup(w.page, title).locator('.group-title .group-count')).toHaveText(String(n));
  },

  // ── App ──
  'app.signed_in_sample': async (w) => {
    const { page, context } = w;
    const res = await page.request.post('/api/__test/bdd-fixture');
    if (!res.ok()) throw new Error(`POST /api/__test/bdd-fixture → ${res.status()} ${await res.text()} (the server needs E2E_TEST_HOOKS=1 and NODE_ENV=test)`);
    const fx = (await res.json()) as Seeded;
    const sample = JSON.parse(fs.readFileSync(path.join(fixturesDir(), 'sample-data.json'), 'utf8')) as {
      notebooks: { sections: { pages: { id: string; title: string }[] }[] }[];
    };
    const pages = new Map<string, string>();
    for (const nb of sample.notebooks) for (const s of nb.sections) for (const p of s.pages) if (fx.ids[p.id]) pages.set(p.title, fx.ids[p.id]);
    const st: State = { fx, pages, picks: [], strokes: 0 };
    w.noted.bdd = st;
    await context.addInitScript(
      ([key, token]) => {
        try {
          if (!localStorage.getItem(key)) localStorage.setItem(key, token);
          localStorage.setItem('noteapp.flags.ink', '1'); // the ink tools (tests/e2e/61-ink.spec.ts)
        } catch {
          /* storage unavailable */
        }
      },
      [REFRESH_KEY, fx.refreshToken] as const,
    );
    // Every open-file dialog takes the next "the file picker will return" file.
    page.on('filechooser', (fc) => {
      const next = st.picks.shift();
      if (next) void fc.setFiles(path.join(fixturesDir(), next));
    });
    await page.goto(`/w/${fx.workspaceId}/p/${pages.get('Welcome')}`);
    await pageReady(page);
  },
  'app.restart': async (w) => {
    await w.page.reload();
    await expect(w.page.locator('.rail, .sidebar').first()).toBeVisible({ timeout: 15_000 });
    if (currentPageId(w.page)) await pageReady(w.page);
  },
  'files.next_pick': (w, file) => {
    if (!fs.existsSync(path.join(fixturesDir(), file))) throw new Error(`no fixture file "${file}" in ${fixturesDir()}`);
    state(w).picks.push(file);
  },

  // ── Navigation ──
  'nav.open_notebook': async (w, name) => {
    const btn = w.page.locator('.nb-picker-btn');
    await expect(btn).toBeVisible();
    if ((await btn.innerText()).includes(name)) return;
    await btn.click();
    await w.page.locator('.nb-menu').getByRole('menuitem', { name: exact(name) }).first().click();
    await expect(btn).toContainText(name);
  },
  'nav.open_section': async (w, name) => openSection(w.page, name),
  'nav.open_page': async (w, title) => openPage(w, title),
  'nav.sidebar_has_notebook': async (w, name) => {
    await expect(w.page.locator('.nb-picker-btn')).toContainText(name);
  },
  'nav.page_list_has': async (w, title) => {
    await expect(pageRow(w.page, title).first()).toBeVisible();
  },
  'nav.page_list_lacks': async (w, title) => {
    await expect(pageRow(w.page, title)).toHaveCount(0);
  },
  'nav.page_is_open': async (w, title) => {
    await expect(w.page.locator('.page-title')).toHaveValue(title, { timeout: 15_000 });
  },
  'nav.shows_entry': async (w, label) => {
    await expect(navEntry(w.page, label).first()).toBeVisible({ timeout: 15_000 });
  },
  'nav.lacks_entry': async (w, label) => {
    // Settled first: the navigation is up (its Notes entry), and the app has had /api/health's features (module entries
    // appear only once they are known), so an entry that would come late can't pass this by not being there yet.
    await expect(navEntry(w.page, 'Notes').first()).toBeVisible({ timeout: 15_000 });
    await w.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    await expect(navEntry(w.page, label)).toHaveCount(0);
  },

  // ── Pages ──
  'page.create': async (w) => {
    const before = w.page.url();
    await pagesPanel(w.page).getByRole('button', { name: 'New page', exact: true }).first().click();
    await expect.poll(() => w.page.url() !== before && !!currentPageId(w.page), { timeout: 15_000 }).toBe(true);
    await expect(w.page.locator('.page-title')).toBeVisible({ timeout: 15_000 });
  },
  'page.set_title': async (w, title) => {
    const t = w.page.locator('.page-title');
    await t.click();
    await t.fill(title);
    await t.press('Enter');
    await expect(t).toHaveValue(title);
  },
  'page.rename_in_list': async (w, from, to) => {
    const row = pageRow(w.page, from).first();
    await row.locator('.sb-label').click({ button: 'right' });
    await menuItem(w.page, 'Rename').click();
    const input = pagesPanel(w.page).getByRole('textbox', { name: 'New name' });
    await input.fill(to);
    await input.press('Enter');
  },
  'page.open_menu': async (w) => {
    await topbar(w.page).getByRole('button', { name: 'Page options' }).click();
    await expect(openMenu(w.page)).toBeVisible();
  },
  'page.saved': async (w) => {
    await expect(topbar(w.page).locator('.save-saved')).toBeVisible({ timeout: 15_000 });
  },
  'page.printouts': async (w, n) => {
    await expect.poll(async () => (await serverCounts(w)).printouts, { timeout: 30_000 }).toBe(Number(n));
  },
  'page.picture_boxes': async (w, n) => {
    await expect(w.page.locator('.canvas-box.picture-box')).toHaveCount(Number(n));
  },

  // ── Workspaces, moving a notebook ──
  'ws.add': async (w, name) => {
    const res = await w.page.request.post('/api/workspaces', { headers: { authorization: `Bearer ${state(w).fx.accessToken}` }, data: { name } });
    if (!res.ok()) throw new Error(`POST /api/workspaces → ${res.status()} ${await res.text()}`);
    await w.page.reload();
    await expect(w.page.locator('.nb-picker-btn')).toBeVisible({ timeout: 15_000 });
    if (currentPageId(w.page)) await pageReady(w.page);
  },
  'nb.open_menu': async (w) => {
    await w.page.locator('.nb-picker').first().click({ button: 'right' });
    await expect(openMenu(w.page)).toBeVisible();
  },
  'move.pick_workspace': async (w, name) => {
    const dlg = w.page.getByRole('dialog');
    await dlg.getByRole('listbox', { name: 'Workspaces' }).getByRole('option', { name: exact(name) }).click();
    await expect(dlg.getByRole('button', { name: 'Move notebook' })).toBeVisible({ timeout: 15_000 });
  },
  'move.says': async (w, text) => {
    await expect(w.page.getByRole('dialog')).toContainText(text);
  },
  'move.confirm': async (w) => {
    await w.page.getByRole('dialog').getByRole('button', { name: 'Move notebook' }).click();
    await expect(w.page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 });
  },
  'move.notebook_in': async (w, nb, ws) => {
    const page = w.page;
    await page.locator('.nb-picker-btn').click();
    const group = page.locator('.nb-menu .nb-ws-group').filter({ has: page.locator('.nb-ws-name', { hasText: exact(ws) }) });
    await expect(group).toHaveCount(1, { timeout: 15_000 });
    if (await group.evaluate((e) => e.classList.contains('is-closed'))) await group.locator('.nb-ws-head').click();
    await expect(group.locator('.nb-option').getByRole('menuitem', { name: new RegExp(`^\\s*${esc(nb)}`) }).first()).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
  },

  'nb.drag_over_ws': async (w, nb, ws) => {
    const page = w.page;
    await page.locator('.nb-picker-btn').click();
    const group = (name: string) => page.locator('.nb-menu .nb-ws-group').filter({ has: page.locator('.nb-ws-name', { hasText: exact(name) }) });
    const row = page.locator('.nb-menu .nb-option').filter({ has: page.getByRole('menuitem', { name: new RegExp(`^\s*${esc(nb)}`) }) }).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    const from = (await row.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 8, { steps: 4 });
    const to = (await group(ws).locator('.nb-ws-head').boundingBox())!;
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  },
  'ws.drop_target': async (w, ws) => {
    await expect(w.page.locator('.nb-menu .nb-ws-group.is-drop').filter({ has: w.page.locator('.nb-ws-name', { hasText: exact(ws) }) })).toHaveCount(1);
  },
  'ws.not_drop_target': async (w, ws) => {
    await expect(w.page.locator('.nb-menu .nb-ws-group.is-drop').filter({ has: w.page.locator('.nb-ws-name', { hasText: exact(ws) }) })).toHaveCount(0);
  },
  'move.none': async (w) => {
    await expect(w.page.getByRole('dialog')).toHaveCount(0);
  },

  // ── Menus ──
  'menu.choose': async (w, label) => {
    await menuItem(w.page, label).click();
  },
  'menu.has': async (w, label) => {
    await expect(menuItem(w.page, label)).toBeVisible();
  },
  'menu.lacks': async (w, label) => {
    await expect(openMenu(w.page)).toBeVisible();
    await expect(openMenu(w.page).getByRole('menuitem', { name: new RegExp(`^\\s*${esc(label)}`) })).toHaveCount(0);
  },

  // ── Ribbon ──
  'ribbon.click': async (w, name) => {
    const btn = ribbon(w.page).getByRole('button', { name: RIBBON_NAMES[name] ?? exact(name) }).first();
    await expect(btn).toBeVisible();
    await expect(btn).not.toHaveAttribute('aria-disabled', 'true');
    await btn.click();
  },

  // ── Editing ──
  'edit.click_end_of_text': async (w, text) => {
    await clickTextEnd(w.page, editors(w.page).filter({ hasText: text }).first(), text);
    await expect(w.page.locator('.canvas-box .ProseMirror:focus')).toHaveCount(1);
  },
  'edit.caret_line_start': async (w, n, text) => {
    const box = boxWith(w.page, text);
    const line = box.locator('.ProseMirror').first().locator('p, h1, h2, h3, h4, h5, h6').nth(Number(n) - 1);
    const r = (await line.boundingBox())!;
    await w.page.mouse.click(r.x + 2, r.y + r.height / 2);
    await settle(w.page);
    await w.page.keyboard.press('Home');
    await settle(w.page);
    await expect(w.page.locator('.canvas-box .ProseMirror:focus')).toHaveCount(1);
  },
  'edit.click_after_image': async (w) => {
    const img = w.page.locator('.canvas-box .ProseMirror img').first();
    await img.scrollIntoViewIfNeeded();
    const r = (await img.boundingBox())!;
    await w.page.mouse.click(r.x + r.width + 24, r.y + r.height - 4);
    await settle(w.page);
    await expect(w.page.locator('.canvas-box .ProseMirror:focus')).toHaveCount(1);
  },
  'edit.click_beside_image': async (w) => {
    const img = w.page.locator('.canvas-box .ProseMirror img').first();
    await img.scrollIntoViewIfNeeded();
    const r = (await img.boundingBox())!;
    await w.page.mouse.click(r.x + r.width + 120, r.y + r.height / 2);
    await settle(w.page);
    // The caret is in a new box, not in the picture's.
    await expect(w.page.locator('.canvas-box:not(:has(img)) .ProseMirror:focus')).toHaveCount(1);
  },

  // ── Pictures (images phase B: picture boxes) ──
  'image.float': async (w) => {
    const img = w.page.locator('.canvas-box .ProseMirror img').first();
    await img.scrollIntoViewIfNeeded();
    await img.click();
    await settle(w.page);
    const btn = w.page.getByTestId('image-float');
    await expect(btn).toBeVisible();
    await btn.click();
    await settle(w.page);
  },
  'image.put_back': async (w) => {
    const img = w.page.locator('.canvas-box.picture-box .ProseMirror img').first();
    await img.scrollIntoViewIfNeeded();
    await img.click();
    await settle(w.page);
    const btn = w.page.getByTestId('image-put-back');
    await expect(btn).toBeVisible();
    await btn.click();
    await settle(w.page);
  },
  'image.drag_to_canvas': async (w) => {
    const img = w.page.locator('.canvas-box .ProseMirror img').first();
    await img.scrollIntoViewIfNeeded();
    const measure = async () => {
      let low = 0;
      for (const b of await w.page.locator('.canvas-box').all()) {
        const bb = await b.boundingBox();
        if (bb) low = Math.max(low, bb.y + bb.height);
      }
      return { r: (await img.boundingBox())!, lowest: low };
    };
    let { r, lowest } = await measure();
    // Keep the drop point on screen (the drag reads what is under the pointer): scroll the page up under it if needed.
    const viewH = w.page.viewportSize()?.height ?? 720;
    const over = lowest + 200 + r.height - (viewH - 20);
    if (over > 0) {
      await w.page.evaluate((dy) => {
        const s = document.querySelector('.page-scroll');
        if (s) s.scrollBy(0, dy);
        else window.scrollBy(0, dy);
      }, over);
      await settle(w.page);
      ({ r, lowest } = await measure());
    }
    const from = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    // The picture's top ends up ~200 px below the lowest box (its centre moves by the same amount as the pointer).
    const to = { x: from.x, y: lowest + 200 + r.height / 2 };
    await w.page.mouse.move(from.x, from.y);
    await w.page.mouse.down();
    await w.page.mouse.move(from.x + 3, from.y + 3);
    await w.page.mouse.move(to.x, to.y, { steps: 12 });
    await w.page.mouse.up();
    await settle(w.page);
  },
  'edit.leave_boxes': async (w) => {
    await w.page.keyboard.press('Escape');
    await w.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  },
  'edit.type': async (w, text) => {
    await w.page.keyboard.type(text);
  },
  'edit.press': async (w, key) => {
    // Mod = Ctrl on web/Windows/Android, Cmd on Mac (features/vocabulary.json)
    await w.page.keyboard.press(key.replace(/\bMod\+/g, 'ControlOrMeta+'));
    await settle(w.page);
  },
  'edit.page_contains': async (w, text) => {
    await expect(w.page.locator('.page-scroll').first()).toContainText(text, { timeout: 15_000 });
  },
  'edit.page_lacks': async (w, text) => {
    await expect(w.page.locator('.page-scroll').first()).not.toContainText(text);
  },
  'edit.box_line_count': async (w, text, n) => {
    await expect.poll(async () => (await boxLines(boxWith(w.page, text))).length).toBe(Number(n));
  },
  'edit.box_line_reads': async (w, n, text, reads) => {
    await expect.poll(async () => (await boxLines(boxWith(w.page, text)))[Number(n) - 1]).toBe(reads);
  },
  'edit.line_after_image': async (w, reads) => {
    await expect
      .poll(() =>
        w.page.locator('.canvas-box .ProseMirror img').first().evaluate((img) => {
          const pm = img.closest('.ProseMirror')!;
          let block: Element | null = img;
          while (block && block.parentElement !== pm) block = block.parentElement;
          // The line after the image: text after it in its own block (an inline image), else the next block with text (a block
          // image can be followed by empty widget/gap elements).
          const zw = /[​﻿]/g;
          const r = document.createRange();
          r.setStartAfter(img);
          if (block) r.setEnd(block, block.childNodes.length);
          const own = block ? r.toString().replace(zw, '').trim() : '';
          if (own) return own;
          let next = block?.nextElementSibling ?? null;
          while (next && !(next.textContent ?? '').replace(zw, '').trim()) next = next.nextElementSibling;
          return (next?.textContent ?? '').replace(zw, '').trim();
        }),
      )
      .toBe(reads);
  },
  'edit.no_box_focused': async (w) => {
    await expect(w.page.locator('.canvas-box .ProseMirror:focus, .task-ref-title:focus')).toHaveCount(0);
  },
  'edit.count_text_boxes': async (w, n) => {
    await expect(w.page.locator('.canvas-box:not(.is-ready)')).toHaveCount(Number(n));
  },
  'edit.count_bullets': async (w, n) => {
    await expect(w.page.locator('.canvas-box .ProseMirror ul:not([data-type="taskList"]) > li')).toHaveCount(Number(n));
  },
  'edit.count_numbered': async (w, n) => {
    await expect(w.page.locator('.canvas-box .ProseMirror ol > li')).toHaveCount(Number(n));
  },
  'edit.count_tables': async (w, n) => {
    await expect(w.page.locator('.canvas-box .ProseMirror table')).toHaveCount(Number(n));
  },
  'edit.count_images': async (w, n) => {
    await expect(w.page.locator('.canvas-box .ProseMirror img')).toHaveCount(Number(n), { timeout: 15_000 });
  },

  // ── Tasks ──
  'task.shown': async (w, title) => {
    await expect(taskTitle(w.page, title)).toBeVisible({ timeout: 15_000 });
  },
  'task.count': async (w, n) => {
    await expect(w.page.locator('.canvas-box .task-ref:not(.is-missing)')).toHaveCount(Number(n));
  },
  'task.click_checkbox': async (w, title) => {
    await taskCheck(w.page, title).click();
  },
  'task.press_checkbox': async (w, title) => {
    const check = taskCheck(w.page, title);
    await check.scrollIntoViewIfNeeded();
    const r = (await check.boundingBox())!;
    await w.page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await w.page.mouse.down();
  },
  'task.release': async (w) => {
    await w.page.mouse.up();
  },
  'task.done': async (w, title) => {
    await expect(taskCheck(w.page, title)).toHaveAttribute('aria-checked', 'true');
  },
  'task.not_done': async (w, title) => {
    // Hold for a moment first: a tick on the press would show by then.
    await w.page.waitForTimeout(400);
    await expect(taskCheck(w.page, title)).toHaveAttribute('aria-checked', 'false');
  },
  'task.click_title_end': async (w, title) => {
    const t = taskTitle(w.page, title);
    await t.scrollIntoViewIfNeeded();
    const at = await t.evaluate((el: HTMLTextAreaElement) => {
      const cs = getComputedStyle(el);
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const r = el.getBoundingClientRect();
      const w = ctx.measureText(el.value).width;
      const x = r.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth) + Math.min(w, r.width - 4) - 1;
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
      return { x, y: r.top + parseFloat(cs.paddingTop) + lh / 2 };
    });
    await w.page.mouse.click(at.x, at.y);
  },
  'task.caret_in_title': async (w, title) => {
    await expect
      .poll(() =>
        taskTitle(w.page, title).evaluate((el: HTMLTextAreaElement) => document.activeElement === el && el.selectionStart === el.value.length && el.selectionEnd === el.value.length),
      )
      .toBe(true);
  },
  'task.scroll_into_view': async (w, title) => {
    await taskRef(w.page, title).scrollIntoViewIfNeeded();
    await still(() => scrollTop(w.page));
  },
  'page.note_scroll': async (w) => {
    w.noted.scroll = await still(() => scrollTop(w.page));
  },
  'page.scroll_unchanged': async (w) => {
    await w.page.waitForTimeout(500);
    const now = await still(() => scrollTop(w.page));
    expect(Math.abs(now - (w.noted.scroll as number))).toBeLessThanOrEqual(2);
  },
  'page.badge': async (w, n) => {
    await expect(topbar(w.page).locator('.panel-toggle[title="Tasks on this page"] .panel-badge')).toHaveText(String(n), { timeout: 15_000 });
  },
  'page.badge_none': async (w) => {
    await expect(topbar(w.page).locator('.panel-toggle[title="Tasks on this page"] .panel-badge')).toHaveCount(0, { timeout: 15_000 });
  },

  // ── Notifications ──
  'inbox.open': async (w) => {
    await bell(w.page).click();
    await expect(inbox(w.page)).toBeVisible();
  },
  'inbox.bell_unread': async (w, n) => {
    await expect(bell(w.page).locator('.bell-badge')).toHaveText(String(n), { timeout: 15_000 });
  },
  'inbox.bell_none': async (w) => {
    await expect(bell(w.page).locator('.bell-badge')).toHaveCount(0, { timeout: 15_000 });
  },
  'inbox.mark_all': async (w) => {
    await inbox(w.page).getByRole('button', { name: 'Mark all read' }).click();
  },
  'inbox.clear_read': async (w) => {
    await inbox(w.page).getByRole('button', { name: 'Clear read' }).click();
  },
  'inbox.show_read': async (w) => {
    await inbox(w.page).getByRole('button', { name: /^Show read/ }).click();
  },
  'inbox.dismiss': async (w, text) => {
    const row = inboxRow(w.page, text).first();
    await row.hover();
    await row.getByRole('button', { name: 'Dismiss' }).click();
  },
  'inbox.shows': async (w, text) => {
    await expect(inboxRow(w.page, text).first()).toBeVisible({ timeout: 15_000 });
  },
  'inbox.lacks': async (w, text) => {
    await expect(inbox(w.page)).toBeVisible();
    await expect(inboxRow(w.page, text)).toHaveCount(0, { timeout: 15_000 });
  },

  // ── Locked pages ──
  'lock.is_locked': async (w) => {
    await expect(w.page.getByRole('region', { name: 'Locked page' })).toBeVisible({ timeout: 15_000 });
  },
  'lock.unlock': async (w) => {
    const region = w.page.getByRole('region', { name: 'Locked page' });
    await region.getByLabel('Locked-notes password').fill(LOCKED_NOTES_PASSWORD);
    await region.getByLabel('Locked-notes password').press('Enter');
    await expect(region).toHaveCount(0, { timeout: 15_000 });
    await pageReady(w.page);
  },

  // ── Layout ──
  'layout.note_width': async (w, which) => {
    w.noted[`width:${which}`] = await resizerWidth(w.page, which);
  },
  'layout.drag_resizer': async (w, which, px) => {
    const r = (await resizer(w.page, which).boundingBox())!;
    const x = r.x + r.width / 2;
    const y = r.y + Math.min(r.height / 2, 300);
    await w.page.mouse.move(x, y);
    await w.page.mouse.down();
    await w.page.mouse.move(x + Number(px), y, { steps: 10 });
    await w.page.mouse.up();
  },
  'layout.wider_by': async (w, which, px) => {
    await expect.poll(() => resizerWidth(w.page, which)).toBe((w.noted[`width:${which}`] as number) + Number(px));
  },
  'layout.width_as_noted': async (w, which) => {
    await expect.poll(() => resizerWidth(w.page, which)).toBe(w.noted[`width:${which}`] as number);
  },

  // ── Multi-page selection ──
  'pages.select_add': async (w, title) => {
    await pageRow(w.page, title).first().click({ modifiers: ['Control'] });
  },
  'pages.selected_count': async (w, n) => {
    await expect(pagesPanel(w.page).locator('.page-row.is-multi')).toHaveCount(Number(n));
  },
  'pages.drag_selection': async (w, name) => {
    const sel = pagesPanel(w.page).locator('.page-row.is-multi').first();
    const from = (await sel.boundingBox())!;
    await w.page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await w.page.mouse.down();
    await w.page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 4 });
    // The sidebar grows a Favourites drop heading once a drag starts: measure the target only now.
    const to = (await sectionRow(w.page, name).first().boundingBox())!;
    await w.page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await w.page.mouse.up();
  },

  // ── Ink ──
  'ink.start': async (w) => {
    await w.page.getByTestId('ink-toolbar').getByRole('button', { name: 'Pen', exact: true }).click();
    await expect(w.page.getByTestId('canvas-surface')).toHaveClass(/ink-active/);
  },
  'ink.stroke': async (w) => {
    const st = state(w);
    const k = st.strokes++;
    const s = (await w.page.getByTestId('canvas-surface').boundingBox())!;
    const y = 300 + k * 70;
    await w.page.mouse.move(s.x + 420, s.y + y);
    await w.page.mouse.down();
    await w.page.mouse.move(s.x + 530, s.y + y + 30, { steps: 10 });
    await w.page.mouse.move(s.x + 640, s.y + y, { steps: 10 });
    await w.page.mouse.up();
  },
  'ink.stop': async (w) => {
    await w.page.getByTestId('ink-toolbar').getByRole('button', { name: 'Select and type' }).click();
    await expect(w.page.getByTestId('canvas-surface')).not.toHaveClass(/ink-active/);
  },
  'ink.count': async (w, n) => {
    await expect.poll(async () => (await serverCounts(w)).ink, { timeout: 15_000 }).toBe(Number(n));
  },

  // ── Tag editor (Settings → Workspaces → Tags) ──
  'tags.seed': async (w, name, n) => {
    const { fx } = state(w);
    const headers = { authorization: `Bearer ${fx.accessToken}` };
    const tag = await w.page.request.post(`/api/workspaces/${fx.workspaceId}/tags`, { headers, data: { name } });
    if (!tag.ok()) throw new Error(`POST tags → ${tag.status()} ${await tag.text()}`);
    const { id } = (await tag.json()) as { id: string };
    for (let i = 1; i <= Number(n); i++) {
      const res = await w.page.request.post(`/api/workspaces/${fx.workspaceId}/tasks`, { headers, data: { title: `${name} task ${i}`, tagIds: [id], audience: 'workspace' } });
      if (!res.ok()) throw new Error(`POST tasks → ${res.status()} ${await res.text()}`);
    }
  },
  'tags.open': async (w) => {
    const { fx } = state(w);
    await w.page.goto(`/w/${fx.workspaceId}/settings?scope=workspaces&ws=${fx.workspaceId}&tab=tags`);
    await expect(w.page.locator('.tag-editor')).toBeVisible({ timeout: 15_000 });
  },
  'tags.create': async (w, name) => {
    await w.page.getByRole('button', { name: 'New tag' }).click();
    await w.page.getByRole('textbox', { name: 'Tag name' }).fill(name);
    await w.page.keyboard.press('Enter');
  },
  'tags.rename': async (w, from, to) => {
    await w.page.getByRole('button', { name: `Rename ${from}`, exact: true }).click();
    const field = w.page.getByRole('textbox', { name: `Rename tag ${from}` });
    await field.fill(to);
    await field.press('Enter');
  },
  'tags.says': async (w, text) => {
    await expect(w.page.locator('.tag-editor')).toContainText(text);
  },
  'tags.shows': async (w, name) => {
    await expect(w.page.locator(`.tag-row[data-tag="${name}"]`)).toBeVisible();
  },
  'tags.lacks': async (w, name) => {
    await expect(w.page.locator(`.tag-row[data-tag="${name}"]`)).toHaveCount(0);
  },
  'tags.usage': async (w, name, n) => {
    const text = Number(n) === 0 ? 'No tasks' : Number(n) === 1 ? '1 task' : `${n} tasks`;
    await expect(w.page.locator(`.tag-row[data-tag="${name}"] .tag-usage`)).toHaveText(text);
  },
  'tags.delete': async (w, name) => {
    await w.page.getByRole('button', { name: `Delete ${name}`, exact: true }).click();
    await expect(w.page.getByRole('dialog')).toBeVisible();
  },
  'tags.confirm_says': async (w, text) => {
    await expect(w.page.getByRole('dialog')).toContainText(text);
  },
  'tags.confirm': async (w) => {
    await w.page.getByRole('dialog').getByRole('button', { name: 'Delete tag' }).click();
    await expect(w.page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 });
  },
};
