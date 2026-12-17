// Build-time only (vite.config.ts and tests; never imported by the app).
//
// A suite module package (@suite-app/*) is a prebuilt library. Most of its files are imported normally, so Vite pulls
// them into Notivelo's bundle. A few are not: @suite-app/sheets-web 0.1.11 starts its XLSX/CSV import worker with
//   new Worker(new URL(/* @vite-ignore */ "/assets/importWorker-<hash>.js", import.meta.url), { type: 'module' })
// i.e. a site-absolute URL that Vite is told to leave alone, pointing at the package's own `assets/` folder. Nothing
// copied that file into Notivelo's dist/, so on app.notiveloapp.com the URL fell through to the SPA (index.html,
// text/html), the worker failed to load, and every import inside Notivelo's Sheets showed "Import failed: the file
// could not be read. It may be damaged or too large." (2026-12-17). The `suiteModuleAssets` plugin in vite.config.ts
// emits these files at the URL the package expects.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PackageAsset {
  /** Package name, e.g. @suite-app/sheets-web. */
  pkg: string;
  /** Path in the build output and URL path without the leading slash, e.g. assets/importWorker-q7TSDvxX.js. */
  fileName: string;
  /** Absolute path of the file in node_modules. */
  path: string;
}

/** A site-absolute `/assets/...` URL string in a package's JavaScript (quoted with ", ' or `). */
const ABS_ASSET = /["'`]\/(assets\/[A-Za-z0-9._-]+)["'`]/g;

/** The `/assets/...` paths a package's JavaScript files refer to (top level of the package, where its chunks live). */
export function referencedAssets(pkgDir: string): Set<string> {
  const out = new Set<string>();
  for (const f of readdirSync(pkgDir)) {
    if (!f.endsWith('.js')) continue;
    for (const m of readFileSync(join(pkgDir, f), 'utf8').matchAll(ABS_ASSET)) out.add(m[1]);
  }
  return out;
}

/**
 * Every file a suite module package loads by a site-absolute `/assets/...` URL, with its source map when the package
 * ships one. Throws when a referenced file is missing from the package: that build would fail at run time instead.
 */
export function suitePackageAssets(nodeModules = 'node_modules'): PackageAsset[] {
  const scope = join(nodeModules, '@suite-app');
  if (!existsSync(scope)) return [];
  const out: PackageAsset[] = [];
  for (const name of readdirSync(scope).sort()) {
    const dir = join(scope, name);
    const pkg = `@suite-app/${name}`;
    for (const fileName of [...referencedAssets(dir)].sort()) {
      const path = join(dir, fileName);
      if (!existsSync(path)) throw new Error(`${pkg} refers to /${fileName}, but the package has no ${fileName}`);
      out.push({ pkg, fileName, path });
      if (existsSync(`${path}.map`)) out.push({ pkg, fileName: `${fileName}.map`, path: `${path}.map` });
    }
  }
  return out;
}
