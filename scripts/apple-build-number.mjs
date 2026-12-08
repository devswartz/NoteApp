// The next build number (CFBundleVersion) for the native Apple app of a release. Used by .github/workflows/apple-release.yml.
//
//   ASC_KEY_P8=... ASC_KEY_ID=... ASC_ISSUER_ID=... node scripts/apple-build-number.mjs
//   node scripts/apple-build-number.mjs --next-after 512.279      (offline: just the rule)
//
// Prints one line: the build number. Rule: take the highest build number of ANY build of com.devswartz.notivelo in App Store
// Connect (iOS and macOS, every version, expired too), compare part by part, and bump its third part:
//   512.279   -> 512.279.1      (the newest build came from apple-native.yml's TestFlight scheme <mobile run>.<run>)
//   512.279.1 -> 512.279.2      (the newest build was a release)
//   520       -> 520.0.1        (an old single-number build)
// So a release build is higher than every build ever uploaded (macOS wants a higher number than the approved one), and the
// next apple-native.yml TestFlight build (<mobile run>.<its next run>, e.g. 512.280) is higher again. Nothing is written.
import { createSign } from 'node:crypto';

const env = process.env;
const BASE = env.ASC_API_BASE || 'https://api.appstoreconnect.apple.com';
const BUNDLE_ID = env.BUNDLE_ID || 'com.devswartz.notivelo';

export function cmp(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

export function nextAfter(max) {
  const p = String(max || '0').split('.').map((x) => Number(x) || 0);
  while (p.length < 3) p.push(0);
  p.length = 3;
  p[2] += 1;
  return p.join('.');
}

function token() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'ES256', kid: env.ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' })}`;
  return `${body}.${createSign('SHA256').update(body).sign({ key: env.ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function get(path) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(path.startsWith('http') ? path : `${BASE}${path}`, { headers: { Authorization: `Bearer ${token()}` } });
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
      continue;
    }
    if (!res.ok) throw new Error(`GET ${path.split('?')[0]}: HTTP ${res.status}`);
    return res.json();
  }
}

async function main() {
  const i = process.argv.indexOf('--next-after');
  if (i > 0) {
    console.log(nextAfter(process.argv[i + 1]));
    return;
  }
  for (const k of ['ASC_KEY_P8', 'ASC_KEY_ID', 'ASC_ISSUER_ID']) if (!env[k]) throw new Error(`${k} is not set`);
  const apps = (await get(`/v1/apps?filter[bundleId]=${encodeURIComponent(BUNDLE_ID)}&fields[apps]=bundleId`)).data ?? [];
  const app = apps.find((a) => a.attributes.bundleId === BUNDLE_ID);
  if (!app) throw new Error(`no app ${BUNDLE_ID} in App Store Connect`);
  let max = '0';
  let count = 0;
  for (let next = `/v1/builds?filter[app]=${app.id}&fields[builds]=version&limit=200`; next; ) {
    const page = await get(next);
    for (const b of page.data ?? []) {
      count++;
      if (/^\d+(\.\d+){0,2}$/.test(b.attributes.version) && cmp(b.attributes.version, max) > 0) max = b.attributes.version;
    }
    next = page.links?.next ?? null;
  }
  console.error(`${count} builds of ${BUNDLE_ID} in App Store Connect; highest build number ${max}`);
  console.log(nextAfter(max));
}

main().catch((e) => {
  console.error(`::error::apple-build-number: ${e.message}`);
  process.exit(1);
});
