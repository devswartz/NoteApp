// Lists the most recent builds of com.devswartz.notivelo on App Store Connect with Apple's processing state
// (PROCESSING, VALID, FAILED, INVALID), so CI logs show whether earlier 1.99.x uploads went through. Read-only.
//
//   ASC_KEY_P8=... ASC_KEY_ID=... ASC_ISSUER_ID=... node apps/apple/scripts/testflight-builds.mjs [count]
//
// App Store Connect lists an upload only a minute or so after it finished, so a listing made straight after an upload
// lacks that build (it looked as if the Mac upload of 1.99.812 had not happened). With EXPECT_BUILD (the build number,
// e.g. 433.812) and EXPECT_PLATFORMS (e.g. "IOS MAC_OS") the listing is repeated until those builds are in it, at most
// EXPECT_WAIT_SECONDS (default 300).
//
// Never fails the build: problems are printed as warnings.
import { createSign } from 'node:crypto';

const { ASC_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID, EXPECT_BUILD } = process.env;
const BUNDLE_ID = 'com.devswartz.notivelo';
const count = Number(process.argv[2] ?? 10);
const expectPlatforms = EXPECT_BUILD ? (process.env.EXPECT_PLATFORMS ?? '').split(/[\s,]+/).filter(Boolean) : [];
const waitSeconds = Number(process.env.EXPECT_WAIT_SECONDS ?? 300);

function token() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: ASC_ISSUER_ID, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
  return `${body}.${createSign('SHA256').update(body).sign({ key: ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function get(path) {
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, { headers: { Authorization: `Bearer ${token()}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${(data.errors ?? []).map((e) => `${e.title}: ${e.detail}`).join('; ')}`);
  return data;
}

async function recentBuilds(appId) {
  const builds = await get(
    `/v1/builds?filter[app]=${appId}&sort=-uploadedDate&limit=${count}&include=preReleaseVersion` +
      '&fields[builds]=version,processingState,uploadedDate,expired,preReleaseVersion&fields[preReleaseVersions]=version,platform',
  );
  const versions = new Map((builds.included ?? []).map((v) => [v.id, v.attributes]));
  return (builds.data ?? []).map((b) => {
    const v = versions.get(b.relationships?.preReleaseVersion?.data?.id);
    return { ...b.attributes, platform: v?.platform ?? '?', marketing: v?.version ?? '?', build: b.attributes.version };
  });
}

try {
  if (!ASC_KEY_P8 || !ASC_KEY_ID || !ASC_ISSUER_ID) throw new Error('ASC_KEY_P8, ASC_KEY_ID and ASC_ISSUER_ID are needed');
  const apps = await get(`/v1/apps?filter[bundleId]=${BUNDLE_ID}&fields[apps]=bundleId,name`);
  const app = apps.data?.[0];
  if (!app) throw new Error(`no app with bundle ID ${BUNDLE_ID}`);
  const missing = (list) => expectPlatforms.filter((p) => !list.some((b) => b.platform === p && b.build === EXPECT_BUILD));
  const deadline = Date.now() + waitSeconds * 1000;
  let builds = await recentBuilds(app.id);
  while (missing(builds).length && Date.now() < deadline) {
    console.log(`Waiting for App Store Connect to list build ${EXPECT_BUILD} (${missing(builds).join(', ')})...`);
    await new Promise((r) => setTimeout(r, 20_000));
    builds = await recentBuilds(app.id);
  }
  console.log(`Recent builds of ${app.attributes.name} (${BUNDLE_ID}):`);
  for (const a of builds) {
    console.log(`  ${a.platform} ${a.marketing} (${a.build})  ${a.processingState}${a.expired ? ' expired' : ''}  uploaded ${a.uploadedDate}`);
  }
  for (const p of expectPlatforms) {
    const b = builds.find((x) => x.platform === p && x.build === EXPECT_BUILD);
    if (b) console.log(`::notice::App Store Connect lists the ${p} build ${EXPECT_BUILD} (${b.processingState}).`);
    else console.log(`::warning::App Store Connect does not list the ${p} build ${EXPECT_BUILD} after ${waitSeconds} s. It was uploaded, so look again later (Apple may still be processing it, or have rejected it by email).`);
  }
} catch (e) {
  console.log(`::warning::Could not list TestFlight builds: ${e.message}`);
}
