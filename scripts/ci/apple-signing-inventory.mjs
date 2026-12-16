// Read-only inventory of the Apple team's signing assets (docs/APPLE-SIGNING-CI.md): every certificate, every provisioning
// profile (with its bundle id and the certificates it contains) and the app's bundle ids. Only GET requests: it never creates,
// revokes or deletes anything. Prints ids, types, serials, names and dates: public metadata, never keys.
//
//   ASC_KEY_P8=... ASC_KEY_ID=... ASC_ISSUER_ID=... node scripts/ci/apple-signing-inventory.mjs
import { createSign } from 'node:crypto';

const { ASC_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID } = process.env;
if (!ASC_KEY_P8 || !ASC_KEY_ID || !ASC_ISSUER_ID) {
  console.log('::error::ASC_KEY_P8, ASC_KEY_ID and ASC_ISSUER_ID are needed.');
  process.exit(1);
}

function token() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: ASC_ISSUER_ID, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
  return `${body}.${createSign('SHA256').update(body).sign({ key: ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function get(path) {
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, { headers: { Authorization: `Bearer ${token()}` } });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${(data.errors ?? []).map((e) => `${e.title}: ${e.detail}`).join('; ')}`);
  return data;
}

/** Every page of a list endpoint, with its included resources. */
async function all(path) {
  const data = [];
  const included = [];
  for (let next = `${path}${path.includes('?') ? '&' : '?'}limit=200`; next; ) {
    const page = await get(next);
    data.push(...(page.data ?? []));
    included.push(...(page.included ?? []));
    next = page.links?.next ? page.links.next.replace('https://api.appstoreconnect.apple.com', '') : null;
  }
  return { data, included };
}

const certs = (await all('/v1/certificates')).data;
console.log(`## ${certs.length} certificate(s)`);
console.log('id\ttype\tserial\tname\texpires\tplatform');
for (const c of certs.sort((a, b) => `${a.attributes.certificateType}${a.attributes.expirationDate}`.localeCompare(`${b.attributes.certificateType}${b.attributes.expirationDate}`))) {
  const a = c.attributes;
  console.log(`${c.id}\t${a.certificateType}\t${a.serialNumber ?? '?'}\t${a.displayName ?? a.name ?? '?'}${a.name && a.displayName && a.name !== a.displayName ? ` (${a.name})` : ''}\t${a.expirationDate ?? '?'}\t${a.platform ?? ''}`);
}

const { data: profiles, included } = await all('/v1/profiles?include=bundleId,certificates&fields[bundleIds]=identifier,platform&fields[certificates]=serialNumber,certificateType');
const byKey = new Map(included.map((r) => [`${r.type}/${r.id}`, r]));
console.log(`\n## ${profiles.length} provisioning profile(s)`);
console.log('id\ttype\tstate\tname\tbundle id\texpires\tcertificate ids');
for (const p of profiles) {
  const a = p.attributes;
  const bid = p.relationships?.bundleId?.data;
  const bundle = bid ? byKey.get(`bundleIds/${bid.id}`)?.attributes?.identifier ?? bid.id : '?';
  const certIds = (p.relationships?.certificates?.data ?? []).map((c) => c.id).join(',');
  console.log(`${p.id}\t${a.profileType}\t${a.profileState}\t${a.name}\t${bundle}\t${a.expirationDate ?? '?'}\t${certIds}`);
}

const bundles = (await all('/v1/bundleIds?fields[bundleIds]=identifier,name,platform')).data;
console.log(`\n## ${bundles.length} bundle id(s)`);
for (const b of bundles) console.log(`${b.id}\t${b.attributes.identifier}\t${b.attributes.platform}\t${b.attributes.name}`);
