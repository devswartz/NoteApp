// One-off: revoke every Apple Development-type certificate except the one to keep. Run by .github/workflows/apple-cert-cleanup.yml.
//   ASC_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID in env; node scripts/apple-cert-cleanup.mjs [--revoke]
// Only DEVELOPMENT / IOS_DEVELOPMENT / MAC_APP_DEVELOPMENT are ever revoked. Prints id, type, name, expiry, serial; never secrets.
import { createSign } from 'node:crypto';

const KEEP_ID = process.env.KEEP_ID || '2K2B4WXJYJ';
const KEEP_SERIAL = (process.env.KEEP_SERIAL || '5A090FF5406FFC7E78ABA9F1D0C46373').toUpperCase();
const DEV_TYPES = new Set(['DEVELOPMENT', 'IOS_DEVELOPMENT', 'MAC_APP_DEVELOPMENT']);
const { ASC_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID } = process.env;
const revoke = process.argv.includes('--revoke');
if (!ASC_KEY_P8 || !ASC_KEY_ID || !ASC_ISSUER_ID) { console.log('::error::ASC secrets missing'); process.exit(1); }

function token() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: ASC_ISSUER_ID, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
  return `${body}.${createSign('SHA256').update(body).sign({ key: ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
async function api(method, path) {
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, { method, headers: { Authorization: `Bearer ${token()}` } });
  if (res.status === 204) return {};
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${(data.errors ?? []).map((e) => `${e.title}: ${e.detail}`).join('; ')}`);
  return data;
}
async function listAll() {
  const out = [];
  for (let next = '/v1/certificates?limit=200'; next; ) {
    const page = await api('GET', next);
    out.push(...(page.data ?? []));
    next = page.links?.next ? page.links.next.replace('https://api.appstoreconnect.apple.com', '') : null;
  }
  return out;
}
const isKept = (c) => c.id === KEEP_ID || (c.attributes.serialNumber ?? '').toUpperCase() === KEEP_SERIAL;
const show = (label, certs) => {
  console.log(`--- ${label}: ${certs.length} certificate(s)`);
  for (const c of certs) {
    const a = c.attributes;
    console.log(`${c.id}\t${a.certificateType}\t${a.displayName ?? a.name}\texpires ${a.expirationDate ?? '?'}\tserial ${a.serialNumber ?? '?'}${isKept(c) ? '\t<== KEEP' : ''}`);
  }
  const by = {};
  for (const c of certs) by[c.attributes.certificateType] = (by[c.attributes.certificateType] ?? 0) + 1;
  console.log('by type:', JSON.stringify(by));
};

const before = await listAll();
show('before', before);
const kept = before.find(isKept);
if (!kept) { console.log('::error::The certificate to keep was not found in the account; refusing to continue.'); process.exit(1); }
console.log(`kept certificate: ${kept.id} type ${kept.attributes.certificateType}, serial ${kept.attributes.serialNumber}`);
const targets = before.filter((c) => DEV_TYPES.has(c.attributes.certificateType) && !isKept(c));
console.log(`${targets.length} development certificate(s) ${revoke ? 'to revoke' : 'would be revoked (dry run)'}.`);
let done = 0, failed = 0;
for (const c of targets) {
  if (!DEV_TYPES.has(c.attributes.certificateType) || isKept(c)) throw new Error('safety check failed');
  if (!revoke) continue;
  try { await api('DELETE', `/v1/certificates/${c.id}`); done++; } catch (e) { failed++; console.log(`::warning::revoke ${c.id} failed: ${e.message}`); }
}
console.log(`revoked ${done}, failed ${failed}.`);
if (revoke) {
  const after = await listAll();
  show('after', after);
  const k = after.find(isKept);
  console.log(k ? `kept certificate ${k.id} still present, serial ${k.attributes.serialNumber}` : '::error::kept certificate is MISSING after cleanup');
  if (!k || failed) process.exit(1);
}
