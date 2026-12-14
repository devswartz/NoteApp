// Replaces the App Store screenshots of one platform's App Store version with the PNGs in docs/store/screenshots/.
// Used by scripts/store-submit.mjs (before it submits) and on its own (.github/workflows/store-screenshots.yml):
//
//   ASC_KEY_P8=... ASC_KEY_ID=... ASC_ISSUER_ID=... \
//     node scripts/store-screenshots.mjs --platform IOS|MAC_OS --version 1.5.88 [--dry-run] [--locale en-US] [--dir docs/store/screenshots]
//
// Folders (file name order = screenshot order) and App Store Connect display types (ScreenshotDisplayType has no
// APP_IPHONE_69/63: 6.9" screenshots go in APP_IPHONE_67, 6.3" in APP_IPHONE_61):
//   IOS:    iphone-6.9 -> APP_IPHONE_67, iphone-6.3 -> APP_IPHONE_61, ipad-13 -> APP_IPAD_PRO_3GEN_129
//   MAC_OS: mac -> APP_DESKTOP
// A missing folder is skipped (that display type is left as it is). Other display types are never touched.
//
// Only an EDITABLE version is changed (PREPARE_FOR_SUBMISSION, DEVELOPER_REJECTED, REJECTED, METADATA_REJECTED,
// INVALID_BINARY): Apple doesn't allow screenshot edits while a version is waiting for or in review
// (https://developer.apple.com/help/app-store-connect/reference/app-and-submission-statuses). Then this stops with an error;
// it NEVER removes a version from review.
//
// Per display type of the version's primary-locale localization: find or create the appScreenshotSet; if it already holds
// exactly these files (same MD5s, same order, processed) nothing changes; else delete its screenshots, upload each PNG
// (reserve with POST appScreenshots, PUT every upload operation, commit with uploaded=true + MD5, wait for
// assetDeliveryState COMPLETE), and set the order. --dry-run (or DRY_RUN=1) only reads and logs.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, createAsc, sleep } from './asc-api.mjs';

export const SCREENSHOT_DIR = fileURLToPath(new URL('../docs/store/screenshots/', import.meta.url));

// Folder -> display type, and the pixel sizes App Store Connect accepts for it (either orientation).
export const SETS = {
  IOS: [
    { folder: 'iphone-6.9', type: 'APP_IPHONE_67', sizes: ['1320x2868', '1290x2796', '1284x2778', '1242x2688'] },
    { folder: 'iphone-6.3', type: 'APP_IPHONE_61', sizes: ['1206x2622', '1179x2556', '1170x2532', '1125x2436', '1080x2340'] },
    { folder: 'ipad-13', type: 'APP_IPAD_PRO_3GEN_129', sizes: ['2064x2752', '2048x2732'] },
  ],
  MAC_OS: [{ folder: 'mac', type: 'APP_DESKTOP', sizes: ['2880x1800', '2560x1600', '1440x900', '1280x800'] }],
};
export const EDITABLE_FOR_MEDIA = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);
const MAX_PER_SET = 10;
const NAME = { IOS: 'iOS', MAC_OS: 'macOS' };

class ScreenshotError extends Error {}
const fail = (msg) => {
  throw new ScreenshotError(msg);
};

/** Width, height and whether it has an alpha channel, from the PNG header. */
function pngInfo(buf, file) {
  if (buf.length < 33 || buf.toString('latin1', 1, 4) !== 'PNG' || buf.toString('latin1', 12, 16) !== 'IHDR') fail(`${file} is not a PNG`);
  const colorType = buf[25];
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), alpha: colorType === 4 || colorType === 6 };
}

/** The local files of one platform: [{ type, folder, files: [{ name, path, size, md5, bytes }] }]; checks sizes. */
export function localSets(platform, dir = SCREENSHOT_DIR) {
  const out = [];
  for (const s of SETS[platform] ?? []) {
    const folder = join(dir, s.folder);
    if (!existsSync(folder)) continue;
    const names = readdirSync(folder).filter((n) => n.toLowerCase().endsWith('.png')).sort();
    if (!names.length) continue;
    if (names.length > MAX_PER_SET) fail(`${s.folder}: ${names.length} screenshots, App Store Connect takes at most ${MAX_PER_SET}.`);
    const files = names.map((name) => {
      const path = join(folder, name);
      const bytes = readFileSync(path);
      const { width, height, alpha } = pngInfo(bytes, `${s.folder}/${name}`);
      const okSize = s.sizes.some((sz) => sz === `${width}x${height}` || sz === `${height}x${width}`);
      if (!okSize) fail(`${s.folder}/${name} is ${width}x${height}; ${s.type} takes ${s.sizes.join(', ')} (portrait or landscape).`);
      if (alpha) fail(`${s.folder}/${name} has an alpha channel; App Store screenshots must not have transparency.`);
      return { name, path, size: bytes.length, md5: createHash('md5').update(bytes).digest('hex'), bytes, width, height };
    });
    out.push({ ...s, files });
  }
  return out;
}

