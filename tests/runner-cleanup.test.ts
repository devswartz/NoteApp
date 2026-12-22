// .github/actions/runner-cleanup: bounds disk use on a Docker daemon that several runners share, without breaking their jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { sweep, STALE_MS, KEEP_IMAGE } = require('../.github/actions/runner-cleanup/docker-sweep.cjs');
const { evictOldest } = require('../.github/actions/runner-cleanup/host.cjs');

const NOW = Date.parse('2026-12-22T12:00:00Z');
const MIN = 60e3;
const HOUR = 60 * MIN;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const ZERO = '0001-01-01T00:00:00Z';
const hex = (c: string) => c.repeat(64);

type Host = {
  containers?: Record<string, { name: string; status: string; created: string; started?: string; finished?: string }>;
  volumes?: Record<string, string>; // unused volumes: name -> created
  networks?: Record<string, { created: string; containers: number }>;
  dangling?: Record<string, { tagged: string; created: string }>;
  images?: Record<string, { tagged: string; created?: string }>;
};

/** A fake docker CLI over `host`. Returns the commands that change something. */
function run(host: Host, pct = 40, refuse: string[] = []) {
  const changes: string[] = [];
  const docker = (args: string[]): string | null => {
    const line = args.join(' ');
    const last = args[args.length - 1];
    if (args[0] === 'ps') return Object.keys(host.containers ?? {}).join('\n');
    if (line.startsWith('volume ls')) return Object.keys(host.volumes ?? {}).join('\n');
    if (line.startsWith('network ls')) return Object.keys(host.networks ?? {}).join('\n');
    if (line.startsWith('image ls')) return Object.keys((line.includes('dangling=true') ? host.dangling : host.images) ?? {}).join('\n');
    if (args[1] === 'inspect') {
      const c = host.containers?.[last];
      if (args[0] === 'container') return c ? [`/${c.name}`, c.status, c.created, c.started ?? ZERO, c.finished ?? ZERO].join('|') : null;
      if (args[0] === 'volume') return host.volumes?.[last] ?? null;
      const n = host.networks?.[last];
      if (args[0] === 'network') return n ? `"${n.created}"|${n.containers}` : null;
      const i = host.dangling?.[last] ?? host.images?.[last];
      return i ? `"${i.tagged}"|"${i.created ?? ago(1000 * HOUR)}"` : null;
    }
    changes.push(line);
    return refuse.includes(last) ? null : '';
  };
  const removed = sweep({ docker, usedPct: () => pct, now: NOW });
  return { removed, changes: changes.filter((c) => !c.startsWith('builder prune')), builder: changes.filter((c) => c.startsWith('builder prune')) };
}

test("leaves another job's containers, volumes, networks and images alone", () => {
  const host: Host = {
    containers: {
      pg: { name: 'abc_postgres17_def', status: 'running', created: ago(20 * MIN), started: ago(20 * MIN) },
      builder: { name: 'buildx_buildkit_builder-1', status: 'running', created: ago(HOUR), started: ago(HOUR) },
      fresh: { name: 'x', status: 'created', created: ago(MIN) },
      justStopped: { name: 'y', status: 'exited', created: ago(9 * HOUR), started: ago(9 * HOUR), finished: ago(MIN) },
      service: { name: 'something-permanent', status: 'running', created: ago(900 * HOUR), started: ago(900 * HOUR) },
    },
    volumes: { [hex('a')]: ago(MIN), 'buildx_buildkit_builder-1_state': ago(HOUR), 'someones-data': ago(900 * HOUR) },
    networks: { n1: { created: ago(MIN), containers: 0 }, n2: { created: ago(9 * HOUR), containers: 1 } },
    dangling: { 'sha256:1': { tagged: ago(MIN), created: ago(900 * HOUR) } },
    images: { 'noteapp:ci-1-1': { tagged: ago(5 * MIN) }, 'postgres:17': { tagged: ago(900 * HOUR) }, 'node:22': { tagged: ago(900 * HOUR) } },
  };
  assert.deepEqual(run(host).changes, []);
});

test('removes what killed jobs left, one by one and without forcing anything but their own running containers', () => {
  const r = run({
    containers: {
      old: { name: 'x', status: 'exited', created: ago(9 * HOUR), started: ago(9 * HOUR), finished: ago(8 * HOUR) },
      builder: { name: 'buildx_buildkit_builder-1', status: 'running', created: ago(4 * HOUR), started: ago(4 * HOUR) },
    },
    volumes: { [hex('a')]: ago(11 * MIN), 'buildx_buildkit_builder-1_state': ago(4 * HOUR) },
    networks: { n1: { created: ago(4 * HOUR), containers: 0 } },
    dangling: { 'sha256:1': { tagged: ZERO, created: ago(9 * HOUR) } },
    images: { 'noteapp:ci-1-1': { tagged: ago(4 * HOUR) }, 'site-test:1-1': { tagged: ago(4 * HOUR) } },
  });
  assert.deepEqual(r.changes, [
    'rm -v old',
    'rm -f -v builder',
    `volume rm ${hex('a')}`,
    'volume rm buildx_buildkit_builder-1_state',
    'network rm n1',
    'image rm sha256:1',
    'image rm noteapp:ci-1-1',
    'image rm site-test:1-1',
  ]);
  assert.deepEqual(r.removed, { containers: 2, volumes: 2, networks: 1, images: 3 });
});

