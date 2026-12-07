// Which app builds a release needs. Used by .github/workflows/release.yml.
//
//   node scripts/release-plan.mjs --base <previous release tag> --head <sha> [--apps auto|all|none] [--native-ref <ref>]
//
// Prints key=value lines for $GITHUB_OUTPUT (desktop, mobile, mas, store_platforms, any_apps) and a human summary on stderr.
//
// The server image never depends on this: a release always promotes it. The apps bundle the web UI (dist/), so a change
// to the web UI rebuilds them too; a server-, docs- or CI-only release builds no apps. The rules:
//   web UI   src/, shared/, public/, legal/, index.html, vite.config.ts, tsconfig*.json, and package.json /
//            package-lock.json when more than their "version" fields changed (every release bumps those)
//   desktop  web UI, apps/desktop/, apps/windows/, crates/nv-core/, desktop.yml       -> Desktop (Tauri + native Windows)
//   mobile   web UI, apps/mobile/, mobile.yml                                          -> Mobile (iOS TestFlight)
//   mas      web UI, apps/desktop/, mac-app-store.yml                                  -> Mac App Store (.pkg)
// While the native Windows app lives on another branch (no apps/windows at <head>), Desktop also runs when that branch
// (--native-ref, default rewrite/native) has commits touching apps/windows or crates/ since the previous release tag.
// No previous tag: everything runs.
import { execFileSync } from 'node:child_process';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const head = args.head || 'HEAD';
const base = args.base || '';
const apps = args.apps || 'auto';
const nativeRef = args['native-ref'] || 'rewrite/native';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (...a) => {
  try {
    return git(...a);
  } catch {
    return null;
  }
};

const WEB_UI = [/^src\//, /^shared\//, /^public\//, /^legal\//, /^index\.html$/, /^vite\.config\.ts$/, /^tsconfig[^/]*\.json$/];
const RULES = {
  desktop: [/^apps\/desktop\//, /^apps\/windows\//, /^crates\/nv-core\//, /^\.github\/workflows\/desktop\.yml$/],
  mobile: [/^apps\/mobile\//, /^\.github\/workflows\/mobile\.yml$/],
  mas: [/^apps\/desktop\//, /^\.github\/workflows\/mac-app-store\.yml$/],
};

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

const out = { desktop: false, mobile: false, mas: false };
const why = { desktop: [], mobile: [], mas: [] };

if (apps === 'all' || apps === 'none') {
  for (const k of Object.keys(out)) {
    out[k] = apps === 'all';
    why[k].push(`apps=${apps}`);
  }
} else if (!base) {
  for (const k of Object.keys(out)) {
    out[k] = true;
    why[k].push('no previous release tag');
  }
} else {
  const files = git('diff', '--name-only', `${base}`, `${head}`).split('\n').filter(Boolean);
  const web = files.filter((f) => WEB_UI.some((r) => r.test(f)));
  for (const f of ['package.json', 'package-lock.json']) if (files.includes(f) && packageChanged(f)) web.push(f);
  for (const k of Object.keys(out)) {
    const own = files.filter((f) => RULES[k].some((r) => r.test(f)));
    const hits = [...web, ...own];
    if (hits.length) {
      out[k] = true;
      why[k].push(`${hits.length} file(s): ${hits.slice(0, 5).join(', ')}${hits.length > 5 ? ', …' : ''}`);
    }
  }
  // Native Windows source on its own branch (desktop.yml builds it from there until it is merged into main).
  if (!out.desktop && tryGit('cat-file', '-e', `${head}:apps/windows/installer/Notivelo.iss`) === null) {
    const since = tryGit('log', '-1', '--format=%cI', base);
    const ref = tryGit('rev-parse', '--verify', '--quiet', `origin/${nativeRef}`) ? `origin/${nativeRef}` : null;
    if (since && ref) {
      const commits = tryGit('log', '--oneline', `--since=${since}`, ref, '--', 'apps/windows', 'crates');
      if (commits) {
        out.desktop = true;
        why.desktop.push(`${commits.split('\n').length} commit(s) on ${nativeRef} touch apps/windows or crates/ since ${base}`);
      }
    } else if (!ref) {
      console.error(`::warning::origin/${nativeRef} not fetched; cannot tell whether the native Windows app changed`);
    }
  }
}

const store = out.mobile && out.mas ? 'both' : out.mobile ? 'ios' : out.mas ? 'macos' : '';
const lines = {
  desktop: out.desktop,
  mobile: out.mobile,
  mas: out.mas,
  store_platforms: store,
  any_apps: out.desktop || out.mobile || out.mas,
};
for (const [k, v] of Object.entries(lines)) console.log(`${k}=${v}`);
console.error(`Release plan (${base || 'no previous tag'} -> ${head}, apps=${apps}):`);
for (const k of Object.keys(out)) console.error(`  ${k.padEnd(8)} ${out[k] ? 'BUILD' : 'skip '}  ${why[k].join('; ')}`);
