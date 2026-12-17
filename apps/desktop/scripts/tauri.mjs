#!/usr/bin/env node
// Runs the Tauri CLI for apps/desktop with config that is computed rather than
// hard-coded in tauri.conf.json:
//   - the version from APP_VERSION (CI: the tag), else package.json;
//   - productName from APP_NAME in shared/config.ts (the app will be renamed there);
//   - the updater (endpoint + public key, signed update artifacts) only when
//     TAURI_SIGNING_PRIVATE_KEY and TAURI_UPDATER_PUBKEY are set, so builds without
//     secrets still work, just unsigned and without auto-update.
// Empty signing variables (GitHub passes "" for secrets that don't exist) are
// removed, so the bundler skips signing instead of failing on them.
//
//   node apps/desktop/scripts/tauri.mjs dev | build [tauri args…]
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, '..');
const root = join(desktop, '..', '..');

/** The product name: APP_NAME from the environment, else shared/config.ts's DEFAULT_APP_NAME. */
export function appName(source = readFileSync(join(root, 'shared/config.ts'), 'utf8'), env = process.env) {
  if (env.APP_NAME?.trim()) return env.APP_NAME.trim();
  const m = source.match(/export const (?:DEFAULT_)?APP_NAME(?::\s*string)?\s*=\s*['"]([^'"]+)['"]/);
  if (!m) throw new Error('APP_NAME not found in shared/config.ts');
  return m[1];
}

export function computedConfig(env = process.env) {
  const config = { productName: appName() };
  // CI sets APP_VERSION from the tag (v1.2.3 → 1.2.3); otherwise package.json's version is used.
  if (env.APP_VERSION) config.version = env.APP_VERSION.replace(/^v/, '');
  if (env.TAURI_SIGNING_PRIVATE_KEY && env.TAURI_UPDATER_PUBKEY) {
    config.bundle = { createUpdaterArtifacts: true };
    config.plugins = {
      updater: {
        pubkey: env.TAURI_UPDATER_PUBKEY,
        // Our own download host (docs/DOWNLOADS.md), not GitHub Releases (the repo goes private). latest/latest.json
        // changes only when release-finish.sh publishes a release as Latest, so drafts never reach users.
        endpoints: [env.TAURI_UPDATER_ENDPOINT || 'https://downloads.notiveloapp.com/latest/latest.json'],
      },
    };
  }
  return config;
}

const SIGNING_VARS = [
  'TAURI_SIGNING_PRIVATE_KEY',
  'TAURI_SIGNING_PRIVATE_KEY_PASSWORD',
  'TAURI_UPDATER_PUBKEY',
  'APPLE_CERTIFICATE',
  'APPLE_CERTIFICATE_PASSWORD',
  'APPLE_SIGNING_IDENTITY',
  'APPLE_ID',
  'APPLE_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_ISSUER',
  'APPLE_API_KEY_PATH',
];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = { ...process.env };
  for (const k of SIGNING_VARS) if (!env[k]) delete env[k];
  // A key without a password still needs the variable (empty), or the CLI prompts for one.
  if (env.TAURI_SIGNING_PRIVATE_KEY) env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= '';
  const [cmd = 'dev', ...rest] = process.argv.slice(2);
  const args = [cmd, '--config', JSON.stringify(computedConfig(env)), ...rest];
  // Run the CLI's JS entry with node directly: going through tauri.cmd needs `shell: true` on Windows,
  // and cmd.exe strips the quotes from the JSON --config argument.
  const cli = join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: desktop, env, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
