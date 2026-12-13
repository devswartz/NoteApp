// Prints the ids the store-screenshot scripts open, as shell assignments (eval "$(node ids.mjs)"):
// WS (Studio Team), P_KICKOFF, P_BRIEF, P_STRUCTURE, P_CHECKLIST. Reads BASE and DEMO_PASSWORD from the environment.
const BASE = process.env.BASE || 'http://127.0.0.1:4417';
const post = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'demo@example.com', password: process.env.DEMO_PASSWORD }),
});
if (!post.ok) throw new Error(`login: ${post.status} ${await post.text()}`);
const { accessToken } = await post.json();
const get = async (p) => {
  const r = await fetch(`${BASE}/api${p}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!r.ok) throw new Error(`${p}: ${r.status}`);
  return r.json();
};
const ws = (await get('/workspaces')).find((w) => w.name === 'Studio Team');
if (!ws) throw new Error('no Studio Team workspace');
const tree = await get(`/workspaces/${ws.id}/tree`);
const page = (t) => {
  const p = tree.pages.find((x) => x.title.startsWith(t));
  if (!p) throw new Error(`no page ${t}`);
  return p.id;
};
const out = { WS: ws.id, P_KICKOFF: page('Kickoff meeting'), P_BRIEF: page('Project brief'), P_STRUCTURE: page('Site structure'), P_CHECKLIST: page('Launch checklist') };
for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
