// Test helper: starts the real server (API + collab WebSocket) on a random
// port with an in-memory SQLite database and a temporary DATA_DIR.
//
//   import { startTestApp } from './helpers/app.ts';
//   const app = await startTestApp();          // in before()
//   const alice = await app.signUp('Alice');   // { token, user, wsId }
//   const r = await app.call('GET', `/workspaces/${alice.wsId}/tree`, alice.token);
//   await app.close();                         // in after()
//
// node --test runs each test file in its own process, so each file gets a
// fresh database. Tests in one file share it: use unique names/emails.
import './env.ts'; // first: sets DB_FILE, DATA_DIR, … before any server module loads
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { User } from '../../shared/types.ts';
import { signUploadPath, type FileKey } from '../../shared/fileLinks.ts';

export interface TestResponse<T> {
  status: number;
  data: T;
}

export interface TestUser {
  /** Access token. */
  token: string;
  refreshToken: string;
  user: User;
  /** The user's personal workspace, created at sign-up. */
  wsId: string;
  /** Key for signing upload links (shared/fileLinks.ts). */
  fileKey: FileKey;
}

/** bcrypt cost for test servers: the minimum (4) instead of production's 10, i.e. ~64x less CPU per hash. */
export const TEST_BCRYPT_ROUNDS = 4;

/**
 * Hash passwords at TEST_BCRYPT_ROUNDS. Every sign-up and login hashes or checks a password; at the production
 * cost that is most of the CPU a test file uses, and with many test files in parallel on a shared runner it made
 * unrelated timing assertions flaky. Nothing but the cost changes: hashes and checks are real bcrypt. The production
 * cost is asserted in tests/password.test.ts, which keeps it (startTestApp({ prodBcryptCost: true })).
 */
async function useTestBcryptCost() {
  const bcrypt = (await import('bcryptjs')).default as unknown as Record<string, unknown> & { testCost?: true };
  if (bcrypt.testCost) return;
  bcrypt.testCost = true;
  const cap = (rounds: unknown) => (typeof rounds === 'number' ? Math.min(rounds, TEST_BCRYPT_ROUNDS) : rounds);
  for (const name of ['hash', 'hashSync', 'genSalt', 'genSaltSync']) {
    const real = bcrypt[name] as (...args: unknown[]) => unknown;
    bcrypt[name] = (...args: unknown[]) => {
      // hash(s, rounds|salt, ...), genSalt(rounds, ...)
      const i = name.startsWith('hash') ? 1 : 0;
      args[i] = cap(args[i]);
      return real(...args);
    };
  }
}

export async function startTestApp(opts: { prodBcryptCost?: boolean } = {}) {
  // Before the server modules are imported: server/routes/auth.ts makes its dummy hash at import time.
  if (!opts.prodBcryptCost) await useTestBcryptCost();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-test-'));
  // Must be set before the server modules are first imported (see ./env.ts).
  process.env.DB_FILE = ':memory:';
  process.env.DATA_DIR = tmp;

  const { createServer } = await import('../../server/app.ts');
  const { DB_DRIVER, DB_FILE } = await import('../../server/config.ts');
  if (DB_DRIVER !== 'postgres' && DB_FILE !== ':memory:')
    throw new Error(`The test server would use the database file ${DB_FILE}: a server module was imported before tests/helpers/app.ts (or ./env.ts). Import the helper first.`);
  const { server, collab, events } = createServer({ serveWeb: false });
  // The test client (fetch) shares this process and its event loop with the server. When the loop
  // stalls for longer than the server's idle keep-alive timeout (5 s; a busy CI runner, a big
  // synchronous Postgres export), the server's timer and the client's next request wake up together:
  // the server closes the idle socket as the client reuses it, and fetch fails with ECONNRESET. Two
  // separate processes can't race like that, so leave closing idle sockets to the client here
  // (undici drops them after 4 s on its own).
  server.keepAliveTimeout = 0;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function call<T = any>(method: string, url: string, token?: string, body?: unknown): Promise<TestResponse<T>> {
    const res = await fetch(`${origin}/api${url}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).catch((e: Error & { cause?: { code?: string; message?: string } }) => {
      // undici only says "fetch failed"; the cause (connect timeout, reset, refused) is what tells flakes apart.
      throw new Error(`${method} ${url}: ${e.message} (${e.cause?.code ?? ''} ${e.cause?.message ?? ''})`, { cause: e });
    });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
  }

  let seq = 0;
  async function signUp(name: string, email = `${name.toLowerCase().replace(/\W+/g, '')}-${++seq}@example.com`): Promise<TestUser> {
    const r = await call('POST', '/auth/register', undefined, { name, email, password: 'password123' });
    if (r.status !== 200) throw new Error(`sign-up failed: ${r.status} ${JSON.stringify(r.data)}`);
    const ws = await call('GET', '/workspaces', r.data.accessToken);
    return { token: r.data.accessToken, refreshToken: r.data.refreshToken, user: r.data.user, wsId: ws.data[0].id, fileKey: r.data.fileKey };
  }

  /** Fetch an upload ("/uploads/<id><ext>") as `who`, with a signed link (or unsigned, without `who`). */
  function fetchFile(url: string, who?: { fileKey: FileKey }, init?: RequestInit) {
    return fetch(origin + (who ? signUploadPath(url, who.fileKey) : url), init);
  }

  async function close() {
    // Upgraded sockets aren't HTTP connections: end them too, or their ping timers keep the test process alive.
    for (const wss of [collab, events]) for (const c of wss.clients) c.terminate();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  return { origin, wsOrigin: origin.replace(/^http/, 'ws'), call, signUp, fetchFile, close };
}

export type TestApp = Awaited<ReturnType<typeof startTestApp>>;
