// Post-job cleanup for persistent self-hosted Linux runners. Never fails the job: every step is best effort.
// Other runners on the host are working meanwhile: remove only this runner's files, or shared things no job can be using.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
// Whatever goes wrong below, also while loading: the job's result stays.
process.on('uncaughtException', (e) => { console.log(`[runner-cleanup] stopped: ${e.message}`); process.exit(0); });
// Loaded now: step 1 below deletes the checkout, this action included.
const { sweep } = require('./docker-sweep.cjs');
const { usedPct, hostDocker, hostUsedPct, evictOldest } = require('./host.cjs');

const env = process.env;
if (env.RUNNER_ENVIRONMENT !== 'self-hosted' || process.platform !== 'linux') process.exit(0);

const log = (m) => console.log(`[runner-cleanup] ${m}`);
const run = (cmd, args, opts = {}) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim(); }
  catch (e) { log(`${cmd} ${args.slice(0, 2).join(' ')} failed: ${String(e.message).split('\n')[0]}`); return null; }
};
const rm = (p) => { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 2 }); } catch (e) { log(`rm ${p}: ${e.code || e.message}`); } };
const kb = (p) => { const o = run('du', ['-sk', p], { timeout: 60000 }); return o ? Number(o.split(/\s+/)[0]) * 1024 : 0; };
const GB = 1024 ** 3;

const ws = env.GITHUB_WORKSPACE;
const tmp = env.RUNNER_TEMP;
const home = os.homedir();
const inContainer = fs.existsSync('/.dockerenv');
const probe = ws || tmp || '/';
log(`disk ${usedPct(probe)}% used before`);

// 1. The checkout's contents (node_modules, target/, build output, reports). .git stays: actions/checkout's own post step wants it,
// and the next checkout does a clean fetch anyway.
if (ws && fs.existsSync(ws)) {
  const before = kb(ws);
  for (const e of fs.readdirSync(ws)) if (e !== '.git') rm(path.join(ws, e));
  log(`workspace: freed ~${Math.round((before - kb(ws)) / 1048576)} MB`);
}

// 2. RUNNER_TEMP, except the runner's own "_" entries (file commands, _github_home, _github_workflow).
if (tmp && fs.existsSync(tmp)) for (const e of fs.readdirSync(tmp)) if (!e.startsWith('_')) rm(path.join(tmp, e));

// 3. Tool caches that only grow. npm's is shared by the host's runners, so only its oldest files go; the others are per runner
// and cheap to refill, so wiped past a size cap.
const npm = evictOldest(path.join(home, '.npm', '_cacache', 'content-v2'), 3 * GB, 3 * 3600e3);
if (npm) log(`npm cache over 3 GB: freed ${Math.round(npm / 1048576)} MB`);
// What killed installs left half-written (a running one's files are younger).
evictOldest(path.join(home, '.npm', '_cacache', 'tmp'), 0, 3 * 3600e3);
const caps = [
  [ws ? path.join(path.dirname(ws), '..', '_nv-rust', 'cargo', 'registry') : '', 4 * GB], // per-runner CARGO_HOME (scripts/ci/rust-home.sh)
  [ws ? path.join(path.dirname(ws), '..', '_nv-rust', 'cargo', 'git') : '', 2 * GB],
];
for (const [dir, cap] of caps) if (dir && fs.existsSync(dir) && kb(dir) > cap) { log(`${dir} over ${cap / GB} GB: removed`); rm(dir); }

// 4. Docker (shared daemon: other runners' jobs are using it). docker-sweep.cjs says what goes and why nothing is pruned.
if (!inContainer) {
  const docker = hostDocker(log);
  if (docker(['info', '--format', '{{.ServerVersion}}']) !== null) {
    try { sweep({ docker, usedPct: hostUsedPct(docker), log }); } catch (e) { log(`docker sweep: ${e.message}`); }
  }
}

log(`disk ${usedPct(probe)}% used after`);
