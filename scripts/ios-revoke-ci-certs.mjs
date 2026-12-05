// Revokes the development certificate THIS workflow run made, and nothing else. Used by .github/workflows/apple-native.yml and
// mobile.yml around the archive step. Same App Store Connect API key the release uses; no dependencies.
//
//   node scripts/ios-revoke-ci-certs.mjs snapshot <before.json>
//       Before the archive: records the ids of every certificate in the account (and the time) in <before.json>.
//   node scripts/ios-revoke-ci-certs.mjs revoke <before.json> <archive-certs-dir> [--dry-run]
//       After the archive: revokes a certificate only if ALL of these hold (otherwise it revokes nothing):
//         1. APPLE_DEV_CERTIFICATE_SERIAL (repository variable, "<id> <serial>") is set, well-formed, and names a certificate
//            that is in the account (fail closed);
//         2. its id is NOT in <before.json>, i.e. it appeared during this run's window, and its notBefore is inside that window;
//         3. its DER is byte-identical to (and its serial equal to) a signing certificate extracted from this run's own archive
//            (codesign --extract-certificates into <archive-certs-dir>);
//         4. it is not allow-listed and not the certificate imported on this run (DEV_CERT_SERIAL).
//   node scripts/ios-revoke-ci-certs.mjs list
//       Read-only: prints id, type, serial and name of every certificate.
//
// Why so strict: Notivelo shares its Apple team and its App Store Connect key with another project (Casa). Every certificate
// made through the API is named "Apple Development: Created via API", whoever made it, so a name never proves ownership.
// The only proof is "it did not exist before this run, and this run's archive is signed with it" (a runner can only sign with
// a certificate whose private key is in its own keychain). With the imported certificate in use Xcode makes none, so normally
// nothing is revoked. It never deletes profiles (Xcode-managed profile names are shared too). It logs ids, serials and names,
// never keys. Failures never fail the build; they only warn and revoke nothing. See docs/audit/certificate-creation.md.
import { createHash, createSign, X509Certificate } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { ASC_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID } = process.env;
const args = process.argv.slice(2).filter((a) => a !== '--dry-run');
const dry = process.argv.includes('--dry-run');
const [cmd, beforeFile, certsDir] = args;
const warn = (m) => console.log(`::warning::${m}`);

if (!['snapshot', 'revoke', 'list'].includes(cmd) || (cmd === 'snapshot' && !beforeFile) || (cmd === 'revoke' && (!beforeFile || !certsDir))) {
  warn('usage: ios-revoke-ci-certs.mjs snapshot <before.json> | revoke <before.json> <archive-certs-dir> [--dry-run] | list. Nothing done.');
  process.exit(0);
}
if (!ASC_KEY_P8 || !ASC_KEY_ID || !ASC_ISSUER_ID) {
  warn('ASC_KEY_P8, ASC_KEY_ID and ASC_ISSUER_ID are needed; nothing done.');
  process.exit(0);
}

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

/** Every certificate in the account (all types, all pages). */
async function allCerts() {
  const out = [];
  for (let next = '/v1/certificates?limit=200'; next; ) {
    const page = await api('GET', next);
    out.push(...(page.data ?? []));
    next = page.links?.next ? page.links.next.replace('https://api.appstoreconnect.apple.com', '') : null;
  }
  return out;
}

const norm = (v) => String(v ?? '').trim().toUpperCase().replace(/^0+/, '');
const values = (v) => String(v ?? '').split(/[\s,]+/).map(norm).filter(Boolean);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const name = (c) => c.attributes.displayName ?? c.attributes.name ?? '?';
const DEV_TYPES = new Set(['DEVELOPMENT', 'IOS_DEVELOPMENT', 'MAC_APP_DEVELOPMENT']);
// Apple backdates notBefore (and the expiry) by about 10 minutes, so the window opens 30 minutes before the snapshot.
const BACKDATE_MS = 30 * 60 * 1000;
const SLACK_MS = 5 * 60 * 1000;

try {
  if (cmd === 'list') {
    for (const c of await allCerts()) {
      console.log(`${c.id}\t${c.attributes.certificateType}\tserial ${c.attributes.serialNumber ?? '?'}\t${name(c)}\texpires ${c.attributes.expirationDate ?? '?'}`);
    }
  } else if (cmd === 'snapshot') {
    const takenAt = new Date().toISOString();
    const ids = (await allCerts()).map((c) => c.id);
    writeFileSync(beforeFile, JSON.stringify({ takenAt, ids }));
    console.log(`Recorded ${ids.length} certificate id(s) in the account at ${takenAt} (before the archive).`);
  } else {
    await revoke();
  }
} catch (e) {
  warn(`Certificate step failed, nothing (more) revoked: ${e.message}`);
}

