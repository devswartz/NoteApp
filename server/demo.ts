// SEED_DEMO=1 (staging): fill an empty database with demo accounts and content.
// Passwords come from DEMO_PASSWORD, or are generated and printed once to the log.
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { newId, now, pickColor } from './db.ts';
import { inTx, run, value } from './platform/db/index.ts';
import { withSystemScope, type Db } from './data/db.ts';
import { createWorkspace } from './workspaces.ts';
import { createTask as createTaskIn } from './data/tasks/repo.ts';
import { addDays, today } from '../shared/dates.ts';
import { seedDemoContent } from './demoContent.ts';

export const DEMO_USERS = [
  { name: 'Demo User', email: 'demo@example.com' },
  { name: 'Sam Teammate', email: 'sam@example.com' },
];

async function seedTeams(db: Db, wsId: string, teams: { name: string; color: string; members: string[]; parent?: string }[]): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const [i, x] of teams.entries()) {
    ids[x.name] = newId();
    await run(db, 'INSERT INTO teams (id, workspace_id, parent_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      ids[x.name], wsId, x.parent ? ids[x.parent] : null, x.name, x.color, i + 1, now(),
    ]);
    for (const u of x.members) await run(db, 'INSERT INTO team_members (team_id, user_id) VALUES (?, ?)', [ids[x.name], u]);
  }
  return ids;
}

async function seedTags(db: Db, wsId: string, by: string, tags: [string, string][]): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const [name, color] of tags) {
    ids[name] = newId();
    await run(db, 'INSERT INTO tags (id, workspace_id, name, color, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', [ids[name], wsId, name, color, by, now()]);
  }
  return ids;
}

/** Returns true if it seeded. Does nothing unless the DB has no users. */
export async function seedDemoIfEmpty(): Promise<boolean> {
  const n = (await withSystemScope('demo seed', (db) => value<number>(db, "SELECT COUNT(*) AS n FROM users WHERE id <> 'deleted-user'")))!;
  if (n > 0) return false;
  const password = process.env.DEMO_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const hash = bcrypt.hashSync(password, 10);

  await withSystemScope('demo seed', (db) => inTx(db, async (tx) => {
    const ids: string[] = [];
    for (const u of DEMO_USERS) {
      const id = newId();
      // Verified: nobody can open a demo inbox, and an unverified account would be stuck on "Check your email"
      // (and later pruned) wherever verification is required, e.g. staging with SMTP.
      const ts = now();
      await run(tx, 'INSERT INTO users (id, email, name, password_hash, color, created_at, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        id, u.email, u.name, hash, pickColor(), ts, ts,
      ]);
      await createWorkspace(id, `${u.name.split(' ')[0]}'s Space`, true, tx);
      ids.push(id);
    }
    const [demo, sam] = ids;

    // A shared team workspace with both users and tasks across the dashboard views.
    const team = await createWorkspace(demo, 'Demo Team', false, tx);
    await run(tx, "INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", [team, sam, now()]);
    const t = today();
    // Teams (Elders; Staff with a Worship subteam) and tags, so filters and saved views have something to show.
    const teamIds = await seedTeams(tx, team, [
      { name: 'Elders', color: '#6366f1', members: [demo, sam] },
      { name: 'Staff', color: '#0ea5e9', members: [demo, sam] },
      { name: 'Worship', color: '#ec4899', members: [sam], parent: 'Staff' },
    ]);
    const tag = await seedTags(tx, team, demo, [
      ['Waiting', '#f59e0b'],
      ['Follow-up', '#10b981'],
      ['Budget', '#8b5cf6'],
    ]);
    await createTaskIn(tx, demo, team, { title: 'Review the launch checklist', assigneeId: demo, dueDate: addDays(t, -1), priority: 1, teamId: teamIds.Staff });
    await createTaskIn(tx, demo, team, { title: 'Draft release notes', assigneeId: sam, dueDate: t, priority: 2, teamId: teamIds.Staff, tagIds: [tag.Waiting] });
    await createTaskIn(tx, demo, team, { title: 'Book the team retro', assigneeId: demo, dueDate: addDays(t, 2), dueTime: '10:00' });
    await createTaskIn(tx, demo, team, { title: 'Weekly status update', assigneeId: demo, dueDate: addDays(t, 4), recurrence: { freq: 'week', interval: 1 } });
    await createTaskIn(tx, sam, team, { title: 'Collect feedback from beta users', assigneeId: sam, dueDate: addDays(t, 7), tagIds: [tag['Follow-up']] });
    await createTaskIn(tx, demo, team, { title: 'Plan the elders’ retreat', assigneeId: sam, dueDate: addDays(t, 10), teamId: teamIds.Elders, tagIds: [tag.Budget] });
    await createTaskIn(tx, demo, team, { title: 'Visit new members', teamId: teamIds.Elders, dueDate: addDays(t, 5) });
    await createTaskIn(tx, sam, team, { title: 'Reply to the hall booking', assigneeId: demo, teamId: teamIds.Elders, tagIds: [tag.Waiting] });
    await createTaskIn(tx, demo, team, { title: 'Choose songs for Sunday', assigneeId: sam, dueDate: addDays(t, 3), teamId: teamIds.Worship });
    // Notebooks and pages that show off the editor, tasks, links, comments and history.
    await seedDemoContent(tx, team, demo, sam);
  }));

  console.log(`SEED_DEMO: created ${DEMO_USERS.map((u) => u.email).join(', ')}`);
  if (!process.env.DEMO_PASSWORD) console.log(`SEED_DEMO: generated password for demo accounts: ${password}`);
  return true;
}
