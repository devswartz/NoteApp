// Which targets a release builds, each decided on its own. Used by .github/workflows/release.yml (docs/RELEASING.md).
//
//   node scripts/release-plan.mjs --base <previous release tag> --head <sha on main> --version X.Y.Z
//        [--targets auto|all|none|web,windows,apple,android] [--store true|false] [--native-ref rewrite/native]
//
// Prints key=value lines for $GITHUB_OUTPUT on stdout and the plan (a Markdown table) on stderr.
//
// Targets and what counts as a change:
//   web      src/, server/, shared/ ... on main since the previous release tag. Informational: the image is always promoted.
//   windows  apps/windows/ + crates/ of the NATIVE source since the native commit the last Windows build shipped (tag
//            native-windows-vX.Y.Z), plus desktop.yml on main               -> desktop.yml (native Windows installer only;
//            the old Tauri wrapper bundles are retired and no longer built by a release)
//   apple    apps/apple/ + crates/ of the native source since tag native-apple-vX.Y.Z, plus apple-release.yml on main
//                                                                                      -> apple-release.yml (TestFlight)
//   android  RETIRED (Devon, 2026-12-16): the Capacitor web-wrapper APK (mobile.yml) is no longer released; the native
//            Android app replaces it in the store. Always "skip", also with --targets all or android (a warning).
// The native source is <head> once it has apps/apple/project.yml (rewrite/native merged into main), else origin/<native-ref>.
// Its commit is printed as native_sha and pinned for every build of this release, so the next release compares exactly.
// No native-<target> tag yet: Apple builds (first native release); Windows and Android fall back to "native commits since
// the previous release tag's date".
//
// --store true (a STORE release): the App Store (apple) and the Microsoft Store (windows) are submitted too. A store target
// that did not change in this release is still built and submitted when it changed since its last STORE submission (tag
// store-<target>-vX.Y.Z), so the store gets what TestFlight / the website already have. Unchanged since then: not submitted.
// whats_new_since_<target>: the version of the last store submission (empty: none), for the combined What's New text.
//
// --targets overrides the automatic choice: all, none, or a comma-separated list (web is always promoted anyway).
import { execFileSync } from 'node:child_process';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] ?? '']] : acc), []),
);
const head = args.head || 'HEAD';
const base = args.base || '';
const version = (args.version || '').replace(/^v/, '');
const targetsArg = (args.targets || args.apps || 'auto').trim();
const store = args.store === 'true';
const nativeRef = args['native-ref'] || 'rewrite/native';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }).trim();
const tryGit = (...a) => {
  try {
    return git(...a);
  } catch {
    return null;
  }
};
const lines = (s) => (s ? s.split('\n').filter(Boolean) : []);

