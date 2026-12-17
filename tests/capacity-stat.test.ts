// deploy/capacity-stat.sh: writes the host capacity JSON read by the admin capacity screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const linux = process.platform === 'linux';

function run(dockerOut: string | null) {
  const d = mkdtempSync(join(tmpdir(), 'capstat-'));
  const bin = join(d, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), dockerOut === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\ncat <<'X'\n${dockerOut}\nX\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  const out = join(d, 'capacity.json');
  const r = spawnSync('sh', [join(process.cwd(), 'deploy', 'capacity-stat.sh')], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CAPACITY_STAT_FILE: out, CAPACITY_ROOT: d },
  });
  return { status: r.status, out, json: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null };
}

test('writes disk, image and other sizes that add up', { skip: !linux }, () => {
  const r = run('Images|31.5GB|30.2GB (95%)\nContainers|10MB|0B (0%)');
  assert.equal(r.status, 0);
  assert.equal(r.json.images_total, 31_500_000_000);
  assert.equal(r.json.images_reclaimable, 30_200_000_000);
  assert.ok(r.json.disk_total > 0 && r.json.disk_used > 0);
  assert.equal(r.json.containerd_bytes, r.json.images_total);
  assert.equal(r.json.containerd_bytes + r.json.other_bytes, Math.max(r.json.disk_used, r.json.containerd_bytes));
  assert.match(r.json.updated_at, /^\d{4}-\d\d-\d\dT/);
});

test('docker failure still writes the file with zero image sizes and exits 0', { skip: !linux }, () => {
  const r = run(null);
  assert.equal(r.status, 0);
  assert.equal(r.json.images_total, 0);
  assert.equal(r.json.images_reclaimable, 0);
});

test('update unit: one locked pull+up+prune, non-fatal prune, no capacity-stat', () => {
  const unit = readFileSync(join(process.cwd(), 'deploy/systemd/noteapp-update@.service'), 'utf8');
  assert.match(unit, /image prune -f --filter until=2h/);
  assert.doesNotMatch(unit, /until=168h/);
  assert.equal((unit.match(/^ExecStart=/gm) ?? []).length, 1);
  const exec = unit.match(/^ExecStart=(.*)$/m)![1];
  assert.ok(exec.startsWith('/usr/bin/flock /run/noteapp-update.lock /bin/sh -c '));
  const i1 = exec.indexOf('compose pull --quiet');
  const i2 = exec.indexOf('up -d --remove-orphans');
  const i3 = exec.indexOf('image prune');
  assert.ok(i1 > 0 && i2 > i1 && i3 > i2);
  assert.ok(exec.includes('|| true)'));
  assert.doesNotMatch(unit, /^ExecStartPost=.*capacity-stat/m);
});
