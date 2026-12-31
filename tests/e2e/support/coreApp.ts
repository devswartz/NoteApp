// A second app server for specs that need the Universal Core sign-in (a web session in an HttpOnly cookie): the mock
// core (tests/fixtures/mockCore.ts) and the real server in AUTH_MODE=oidc, serving the built web app (dist/).
// playwright.config.ts' own servers all run AUTH_MODE=local, so a spec starts this one itself:
//
//   node --import tsx tests/e2e/support/coreApp.ts
//
// It prints one line, `READY {"origin":"http://127.0.0.1:<port>","issuer":"...","email":"..."}`, and runs until killed.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { startMockCore } from '../../fixtures/mockCore.ts';

const EMAIL = 'core-person@e2e.test';

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-e2e-core-'));
process.on('exit', () => fs.rmSync(dataDir, { recursive: true, force: true }));

const core = await startMockCore({ appOrigin: origin });
core.addAccount({ email: EMAIL, name: 'Core Person' }); // the first account: the mock signs it in without asking

// Before any server module loads (server/config.ts reads these once).
Object.assign(process.env, {
  NODE_ENV: 'test',
  PORT: String(port),
  PUBLIC_URL: origin,
  DATA_DIR: dataDir,
  JWT_SECRET: 'e2e-only-secret-not-used-anywhere-else-0123456789',
  GIT_SHA: 'e2e',
  SIGNUP_MODE: 'open',
  MAIL_QUIET: '1',
  AUTH_MODE: 'oidc',
  CORE_ISSUER: core.issuer,
  OIDC_CLIENT_ID: core.webClientId,
  OIDC_CLIENT_SECRET: core.webClientSecret,
  OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
  OIDC_PROVIDER_NAME: 'Mock Core',
});
delete process.env.DB_FILE;
await import('../../../server/index.ts');

// The server listens asynchronously: say READY once it answers.
for (let i = 0; ; i++) {
  const ok = await fetch(`${origin}/api/health`).then(
    (r) => r.ok,
    () => false,
  );
  if (ok) break;
  if (i > 200) throw new Error('the app server did not start');
  await new Promise((r) => setTimeout(r, 100));
}
console.log(`READY ${JSON.stringify({ origin, issuer: core.issuer, email: EMAIL })}`);