const TARGETS = ['web', 'windows', 'apple', 'android'];
const STORE_TARGETS = ['windows', 'apple'];
const WEB_UI = [/^src\//, /^shared\//, /^public\//, /^legal\//, /^index\.html$/, /^vite\.config\.ts$/, /^tsconfig[^/]*\.json$/];
const SERVER = [/^server\//, /^Dockerfile$/, /^drizzle\//, /^migrations\//];
// Paths on main (the release commit) that a target's build depends on.
const MAIN_RULES = {
  web: [...WEB_UI, ...SERVER],
  windows: [/^\.github\/workflows\/desktop\.yml$/],
  apple: [/^\.github\/workflows\/apple-release\.yml$/],
  android: [], // retired (see the header)
};
// Paths in the native source.
const NATIVE_PATHS = { windows: ['apps/windows', 'crates'], apple: ['apps/apple', 'crates'], android: ['apps/android-native', 'crates'] };

/** package.json / package-lock.json changed in more than their version fields. */
function packageChanged(file) {
  const read = (ref) => {
    const s = tryGit('show', `${ref}:${file}`);
    return s === null ? null : JSON.parse(s);
  };
  const strip = (j) => {
    if (!j) return j;
    const c = structuredClone(j);
    delete c.version;
    if (c.packages && c.packages['']) delete c.packages[''].version;
    return JSON.stringify(c);
  };
  return strip(read(base)) !== strip(read(head));
}

const cmpVer = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};

/** Newest `<prefix>vX.Y.Z` tag below the release version: { tag, version, sha } or null. */
function lastTag(prefix) {
  const tags = lines(tryGit('tag', '-l', `${prefix}v*`))
    .map((t) => ({ tag: t, version: t.slice(prefix.length + 1) }))
    .filter((t) => /^\d+\.\d+\.\d+$/.test(t.version) && (!version || cmpVer(t.version, version) < 0))
    .sort((a, b) => cmpVer(a.version, b.version));
  const t = tags.pop();
  if (!t) return null;
  const sha = tryGit('rev-parse', '--verify', '--quiet', `${t.tag}^{commit}`);
  return sha ? { ...t, sha } : null;
}

// ---- native source ----
const merged = tryGit('cat-file', '-e', `${head}:apps/apple/project.yml`) !== null;
let nativeSha = merged ? tryGit('rev-parse', `${head}^{commit}`) : tryGit('rev-parse', '--verify', '--quiet', `origin/${nativeRef}^{commit}`);
const nativeName = merged ? 'main' : nativeRef;
if (!nativeSha) console.error(`::warning::origin/${nativeRef} not fetched; native targets cannot be compared and are built`);

// ---- main-side changes since the previous release ----
const mainFiles = base ? lines(git('diff', '--name-only', base, head)) : null;
const mainHits = {};
for (const t of TARGETS) {
  if (!mainFiles) {
    mainHits[t] = null;
    continue;
  }
  const hits = mainFiles.filter((f) => MAIN_RULES[t].some((r) => r.test(f)));
  if (t === 'web' && mainFiles.some((f) => ['package.json', 'package-lock.json'].includes(f))) {
    for (const f of ['package.json', 'package-lock.json']) if (mainFiles.includes(f) && packageChanged(f)) hits.push(f);
  }
  mainHits[t] = hits;
}

/** Native-side changes of target t since `from` (a commit): list of files, or null if unknown. */
function nativeSince(t, from) {
  if (!nativeSha || !from) return null;
  return lines(tryGit('diff', '--name-only', from, nativeSha, '--', ...NATIVE_PATHS[t]));
}
/** Fallback without a native-<t> tag: native commits since the previous release tag's date. */
function nativeSinceDate(t) {
  if (!nativeSha || !base) return null;
  const since = tryGit('log', '-1', '--format=%cI', base);
  return lines(tryGit('log', '--format=%h', `--since=${since}`, nativeSha, '--', ...NATIVE_PATHS[t]));
}

const plan = {};
for (const t of TARGETS) plan[t] = { build: false, why: [], store: false, since: '' };

const fmt = (files) => `${files.length} file(s): ${files.slice(0, 4).join(', ')}${files.length > 4 ? ', …' : ''}`;

if (targetsArg === 'auto') {
  for (const t of TARGETS) {
    const p = plan[t];
    const mh = mainHits[t];
    if (mh === null) {
      p.build = true;
      p.why.push('no previous release tag');
      continue;
    }
    if (mh.length) {
      p.build = true;
      p.why.push(`main: ${fmt(mh)}`);
    }
    if (t === 'web') continue;
    const shipped = lastTag(`native-${t}-`);
    if (shipped) {
      const files = nativeSince(t, shipped.sha);
      if (files === null) {
        p.build = true;
        p.why.push('native source unknown');
      } else if (files.length) {
        p.build = true;
        p.why.push(`${nativeName}: ${fmt(files)} since ${shipped.tag} (${shipped.sha.slice(0, 7)})`);
      } else if (!p.build) p.why.push(`no change since ${shipped.tag} (${shipped.sha.slice(0, 7)})`);
    } else if (t === 'apple') {
      p.build = true;
      p.why.push('no native-apple tag yet (first native Apple release)');
    } else {
      const commits = nativeSinceDate(t);
      if (commits === null) {
        p.build = true;
        p.why.push('native source unknown');
      } else if (commits.length) {
        p.build = true;
        p.why.push(`${nativeName}: ${commits.length} commit(s) touching ${NATIVE_PATHS[t].join(', ')} since ${base} (no native-${t} tag yet)`);
      } else if (!p.build) p.why.push('no change');
    }
  }
} else {
  const list = targetsArg === 'all' ? TARGETS : targetsArg === 'none' ? [] : targetsArg.split(',').map((s) => s.trim()).filter(Boolean);
  const bad = list.filter((t) => !TARGETS.includes(t));
  if (bad.length) {
    console.error(`::error::unknown target(s) ${bad.join(', ')}; use ${TARGETS.join(', ')}, all, none or auto`);
    process.exit(1);
  }
  for (const t of TARGETS) {
    plan[t].build = list.includes(t);
    plan[t].why.push(`targets=${targetsArg}`);
  }
}
plan.web.build = true; // the image is always promoted
// The Capacitor Android wrapper is retired: never built by a release, whatever --targets says.
if (/(^|,)\s*android\s*(,|$)/.test(targetsArg)) console.error('::warning::android (the Capacitor wrapper, mobile.yml) is retired and no longer released; skipped');
plan.android = { build: false, why: ['retired: the Capacitor web wrapper is no longer released (native Android replaces it)'], store: false, since: '' };

// ---- store release ----
if (store) {
  for (const t of STORE_TARGETS) {
    const p = plan[t];
    const last = lastTag(`store-${t}-`);
    p.since = last ? `v${last.version}` : '';
    if (p.build) {
      p.store = true;
      continue;
    }
    if (targetsArg !== 'auto') continue; // explicit targets: no store submission for a target left out
    const files = last ? nativeSince(t, last.sha) : null;
    // Main-side files since the RELEASE of that store submission (store-* tags point at the native commit, not at main).
    const mainSince = last ? lines(tryGit('diff', '--name-only', `v${last.version}`, head) ?? '').filter((f) => MAIN_RULES[t].some((r) => r.test(f))) : null;
    if (!last || files === null || files.length || mainSince?.length) {
      p.build = true;
      p.store = true;
      p.why.push(last ? `store release: changed since ${last.tag}` : `store release: no store-${t} tag yet`);
    } else {
      p.why.push(`store release: unchanged since ${last.tag}, not submitted`);
    }
  }
}

const out = {
  web: plan.web.build,
  windows: plan.windows.build,
  apple: plan.apple.build,
  android: plan.android.build,
  store_windows: plan.windows.store,
  store_apple: plan.apple.store,
  whats_new_since_windows: plan.windows.since,
  whats_new_since_apple: plan.apple.since,
  native_sha: nativeSha || '',
  native_name: nativeName,
  installers: plan.windows.build || plan.android.build,
  any_apps: plan.windows.build || plan.apple.build || plan.android.build,
};
for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);

const label = { web: 'Web / server', windows: 'Windows (installer, portable, auto-update)', apple: 'Apple (TestFlight iOS + Mac)', android: 'Android' };
console.error(`Release plan for v${version || '?'} (${base || 'no previous tag'} -> ${head.slice(0, 7)}, targets=${targetsArg}${store ? ', STORE release' : ''})`);
console.error(`Native source: ${nativeName} @ ${(nativeSha || 'unknown').slice(0, 7)}`);
console.error('');
console.error('| Target | Plan | Why |');
console.error('|---|---|---|');
for (const t of TARGETS) {
  const p = plan[t];
  const what = t === 'web' ? 'promote' : p.build ? (p.store ? 'BUILD + STORE' : 'BUILD') : 'skip';
  console.error(`| ${label[t]} | ${what} | ${p.why.join('; ') || '-'} |`);
}
if (store) {
  console.error(`| Microsoft Store | ${plan.windows.store ? 'SUBMIT' : 'skip'} | What's New since ${plan.windows.since || 'this version only'} |`);
  console.error(`| App Store (iOS + Mac) | ${plan.apple.store ? 'SUBMIT' : 'skip'} | What's New since ${plan.apple.since || 'this version only'} |`);
}
