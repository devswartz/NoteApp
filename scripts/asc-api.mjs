// App Store Connect API helpers shared by scripts/store-submit.mjs and scripts/store-screenshots.mjs.
// Auth: a JWT signed with the API key from ASC_KEY_P8 / ASC_KEY_ID / ASC_ISSUER_ID (repository secrets). Nothing here logs
// the key, the token, or the bodies of App Review details (demo account and contact).
import { createSign } from 'node:crypto';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class ApiError extends Error {
  constructor(method, path, status, errors) {
    super(`${method} ${path.split('?')[0]}: HTTP ${status} ${errors.map((e) => `${e.code ?? ''} ${e.title ?? ''}: ${e.detail ?? ''}`.trim()).join('; ')}`);
    this.status = status;
    this.errors = errors;
  }
}

/** Returns { api, all } bound to one key. `dry`: writes are only logged (GETs still run). */
export function createAsc({ env = process.env, dry = false, base = env.ASC_API_BASE || 'https://api.appstoreconnect.apple.com' } = {}) {
  function token() {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: 'ES256', kid: env.ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' })}`;
    return `${body}.${createSign('SHA256').update(body).sign({ key: env.ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  }

  /** One request; retries rate limits, server errors and network failures with backoff. */
  async function api(method, path, body) {
    const write = method !== 'GET';
    if (write && dry) {
      // Review details hold the demo account and contact: never print their bodies.
      console.log(`  [dry run] would ${method} ${path} ${body && !/ReviewDetail/i.test(path) ? JSON.stringify(body) : ''}`);
      return { data: body?.data ? { id: 'dry-run', ...body.data } : null };
    }
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetch(path.startsWith('http') ? path : `${base}${path}`, {
          method,
          headers: { Authorization: `Bearer ${token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        if (attempt >= 5) throw new Error(`${method} ${path.split('?')[0]}: ${e.message}`);
        await sleep(2000 * 2 ** attempt);
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 5) {
        console.log(`  ${method} ${path.split('?')[0]}: HTTP ${res.status}, retrying`);
        await sleep(2000 * 2 ** attempt);
        continue;
      }
      if (res.status === 204) return {};
      const text = await res.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { errors: [{ title: 'non-JSON response', detail: text.slice(0, 200) }] };
      }
      if (!res.ok) throw new ApiError(method, path, res.status, data.errors ?? []);
      return data;
    }
  }

  async function all(path) {
    const out = [];
    for (let next = path; next; ) {
      const page = await api('GET', next);
      out.push(...(page.data ?? []));
      next = page.links?.next ?? null;
    }
    return out;
  }

  return { api, all };
}
