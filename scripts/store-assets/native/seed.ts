// The demo database for the native store screenshots (.github/workflows/store-screenshots.yml): the staging demo seed
// (server/demo.ts, SEED_DEMO) plus the store extras (../seed-extra.ts: "Studio Team", the "Café Website" notebook, Alex,
// Jordan and Priya). Made-up people and content only. Run with the server stopped, on an empty DATA_DIR:
//   DATA_DIR=<dir> DEMO_PASSWORD=<pw> node --import tsx scripts/store-assets/native/seed.ts
import { runDataMigrations } from '../../../server/dataMigrations.ts';
import { seedDemoIfEmpty } from '../../../server/demo.ts';

if (!process.env.DATA_DIR) throw new Error('set DATA_DIR (an empty folder)');
if (!process.env.DEMO_PASSWORD) throw new Error('set DEMO_PASSWORD (a throwaway one: the server only runs on the CI runner)');
runDataMigrations();
if (!seedDemoIfEmpty()) throw new Error('DATA_DIR is not empty');
await import('../seed-extra.ts');

// No onboarding in the shots: the "Getting started" sections (Welcome page and its tutorial tasks, server/seed.ts, made in
// every new workspace) go, with the notebooks they leave empty.
const { db } = await import('../../../server/db.ts');
const { createTask } = await import('../../../server/tasks.ts');
const { addDays, today } = await import('../../../shared/dates.ts');
db.transaction(() => {
  const welcome = db.prepare("SELECT p.id, p.section_id AS s FROM pages p WHERE p.title LIKE 'Welcome%'").all() as { id: string; s: string }[];
  for (const w of welcome) {
    db.prepare('DELETE FROM tasks WHERE page_id = ?').run(w.id);
    db.prepare('DELETE FROM pages_fts WHERE page_id = ?').run(w.id);
    db.prepare('DELETE FROM pages WHERE id = ?').run(w.id);
    const left = db.prepare('SELECT COUNT(*) AS n FROM pages WHERE section_id = ?').get(w.s) as { n: number };
    if (left.n === 0) {
      const nb = (db.prepare('SELECT notebook_id AS nb FROM sections WHERE id = ?').get(w.s) as { nb: string }).nb;
      db.prepare('DELETE FROM sections WHERE id = ?').run(w.s);
      const secs = db.prepare('SELECT COUNT(*) AS n FROM sections WHERE notebook_id = ?').get(nb) as { n: number };
      if (secs.n === 0) db.prepare('DELETE FROM notebooks WHERE id = ?').run(nb);
    }
  }

  // A streak on Today: Alex finished something on each of the last four days and once today (streak 5, five bars this week).
  const demo = (db.prepare("SELECT id FROM users WHERE email = 'demo@example.com'").get() as { id: string }).id;
  const team = (db.prepare("SELECT id FROM workspaces WHERE name = 'Studio Team'").get() as { id: string }).id;
  const t = today();
  const done: [string, number][] = [
    ['Pick the colour palette', -4],
    ['Gather menu photos', -3],
    ['Send the brief to Priya', -2],
    ['Write the café’s story', -1],
    ['Approve the homepage wireframe', 0],
  ];
  for (const [title, days] of done) {
    const task = createTask(demo, team, { title, assigneeId: demo, dueDate: addDays(t, days) });
    const at = new Date(`${addDays(t, days)}T${days === 0 ? '08' : '15'}:30:00`).toISOString();
    db.prepare("UPDATE tasks SET status = 'done', completed_at = ?, completed_by = ?, updated_at = ? WHERE id = ?").run(at, demo, at, task.id);
  }
})();
