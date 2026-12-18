// Post-job cleanup for persistent self-hosted Linux runners. Never fails the job: every step is best effort.
// Docker is shared by all runners on a host, so Docker pruning is age-filtered and only goes harder when the disk is filling.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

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
const usedPct = (p) => { try { const s = fs.statfsSync(p); return Math.round(100 * (1 - s.bavail / s.blocks)); } catch { return 0; } };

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

// 3. Tool caches that only grow. Cheap to refill, so wiped past a size cap.
const caps = [
  [path.join(home, '.npm', '_cacache'), 3 * GB],
  [ws ? path.join(path.dirname(ws), '..', '_nv-rust', 'cargo', 'registry') : '', 4 * GB], // per-runner CARGO_HOME (scripts/ci/rust-home.sh)
  [ws ? path.join(path.dirname(ws), '..', '_nv-rust', 'cargo', 'git') : '', 2 * GB],
];
for (const [dir, cap] of caps) if (dir && fs.existsSync(dir) && kb(dir) > cap) { log(`${dir} over ${cap / GB} GB: removed`); rm(dir); }

// 4. Docker (shared daemon: other runners' jobs are running, so only unused things, filtered by age).
if (!inContainer && run('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 20000 })) {
  const root = run('docker', ['info', '--format', '{{.DockerRootDir}}'], { timeout: 20000 }) || '/var/lib/docker';
  const pct = usedPct(root);
  const hard = pct >= 70; // disk filling: drop every unused image and all build cache, not just old ones
  log(`docker root ${pct}% used${hard ? ' (hard prune)' : ''}`);
  run('docker', ['container', 'prune', '-f', '--filter', 'until=2h']);
  // Builders left behind by a killed job (no job runs longer than 60 minutes): stop and remove them with their state volume.
  const ids = (run('docker', ['ps', '-aq', '--filter', 'name=buildx_buildkit_']) || '').split(/\s+/).filter(Boolean);
  for (const id of ids) {
    const info = run('docker', ['inspect', '-f', '{{.Name}} {{.State.StartedAt}}', id]);
    if (!info) continue;
    const [name, started] = info.split(' ');
    if (Date.now() - Date.parse(started) > 3 * 3600e3) {
      run('docker', ['rm', '-f', '-v', id]);
      run('docker', ['volume', 'rm', '-f', `${name.replace(/^\//, '')}_state`]);
      log(`removed stale builder ${name}`);
    }
  }
  // Unused volumes: the Postgres service containers leave their anonymous data volume behind (the runner removes the container without -v).
  run('docker', ['volume', 'prune', '-f']);
  run('docker', ['image', 'prune', '-f']); // dangling layers
  if (hard) run('docker', ['image', 'prune', '-af', '--filter', 'until=1h']); // otherwise keep tagged images (postgres, ubuntu): re-pulling them per job is slow
  run('docker', ['builder', 'prune', '-af', '--filter', hard ? 'until=1h' : 'until=24h', '--keep-storage', hard ? '2GB' : '8GB']);
  run('docker', ['network', 'prune', '-f', '--filter', 'until=2h']);
}

log(`disk ${usedPct(probe)}% used after`);
