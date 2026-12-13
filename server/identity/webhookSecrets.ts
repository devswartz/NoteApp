// The core webhook secrets (Church Platform orgs contract §6.1, §14.2; docs/design/core-org-authority.md).
// CORE_WEBHOOK_SECRET_FILE (default /etc/notivelo/core_webhook_secret), plus the same path + ".next" and + "_previous"
// when present (rotation). Each: 64 lower-case hex characters, used as their ASCII bytes. The legacy
// CORE_WEBHOOK_SECRET env value is accepted next to them. Values are never logged.
import fs from 'node:fs';
import { log } from '../log.ts';
import { oidcSettings } from './config.ts';

export const DEFAULT_WEBHOOK_SECRET_FILE = '/etc/notivelo/core_webhook_secret';
export const webhookSecretFile = (env: NodeJS.ProcessEnv = process.env) => (env.CORE_WEBHOOK_SECRET_FILE || DEFAULT_WEBHOOK_SECRET_FILE).trim();

let secretCache: { at: number; file: string; secrets: string[] } | null = null;
const badFormatLogged = new Set<string>();

/** The webhook secrets in effect: the files (current, .next, _previous) then the legacy env value. Cached 5 s. */
export function webhookSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const file = webhookSecretFile(env);
  const legacy = oidcSettings(env)?.webhookSecrets ?? [];
  if (!secretCache || secretCache.file !== file || Date.now() - secretCache.at > 5000) {
    const fromFiles: string[] = [];
    for (const f of [file, `${file}.next`, `${file}_previous`]) {
      let raw: string;
      try {
        raw = fs.readFileSync(f, 'utf8');
      } catch {
        continue;
      }
      const v = raw.split(/\r?\n/)[0].trim();
      if (!v) continue;
      if (!/^[0-9a-f]{64}$/.test(v) && !badFormatLogged.has(f)) {
        badFormatLogged.add(f);
        log.warn('core webhook secret file is not 64 lower-case hex characters (used as is)', { file: f });
      }
      fromFiles.push(v);
    }
    secretCache = { at: Date.now(), file, secrets: fromFiles };
  }
  return [...new Set([...secretCache.secrets, ...legacy])];
}

/** Tests: forget the cached secrets. */
export const resetWebhookSecrets = () => {
  secretCache = null;
};
