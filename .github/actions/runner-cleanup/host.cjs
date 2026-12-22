// The real docker CLI and disk for docker-sweep.cjs, and the shared npm cache's size limit.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const usedPct = (p) => { try { const s = fs.statfsSync(p); return Math.round(100 * (1 - s.bavail / s.blocks)); } catch { return 0; } };

/** The docker CLI. After budgetMs every call returns null, so a hanging daemon can't hold a job until its timeout fails it. */
const hostDocker = (log, budgetMs = 5 * 60e3, end = Date.now() + budgetMs) => (args) => {
  const left = end - Date.now();
  if (left <= 0) return null;
  try { return execFileSync('docker', args, { encoding: 'utf8', timeout: Math.min(120000, left), stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) {
    const why = String(e.stderr || e.message).trim().split('\n')[0];
    // Another runner's sweep got there first: not worth a line.
    if (!/no such|not found/i.test(why)) log(`docker ${args.slice(0, 2).join(' ')} failed: ${why}`);
    return null;
  }
};

const hostUsedPct = (docker) => {
  const root = docker(['info', '--format', '{{.DockerRootDir}}']) || '/var/lib/docker';
  return () => usedPct(root);
};

/**
 * Deletes the oldest files under dir (written more than minAgeMs ago) until the rest fits in cap. For npm's content store,
 * which all runners of the host share: npm downloads a missing file again, but fails when its tmp or index folders vanish mid-install.
 */
function evictOldest(dir, cap, minAgeMs, now = Date.now()) {
  let files;
  try { files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }); } catch { return 0; }
  const found = [];
  for (const e of files) {
    if (!e.isFile()) continue;
    const p = path.join(e.parentPath || e.path, e.name);
    try { const s = fs.statSync(p); found.push({ p, size: s.size, at: s.mtimeMs }); } catch { /* gone already */ }
  }
  let total = found.reduce((n, f) => n + f.size, 0);
  let freed = 0;
  for (const f of found.sort((a, b) => a.at - b.at)) {
    if (total <= cap || now - f.at <= minAgeMs) break;
    try { fs.unlinkSync(f.p); total -= f.size; freed += f.size; } catch { /* gone already */ }
  }
  return freed;
}

module.exports = { usedPct, hostDocker, hostUsedPct, evictOldest };
