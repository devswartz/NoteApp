#!/usr/bin/env node
// Writes the Tauri updater manifest (latest.json) for a release from the
// bundles CI built. Only signed bundles (with a .sig next to them) are listed;
// with no signing key the manifest has no platforms and CI doesn't upload it.
// Also lists the native Windows app's Inno Setup installers (Notivelo-Setup-<version>-x64.exe / -arm64.exe,
// built by desktop.yml's windows-native job) under windows-native-x86_64 / windows-native-aarch64: the native
// app reads only those keys, the Tauri app only windows-x86_64 (docs/audit/windows-direct-download.md).
// The bundle URLs point at our own download host (docs/DOWNLOADS.md): https://downloads.notiveloapp.com/releases/<tag>/<file>,
// where release-finish.sh mirrors every release (DOWNLOADS_BASE_URL overrides the host). Not GitHub: the repo goes private.
//
//   node apps/desktop/scripts/latest-json.mjs <bundles dir> <owner/repo> <tag>
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

export const DOWNLOADS_BASE = 'https://downloads.notiveloapp.com';

/** GitHub stores asset names with spaces (and other odd characters) as dots. */
const assetName = (file) => basename(file).replace(/[^\w.+-]/g, '.');

export function manifest(files, repo, tag, now = new Date(), base = DOWNLOADS_BASE) {
  const url = (f) => `${base.replace(/\/+$/, '')}/releases/${encodeURIComponent(tag)}/${encodeURIComponent(assetName(f))}`;
  const signed = (suffix) => files.filter((f) => f.endsWith(suffix) && files.includes(`${f}.sig`));
  const entry = (f) => ({ signature: readFileSync(`${f}.sig`, 'utf8').trim(), url: url(f) });
  const platforms = {};
  // One universal macOS bundle serves both architectures.
  const mac = signed('.app.tar.gz')[0];
  if (mac) platforms['darwin-aarch64'] = platforms['darwin-x86_64'] = entry(mac);
  const win = signed('-setup.exe')[0] ?? signed('.msi')[0];
  if (win) platforms['windows-x86_64'] = entry(win);
  // Native app: the version must be in the file name (the app checks it against the signed comment).
  for (const [arch, key] of [['x64', 'x86_64'], ['arm64', 'aarch64']]) {
    const native = signed(`-${arch}.exe`).find((f) => /^Notivelo-Setup-\d.*\.exe$/.test(basename(f)));
    if (native) platforms[`windows-native-${key}`] = entry(native);
  }
  return {
    version: tag.replace(/^v/, ''),
    notes: `Notivelo ${tag.replace(/^v/, '')}`,
    pub_date: now.toISOString(),
    platforms,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, repo, tag] = process.argv.slice(2);
  if (!dir || !repo || !tag) {
    console.error('usage: latest-json.mjs <bundles dir> <owner/repo> <tag>');
    process.exit(2);
  }
  process.stdout.write(JSON.stringify(manifest(walk(dir), repo, tag, new Date(), process.env.DOWNLOADS_BASE_URL || DOWNLOADS_BASE), null, 2) + '\n');
}