async function uploadOne({ api, dry }, setId, f) {
  if (dry) {
    console.log(`  [dry run] would upload ${f.name} (${f.width}x${f.height}, ${f.size} bytes, md5 ${f.md5})`);
    return 'dry-run';
  }
  const shot = (await api('POST', '/v1/appScreenshots', {
    data: { type: 'appScreenshots', attributes: { fileName: f.name, fileSize: f.size }, relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: setId } } } },
  })).data;
  for (const op of shot.attributes.uploadOperations ?? []) {
    const headers = Object.fromEntries((op.requestHeaders ?? []).map((h) => [h.name, h.value]));
    const part = f.bytes.subarray(op.offset, op.offset + op.length);
    for (let attempt = 1; ; attempt++) {
      let status = 0;
      try {
        // Pre-signed URLs: no JWT, and the URL is never printed.
        const res = await fetch(op.url, { method: op.method || 'PUT', headers, body: part });
        status = res.status;
        await res.arrayBuffer();
        if (res.ok) break;
      } catch {
        status = -1;
      }
      if (attempt >= 5) fail(`Uploading ${f.name} (part at offset ${op.offset}) failed: HTTP ${status}.`);
      await sleep(2000 * 2 ** attempt);
    }
  }
  await api('PATCH', `/v1/appScreenshots/${shot.id}`, { data: { type: 'appScreenshots', id: shot.id, attributes: { uploaded: true, sourceFileChecksum: f.md5 } } });
  // Processing takes seconds to a few minutes.
  for (let i = 0; i < 60; i++) {
    const s = (await api('GET', `/v1/appScreenshots/${shot.id}?fields[appScreenshots]=assetDeliveryState,fileName`)).data;
    const st = s.attributes.assetDeliveryState ?? {};
    if (st.state === 'COMPLETE') {
      console.log(`  uploaded ${f.name}`);
      return shot.id;
    }
    if (st.state === 'FAILED') {
      const why = (st.errors ?? []).map((e) => `${e.code ?? ''} ${e.description ?? e.message ?? ''}`.trim()).join('; ');
      fail(`App Store Connect could not process ${f.name}: ${why || 'no reason given'}.`);
    }
    await sleep(5000);
  }
  fail(`${f.name} was uploaded but App Store Connect hadn't finished processing it after 5 minutes.`);
}

/**
 * Replaces the screenshots of `version` (an appStoreVersions resource of `platform`) with the local PNGs.
 * Returns a short summary. Throws (ScreenshotError or ApiError) on failure; never touches review submissions.
 */
