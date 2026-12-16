// Xcode Cloud from GitHub Actions (docs/ci/apple-core-prebuilt.md, "Gate integration"), through the App Store Connect API with
// the key the store jobs already use (repository secrets ASC_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID; the key needs the App Manager
// or Admin role to start builds).
//
//   node scripts/ci/xcode-cloud.mjs list
//       the Xcode Cloud products, their workflows (id, name, enabled) and repositories. Read-only.
//   node scripts/ci/xcode-cloud.mjs start --workflow <name|id> --ref <branch or tag name> [--sha <commit>]
//       starts a build of the workflow on the ref and prints its id (GITHUB_OUTPUT: build_run=<id>).
//   node scripts/ci/xcode-cloud.mjs wait <build run id> [--sha <commit>] [--timeout-min 120]
//       waits for the build (polls every 60 s) and exits 0 only if it SUCCEEDED; prints each action's result.
//   node scripts/ci/xcode-cloud.mjs run --workflow <name|id> --ref <ref> [--sha <commit>] [--timeout-min 120]
//       start + wait: what a release gate job calls.
//
// Xcode Cloud builds a branch or tag, not a commit: the gate pushes a ref that points at the commit it checked (e.g. a tag
// xc/<sha>) and passes --sha, so a build of anything else (the ref moved) fails instead of passing the gate.
import { createSign } from 'node:crypto';
import { appendFileSync } from 'node:fs';

const env = process.env;
const API = 'https://api.appstoreconnect.apple.com';

function fail(msg) {
  console.error(`::error::${msg}`);
  process.exit(1);
}

function token() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'ES256', kid: env.ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' })}`;
  return `${body}.${createSign('SHA256').update(body).sign({ key: env.ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function api(method, path, body) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(path.startsWith('http') ? path : `${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    // Rate limits and Apple's occasional 5xx: retry a few times.
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await sleep(attempt * 10_000);
      continue;
    }
    throw new Error(`${method} ${path}: ${res.status} ${(data.errors ?? []).map((e) => `${e.title}: ${e.detail}`).join('; ')}`);
  }
}

async function all(path) {
  const out = [];
  for (let next = path; next; ) {
    const page = await api('GET', next);
    out.push(...(page.data ?? []));
    next = page.links?.next;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[++i];
    else o._.push(argv[i]);
  }
  return o;
}

async function products() {
  return all('/v1/ciProducts?limit=50&include=app');
}

async function findWorkflow(nameOrId) {
  for (const p of await products()) {
    for (const w of await all(`/v1/ciProducts/${p.id}/workflows?limit=200`)) {
      if (w.id === nameOrId || w.attributes.name === nameOrId) return { product: p, workflow: w };
    }
  }
  fail(`no Xcode Cloud workflow named or with id "${nameOrId}" (run: node scripts/ci/xcode-cloud.mjs list)`);
}

async function findRef(product, ref) {
  const repos = await all(`/v1/ciProducts/${product.id}/primaryRepositories?limit=10`);
  // A ref pushed seconds ago can take a minute to appear in Xcode Cloud.
  for (let i = 0; i < 10; i++) {
    for (const r of repos) {
      const refs = await all(`/v1/scmRepositories/${r.id}/gitReferences?limit=200`);
      const hit = refs.find(
        (g) => !g.attributes.isDeleted && (g.attributes.name === ref || g.attributes.canonicalName === ref),
      );
      if (hit) return hit;
    }
    await sleep(30_000);
  }
  fail(`Xcode Cloud does not see the ref "${ref}" in the product's repository`);
}

async function start(o) {
  if (!o.workflow || !o.ref) fail('start needs --workflow and --ref');
  const { product, workflow } = await findWorkflow(o.workflow);
  if (!workflow.attributes.isEnabled) fail(`the workflow "${workflow.attributes.name}" is disabled`);
  const ref = await findRef(product, o.ref);
  const run = await api('POST', '/v1/ciBuildRuns', {
    data: {
      type: 'ciBuildRuns',
      attributes: { clean: false },
      relationships: {
        workflow: { data: { type: 'ciWorkflows', id: workflow.id } },
        sourceBranchOrTag: { data: { type: 'scmGitReferences', id: ref.id } },
      },
    },
  });
  const id = run.data.id;
  console.log(`Started Xcode Cloud build ${run.data.attributes.number ?? ''} (${id}): ${workflow.attributes.name} on ${ref.attributes.canonicalName}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `build_run=${id}\n`);
  return id;
}

async function wait(id, o) {
  const deadline = Date.now() + Number(o['timeout-min'] ?? 120) * 60_000;
  let last = '';
  let run;
  for (;;) {
    run = (await api('GET', `/v1/ciBuildRuns/${id}`)).data;
    const a = run.attributes;
    const state = `${a.executionProgress}${a.completionStatus ? ` ${a.completionStatus}` : ''}`;
    if (state !== last) console.log(`${new Date().toISOString()}  build ${a.number ?? id}: ${state}`);
    last = state;
    if (a.executionProgress === 'COMPLETE') break;
    if (Date.now() > deadline) fail(`Xcode Cloud build ${id} did not finish in time (still ${state})`);
    await sleep(60_000);
  }
  const a = run.attributes;
  for (const act of await all(`/v1/ciBuildRuns/${id}/actions?limit=50`)) {
    const x = act.attributes;
    const issues = x.issueCounts ? Object.entries(x.issueCounts).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') : '';
    console.log(`  ${x.actionType} "${x.name}": ${x.completionStatus ?? x.executionProgress}${issues ? ` (${issues})` : ''}`);
  }
  const sha = a.sourceCommit?.commitSha;
  if (o.sha && sha && sha !== o.sha) fail(`Xcode Cloud built ${sha}, not ${o.sha} (the ref moved)`);
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `### Xcode Cloud build ${a.number ?? id}: ${a.completionStatus}${sha ? ` (${sha.slice(0, 10)})` : ''}\n`);
  }
  if (a.completionStatus !== 'SUCCEEDED') fail(`Xcode Cloud build ${id}: ${a.completionStatus}`);
}

async function list() {
  const ps = await products();
  console.log(`App Store Connect API ok: ${ps.length} Xcode Cloud product(s)${ps.length ? '' : ' (none set up yet: docs/ci/apple-core-prebuilt.md, "Xcode Cloud")'}`);
  for (const p of ps) {
    console.log(`product ${p.id}: ${p.attributes.name} (${p.attributes.productType})`);
    for (const w of await all(`/v1/ciProducts/${p.id}/workflows?limit=200`)) {
      console.log(`  workflow ${w.id}: ${w.attributes.name}${w.attributes.isEnabled ? '' : ' (disabled)'}`);
    }
    for (const r of await all(`/v1/ciProducts/${p.id}/primaryRepositories?limit=10`)) {
      console.log(`  repository ${r.id}: ${r.attributes.ownerName}/${r.attributes.repositoryName}`);
    }
  }
}

for (const k of ['ASC_KEY_P8', 'ASC_KEY_ID', 'ASC_ISSUER_ID']) if (!env[k]) fail(`${k} is not set (repository secret)`);
const o = args(process.argv.slice(2));
const cmd = o._[0];
try {
  if (cmd === 'list') await list();
  else if (cmd === 'start') await start(o);
  else if (cmd === 'wait') await wait(o._[1] ?? fail('wait needs a build run id'), o);
  else if (cmd === 'run') await wait(await start(o), o);
  else fail('usage: xcode-cloud.mjs list | start --workflow W --ref R [--sha S] | wait ID [--sha S] | run --workflow W --ref R [--sha S]');
} catch (e) {
  fail(e.message);
}