test('a filling disk drops unused images too, but not those jobs start nor one pulled just now', () => {
  const r = run({
    images: {
      'node:20': { tagged: ago(9 * HOUR) },
      'node:22': { tagged: ago(MIN) }, // built months ago, pulled a minute ago
      'unknown:1': { tagged: ZERO },
      'public.ecr.aws/docker/library/postgres:17': { tagged: ago(900 * HOUR) },
      'noteapp:ci-2-1': { tagged: ago(5 * MIN) },
      'x:<none>': { tagged: ago(9 * HOUR) },
    },
  }, 80);
  assert.deepEqual(r.changes, ['image rm node:20']);
  assert.match(r.builder[0], /until=1h --keep-storage 2GB$/);
});

test('the build cache is bounded after every job', () => {
  assert.deepEqual(run({}).builder, ['builder prune -af --filter until=24h --keep-storage 8GB']);
});

test('goes on when Docker refuses a removal or an object is gone meanwhile', () => {
  const host: Host = { volumes: { [hex('a')]: ago(HOUR), [hex('b')]: ago(HOUR), [hex('c')]: 'unreadable' } };
  const r = run(host, 40, [hex('a')]);
  assert.deepEqual(r.removed, { volumes: 1 });
  assert.equal(r.changes.length, 2);
  assert.deepEqual(sweep({ docker: () => null, usedPct: () => 40, now: NOW }), {});
});

test('the shared npm cache loses its oldest files only, down to the limit', () => {
  const d = mkdtempSync(join(tmpdir(), 'npmcache-'));
  try {
    mkdirSync(join(d, 'ab'));
    const file = (name: string, age: number) => { const p = join(d, name); writeFileSync(p, Buffer.alloc(100)); const t = (NOW - age) / 1000; utimesSync(p, t, t); return p; };
    const oldest = file('ab/1', 9 * HOUR);
    const old = file('2', 8 * HOUR);
    const fresh = [file('ab/3', MIN), file('4', MIN)];
    assert.equal(evictOldest(d, 400, 3 * HOUR, NOW), 0);
    assert.equal(evictOldest(d, 300, 3 * HOUR, NOW), 100);
    assert.ok(!existsSync(oldest) && existsSync(old));
    assert.equal(evictOldest(d, 0, 3 * HOUR, NOW), 100); // the fresh ones may belong to a running npm ci
    assert.ok(fresh.every((p) => existsSync(p)));
    assert.equal(evictOldest(join(d, 'missing'), 0, 0, NOW), 0);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// --- rules for the workflows -------------------------------------------------------------------------------------------------

const root = process.cwd();
const ciFiles = ['.github', 'scripts'].flatMap((dir) => readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).map((f) => join(dir, f)))
  .filter((f) => /\.(ya?ml|[cm]?[jt]s|sh|ps1|py)$/.test(f));
const read = (f: string) => readFileSync(join(root, f), 'utf8');

test('no workflow, action or script runs image, system, container, volume or network prune (docs/ci/runner-cleanup.md)', () => {
  assert.ok(ciFiles.length > 30);
  const prune = /docker\W+(image|system|container|volume|network)\W+prune/;
  const bad = ciFiles.filter((f) => read(f).split('\n').some((l) => prune.test(l) && !/^\s*(#|\/\/)/.test(l)));
  assert.deepEqual(bad, []);
});

test('every image a job starts on the shared daemon survives a hard sweep', () => {
  const started = ciFiles.filter((f) => f.startsWith('.github')).flatMap((f) => [...read(f).matchAll(/^[^#\n]*\bimage[:=]\s*['"]?([\w./-]+:[\w.-]+)/gm)].map((m) => m[1]));
  assert.ok(started.length >= 3, started.join());
  for (const i of started) assert.match(i, KEEP_IMAGE);
});

test('no job in a workflow that uses the cleanup may run as long as the age at which leftovers count as abandoned', () => {
  const users = ciFiles.filter((f) => f.endsWith('.yml') && f.includes('workflows') && read(f).includes('./.github/actions/runner-cleanup'));
  assert.ok(users.length >= 8);
  for (const f of users) for (const m of read(f).matchAll(/timeout-minutes: (\d+)/g)) assert.ok(Number(m[1]) * MIN < STALE_MS, `${f}: ${m[0]}`);
});