async function revoke() {
  // 1. Fail closed on the allow-list variable.
  const allowList = values(process.env.APPLE_DEV_CERTIFICATE_SERIAL);
  const imported = values(process.env.DEV_CERT_SERIAL);
  if (allowList.length === 0 || !allowList.every((v) => /^[0-9A-Z]{6,40}$/.test(v))) {
    warn('APPLE_DEV_CERTIFICATE_SERIAL is unset, empty or malformed, so nothing is revoked (fail closed). See docs/audit/certificate-creation.md.');
    return;
  }

  // 2. This run's window.
  let before;
  try {
    before = JSON.parse(readFileSync(beforeFile, 'utf8'));
  } catch {
    before = null;
  }
  const takenAt = Date.parse(before?.takenAt ?? '');
  if (!before || !Array.isArray(before.ids) || !Number.isFinite(takenAt)) {
    warn(`No certificate snapshot from before the archive (${beforeFile}), so no certificate can be proven to be this run's; nothing is revoked.`);
    return;
  }
  const existedBefore = new Set(before.ids);

  // 3. The signing certificates in this run's own archive(s).
  const signers = [];
  let files = [];
  try {
    files = readdirSync(certsDir);
  } catch {
    files = [];
  }
  for (const f of files) {
    try {
      const x = new X509Certificate(readFileSync(join(certsDir, f)));
      if (!x.ca) signers.push({ der: sha256(x.raw), serial: norm(x.serialNumber), subject: x.subject.replace(/\n/g, ', ') });
    } catch {
      // not a certificate; ignore
    }
  }
  if (signers.length === 0) {
    console.log('No signing certificate extracted from this run\'s archive, so nothing can be proven to be this run\'s; nothing is revoked.');
    return;
  }
  for (const s of signers) console.log(`archive signed by serial ${s.serial} (${s.subject})`);

  const certs = await allCerts();
  const isAllowListed = (c) => allowList.includes(norm(c.id)) || allowList.includes(norm(c.attributes.serialNumber));
  if (!certs.some(isAllowListed)) {
    warn('The allow-listed certificate (APPLE_DEV_CERTIFICATE_SERIAL) is not in the account (revoked elsewhere or expired), so the allow-list is not valid; nothing is revoked (fail closed). Make a new one with apple-dev-cert.yml.');
    return;
  }

  const fresh = certs.filter((c) => !existedBefore.has(c.id));
  console.log(`${certs.length} certificate(s) in the account; ${fresh.length} new since ${before.takenAt}.`);
  const now = Date.now();
  let revoked = 0;
  for (const c of fresh) {
    const serial = norm(c.attributes.serialNumber);
    const skip = (why) => console.log(`not revoking ${c.id} (${name(c)}, serial ${serial || '?'}): ${why}`);
    if (!DEV_TYPES.has(c.attributes.certificateType)) { skip(`type ${c.attributes.certificateType} is not a development certificate`); continue; }
    if (isAllowListed(c)) { skip('allow-listed'); continue; }
    if (imported.includes(serial)) { skip('imported on this run'); continue; }
    let x;
    try {
      x = new X509Certificate(Buffer.from(c.attributes.certificateContent ?? '', 'base64'));
    } catch {
      skip('Apple returned no readable certificate content, so it cannot be matched to this run\'s archive'); continue;
    }
    const issued = (x.validFromDate ?? new Date(x.validFrom)).getTime();
    if (!(issued >= takenAt - BACKDATE_MS && issued <= now + SLACK_MS)) { skip(`issued ${x.validFrom}, outside this run's window`); continue; }
    const der = sha256(x.raw);
    if (norm(x.serialNumber) !== serial || !signers.some((s) => s.der === der && s.serial === serial)) {
      skip('not the certificate this run\'s archive is signed with (made by someone else in the shared team)'); continue;
    }
    console.log(`${dry ? 'would revoke' : 'revoking'} certificate ${c.id}: ${name(c)}, serial ${serial}, made by this run's archive`);
    if (!dry) await api('DELETE', `/v1/certificates/${c.id}`);
    revoked++;
  }
  console.log(`${dry ? 'Would revoke' : 'Revoked'} ${revoked} certificate(s).`);
}
