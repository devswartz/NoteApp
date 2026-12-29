// Types for `@suite-app/slides-web` 0.1.12: the package ships only JavaScript (index.js), no .d.ts. Written from its
// package.json ("default export: Routes; named: manifest") and the built code. Delete once the package ships types.
declare module '@suite-app/slides-web' {
  import type { ComponentType } from 'react';
  import type { ModuleLifecycle, ModuleManifest, ModuleProps } from '@suite/contracts';

  /** The module's screens (SuiteModule.Routes before lazy()). */
  const Routes: ComponentType<ModuleProps>;
  export default Routes;
  export const manifest: ModuleManifest;
  /** Since 0.1.10 (ModuleLifecycle). The host reads them off the loaded entry as optional: src/modules/lifecycle.ts. */
  export const hasUnstoredWork: ModuleLifecycle['hasUnstoredWork'];
  export const dispose: ModuleLifecycle['dispose'];
}
