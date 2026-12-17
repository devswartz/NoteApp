// Which build files the service worker precaches (the `serviceWorker` plugin in vite.config.ts).
// Everything in the build except source maps and the suite modules (@suite-app/*). The modules are lazy-loaded
// and only where the server lists them, and they are big (Slides is ~13 MB with its fonts), so precaching them
// would make every client download them on install, including servers that never show them. They load from the
// network when a module is opened (hashed names, so the HTTP cache keeps them).

/** The parts of a Rollup/Rolldown output file this needs (chunk or asset). */
export interface BuildFile {
  type: 'chunk' | 'asset';
  moduleIds?: readonly string[];
  originalFileNames?: readonly string[];
  viteMetadata?: { importedCss?: Iterable<string>; importedAssets?: Iterable<string> };
}

const SUITE = /[\\/]node_modules[\\/]@suite-app[\\/]/;

/** Files built from a suite module package: its chunks and the CSS and assets they import. */
export function suiteModuleFiles(bundle: Record<string, BuildFile>): Set<string> {
  const out = new Set<string>();
  for (const [name, f] of Object.entries(bundle)) {
    const fromSuite = f.type === 'chunk' ? (f.moduleIds ?? []).some((id) => SUITE.test(id)) : (f.originalFileNames ?? []).some((id) => SUITE.test(id));
    if (!fromSuite) continue;
    out.add(name);
    for (const a of [...(f.viteMetadata?.importedCss ?? []), ...(f.viteMetadata?.importedAssets ?? [])]) out.add(a);
  }
  return out;
}

/** The bundle files to precache (paths without the leading slash). `alsoSkip`: more suite module files, e.g. the
 *  package assets the `suiteModuleAssets` plugin copies in (src/modules/packageAssets.ts). */
export function precacheFiles(bundle: Record<string, BuildFile>, alsoSkip: Iterable<string> = []): string[] {
  const skip = suiteModuleFiles(bundle);
  for (const f of alsoSkip) skip.add(f);
  return Object.keys(bundle).filter((f) => !f.endsWith('.map') && f !== 'sw.js' && !skip.has(f));
}
