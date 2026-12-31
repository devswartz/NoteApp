// Bounds what CI leaves in a Docker daemon that several runners share, without touching another runner's job.
// Used by post.cjs after every job; also runnable on the runner host: node docker-sweep.cjs --ci-host
//
// NEVER call `docker image prune` or `docker system prune` here or in a workflow. In Docker's containerd image store it first
// deletes the lease of every pull and load in progress on the daemon, whatever its filters say (moby
// daemon/containerd/image_prune.go), and those then fail with "lease does not exist". A lock can't prevent it: the runner
// pulls service containers before a job's first step. So everything is removed one by one, by id or name, and without force
// (but for killed jobs' running containers): Docker refuses what is in use. docs/ci/runner-cleanup.md has the background.
'use strict';

const HOUR = 3600e3;
/** Longer than any job that uses Docker (tests/runner-cleanup.test.ts checks the timeouts): older leftovers have no owner. */
const STALE_MS = 3 * HOUR;
/** Unused anonymous volumes: the service containers' data (Postgres), up to a GB each, so not kept for hours. */
const VOLUME_MS = 10 * 60e3;
const HARD_PCT = 70;
const WARN_PCT = 85;

/** Containers our jobs name themselves; still running after STALE_MS means the job was killed. */
const CI_CONTAINER = /^(buildx_buildkit_|nv-pg-test-|nv-pg-tls-|site-smoke-)/;
/** Images our jobs build and remove themselves; left behind only when the job was killed. */
const CI_IMAGE = /^(noteapp:ci-|site-test[:-]|ghcr\.io\/devswartz\/notivelo-site:)/;
/** Images jobs pull and then start: kept even when the disk fills, so none disappears between a job's pull and its start. */
const KEEP_IMAGE = /(^|\/)(postgres|ubuntu|python|moby\/buildkit):/;

const lines = (s) => (s || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
/** Docker's zero time ("0001-01-01…") and anything unreadable become null. */
const time = (s) => { const t = Date.parse(String(s).replace(/"/g, '')); return t > 0 ? t : null; };

/**
 * @param {(args: string[]) => string | null} o.docker runs the docker CLI; null when it failed
 * @param {() => number} o.usedPct how full the disk with Docker's data is
 */
function sweep({ docker, usedPct, log = () => {}, now = Date.now() }) {
  const older = (t, ms) => t !== null && now - t > ms;
  // One inspect per object: a single inspect of many fails as a whole when another runner has just removed one of them.
  const inspect = (kind, id, format) => { const o = docker([kind, 'inspect', '-f', format, id]); return o ? o.trim().split('|') : null; };
  const removed = {};
  const remove = (what, args) => { if (docker(args) !== null) removed[what] = (removed[what] || 0) + 1; };

  const before = usedPct();
  const hard = before >= HARD_PCT;
  log(`docker disk ${before}% used${hard ? ' (hard sweep)' : ''}`);

  // Containers: stopped long ago, or a killed job's still running (-v: with their anonymous volumes).
  for (const id of lines(docker(['ps', '-aq', '--no-trunc']))) {
    const c = inspect('container', id, '{{.Name}}|{{.State.Status}}|{{.Created}}|{{.State.StartedAt}}|{{.State.FinishedAt}}');
    if (!c) continue;
    const last = Math.max(...c.slice(2).map((t) => time(t) ?? 0)) || null;
    if (!older(last, STALE_MS)) continue;
    if (['exited', 'dead', 'created'].includes(c[1])) remove('containers', ['rm', '-v', id]);
    else if (CI_CONTAINER.test(c[0].replace(/^\//, ''))) remove('containers', ['rm', '-f', '-v', id]);
  }

  // Volumes: the runner removes a service container without -v, so its anonymous volume stays; and the state of killed builders.
  for (const name of lines(docker(['volume', 'ls', '-q', '--filter', 'dangling=true']))) {
    const age = /^[0-9a-f]{64}$/.test(name) ? VOLUME_MS : /^buildx_buildkit_.*_state$/.test(name) ? STALE_MS : null;
    if (age === null) continue;
    const v = inspect('volume', name, '{{.CreatedAt}}');
    if (v && older(time(v[0]), age)) remove('volumes', ['volume', 'rm', name]);
  }

  // Job networks of killed runs.
  for (const id of lines(docker(['network', 'ls', '-q', '--no-trunc', '--filter', 'name=github_network_']))) {
    const n = inspect('network', id, '{{json .Created}}|{{len .Containers}}');
    if (n && n[1] === '0' && older(time(n[0]), STALE_MS)) remove('networks', ['network', 'rm', id]);
  }

  // Images: untagged ones and killed jobs' own. When the disk fills, every other one no job has pulled or tagged lately too.
  const TAGGED = '{{json .Metadata.LastTagTime}}|{{json .Created}}';
  for (const id of new Set(lines(docker(['image', 'ls', '-q', '--no-trunc', '--filter', 'dangling=true'])))) {
    const i = inspect('image', id, TAGGED);
    // By the name the containerd store gives an untagged image, not by id: when a job tags it after the inspect (a cached build gives
    // the same id), that name is gone and Docker refuses, while `image rm <id>` would delete the job's tag and the image.
    if (i && older(time(i[0]) ?? time(i[1]), STALE_MS)) remove('images', ['image', 'rm', `moby-dangling@${id}`]);
  }
  for (const ref of lines(docker(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}']))) {
    if (ref.includes('<none>') || !(CI_IMAGE.test(ref) || (hard && !KEEP_IMAGE.test(ref)))) continue;
    const i = inspect('image', ref, TAGGED);
    // Not by its build date: a base image pulled a minute ago can be months old.
    if (i && older(time(i[0]), STALE_MS)) remove('images', ['image', 'rm', ref]);
  }

  // The daemon's own build cache (site.yml's `docker build`). Unlike image prune this leaves pulls, loads and builds alone.
  docker(['builder', 'prune', '-af', '--filter', hard ? 'until=1h' : 'until=24h', '--keep-storage', hard ? '2GB' : '8GB']);

  const after = usedPct();
  log(`docker disk ${after}% used after; removed ${Object.entries(removed).map(([k, n]) => `${n} ${k}`).join(', ') || 'nothing'}`);
  if (after >= WARN_PCT) console.log(`::warning title=Runner disk::The Docker disk is ${after}% full after the cleanup (docs/ci/runner-cleanup.md)`);
  return removed;
}

module.exports = { sweep, STALE_MS, VOLUME_MS, KEEP_IMAGE };

if (require.main === module) {
  if (!process.argv.includes('--ci-host')) {
    console.error('Removes unused Docker objects. Only for a CI runner host: node docker-sweep.cjs --ci-host');
    process.exit(2);
  }
  const { hostDocker, hostUsedPct } = require('./host.cjs');
  const log = (m) => console.log(`[docker-sweep] ${m}`);
  const docker = hostDocker(log);
  if (docker(['info', '--format', '{{.ServerVersion}}']) === null) process.exit(1);
  sweep({ docker, usedPct: hostUsedPct(docker), log });
}