export async function replaceScreenshots({ api, all, dry = false, app, version, platform, locale, dir = SCREENSHOT_DIR }) {
  const name = NAME[platform];
  const sets = localSets(platform, dir);
  if (!sets.length) {
    console.log(`No ${name} screenshots in ${dir}; App Store screenshots left as they are.`);
    return 'no local screenshots';
  }
  const state = version.attributes.appVersionState || version.attributes.appStoreState;
  if (!EDITABLE_FOR_MEDIA.has(state)) {
    fail(`${name} ${version.attributes.versionString} is ${state}: App Store Connect doesn't allow screenshot changes in that state ` +
      `(only ${[...EDITABLE_FOR_MEDIA].join(', ')}). Nothing was changed, and this never removes a version from review. To change them ` +
      'now, remove the version from review in App Store Connect yourself, run this again, then resubmit.');
  }
  const locs = await all(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?fields[appStoreVersionLocalizations]=locale&limit=50`);
  let want = locale;
  if (!want) {
    try {
      want = (await api('GET', `/v1/apps/${app.id}?fields[apps]=primaryLocale`)).data.attributes.primaryLocale;
    } catch {
      want = 'en-US';
    }
  }
  const loc = locs.find((l) => l.attributes.locale === want) ?? locs.find((l) => l.attributes.locale.startsWith('en'));
  if (!loc) fail(`${name} ${version.attributes.versionString} has no ${want} localization (has ${locs.map((l) => l.attributes.locale).join(', ') || 'none'}).`);
  console.log(`${name} ${version.attributes.versionString} (${state}), screenshots of localization ${loc.attributes.locale}:`);

  const remote = await all(`/v1/appStoreVersionLocalizations/${loc.id}/appScreenshotSets?fields[appScreenshotSets]=screenshotDisplayType&limit=50`);
  const done = [];
  for (const s of sets) {
    let set = remote.find((r) => r.attributes.screenshotDisplayType === s.type);
    let current = [];
    if (set) {
      current = await all(`/v1/appScreenshotSets/${set.id}/appScreenshots?fields[appScreenshots]=fileName,sourceFileChecksum,assetDeliveryState&limit=50`);
    }
    const same =
      current.length === s.files.length &&
      current.every((c, i) => c.attributes.sourceFileChecksum === s.files[i].md5 && c.attributes.assetDeliveryState?.state === 'COMPLETE');
    if (same) {
      console.log(`${s.type} (${s.folder}): already these ${s.files.length} screenshots; unchanged.`);
      done.push(`${s.type} unchanged`);
      continue;
    }
    console.log(`${s.type} (${s.folder}): replacing ${current.length} screenshot(s) with ${s.files.length}.`);
    if (!set) {
      set = (await api('POST', '/v1/appScreenshotSets', {
        data: { type: 'appScreenshotSets', attributes: { screenshotDisplayType: s.type }, relationships: { appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: loc.id } } } },
      })).data;
    }
    // Deleted first: a set holds at most 10, and old + new may be more. A failure half way is fixed by running again.
    for (const c of current) await api('DELETE', `/v1/appScreenshots/${c.id}`);
    const ids = [];
    for (const f of s.files) ids.push(await uploadOne({ api, dry }, set.id, f));
    if (!dry) {
      await api('PATCH', `/v1/appScreenshotSets/${set.id}/relationships/appScreenshots`, { data: ids.map((id) => ({ type: 'appScreenshots', id })) });
    } else console.log(`  [dry run] would order the set as ${s.files.map((f) => f.name).join(', ')}`);
    done.push(`${s.type} ${s.files.length} replaced`);
  }
  return done.join(', ');
}

// ---- Standalone ----

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const env = process.env;
  const dry = process.argv.includes('--dry-run') || env.DRY_RUN === '1';
  const platform = arg('platform') || env.PLATFORM;
  const versionString = (arg('version') || env.VERSION || '').replace(/^v/, '');
  const bundleId = env.BUNDLE_ID || 'com.devswartz.notivelo';
  const dir = resolve(arg('dir') || env.SCREENSHOTS_DIR || SCREENSHOT_DIR);
  if (!NAME[platform]) fail(`--platform must be IOS or MAC_OS, got "${platform ?? ''}"`);
  if (!/^\d+\.\d+\.\d+$/.test(versionString)) fail(`--version must look like 1.2.3, got "${versionString}"`);
  // Checks the files first, so a bad size fails before anything else (and without secrets).
  const sets = localSets(platform, dir);
  console.log(`${NAME[platform]} screenshots in ${dir}: ${sets.map((s) => `${s.folder} -> ${s.type} (${s.files.length})`).join(', ') || 'none'}`);
  for (const k of ['ASC_KEY_P8', 'ASC_KEY_ID', 'ASC_ISSUER_ID']) if (!env[k]) fail(`${k} is not set (repository secret).`);
  if (dry) console.log('Dry run: reading only.');
  const { api, all } = createAsc({ env, dry });
  const apps = await all(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId,name`);
  const app = apps.find((a) => a.attributes.bundleId === bundleId);
  if (!app) fail(`No app with bundle ID ${bundleId} in App Store Connect.`);
  const versions = await all(
    `/v1/apps/${app.id}/appStoreVersions?filter[platform]=${platform}&filter[versionString]=${encodeURIComponent(versionString)}&fields[appStoreVersions]=versionString,appStoreState,appVersionState&limit=10`,
  );
  const version = versions.find((v) => v.attributes.versionString === versionString);
  if (!version) fail(`${NAME[platform]} has no App Store version ${versionString} yet (Store submit creates it). Nothing changed.`);
  const result = await replaceScreenshots({ api, all, dry, app, version, platform, locale: arg('locale') || env.LOCALE, dir });
  console.log(`::notice::${NAME[platform]} ${versionString} screenshots: ${result}${dry ? ' (dry run, nothing changed)' : ''}`);
  if (env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(env.GITHUB_STEP_SUMMARY, `### ${NAME[platform]} ${versionString} screenshots${dry ? ' (dry run)' : ''}\n${result}\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.log(`::error::Screenshot upload failed: ${e.message}`);
    if (!(e instanceof ScreenshotError) && !(e instanceof ApiError) && e.stack) console.log(e.stack);
    process.exit(1);
  });
}
