// Creates (or revokes) ONE Apple Development certificate through the App Store Connect API, for
// .github/workflows/apple-dev-cert.yml. Same ES256 token as scripts/ios-revoke-ci-certs.mjs; no dependencies.
//
//   ASC_KEY_P8=... ASC_KEY_ID=... ASC_ISSUER_ID=... node scripts/apple-dev-cert.mjs create <csr.pem> <out-cert.der>
//   ASC_KEY_P8=... ASC_KEY_ID=... ASC_ISSUER_ID=... node scripts/apple-dev-cert.mjs revoke <certificate-id>
//
// "create" writes the certificate (DER) to <out-cert.der> and prints the certificate id, serial number, name and expiry (none of
// them secret). With GITHUB_OUTPUT set it also writes id= and serial= there. It never prints keys or the certificate itself.
// Apple names API-made certificates "Apple Development: Created via API (…)" whatever the CSR says, so the revoke script spares
// this one by id/serial (APPLE_DEV_CERTIFICATE_SERIAL), not by name.
import { createSign } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const { ASC_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID, GITHUB_OUTPUT } = process.env;
const [cmd, a, b] = process.argv.slice(2);
if (!ASC_KEY_P8 || !ASC_KEY_ID || !ASC_ISSUER_ID) {
  console.error('ASC_KEY_P8, ASC_KEY_ID and ASC_ISSUER_ID are required.');
  process.exit(1);
}

function token() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: ASC_ISSUER_ID, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
  return `${body}.${createSign('SHA256').update(body).sign({ key: ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function api(method, path, json) {
  const headers = { Authorization: `Bearer ${token()}` };
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, { method, headers, body: json ? JSON.stringify(json) : undefined });
  if (res.status === 204) return {};
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${(data.errors ?? []).map((e) => `${e.title}: ${e.detail}`).join('; ')}`);
  return data;
}

if (cmd === 'create' && a && b) {
  const csr = readFileSync(a, 'utf8');
  const res = await api('POST', '/v1/certificates', {
    data: { type: 'certificates', attributes: { certificateType: 'DEVELOPMENT', csrContent: csr } },
  });
  const c = res.data;
  const at = c?.attributes ?? {};
  if (!c?.id || !at.certificateContent) throw new Error('Apple returned no certificate.');
  writeFileSync(b, Buffer.from(at.certificateContent, 'base64'), { mode: 0o600 });
  console.log(`Created certificate ${c.id}: ${at.name ?? '?'} / ${at.displayName ?? '?'}, serial ${at.serialNumber ?? '?'}, expires ${at.expirationDate ?? '?'}`);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `id=${c.id}\nserial=${at.serialNumber ?? ''}\n`);
} else if (cmd === 'revoke' && a) {
  await api('DELETE', `/v1/certificates/${encodeURIComponent(a)}`);
  console.log(`Revoked certificate ${a}.`);
} else {
  console.error('usage: apple-dev-cert.mjs create <csr.pem> <out-cert.der> | revoke <certificate-id>');
  process.exit(2);
}
