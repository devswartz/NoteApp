// TYPES-ONLY STAND-IN for `@suite/contracts` 0.1.0 (devswartz/suite 3dd4771, packages/contracts/src), used until the
// release tarball (tag contracts-v0.1.0, asset suite-contracts-0.1.0.tgz) can be installed. tsconfig.json maps
// `@suite/contracts` here; nothing imports it at run time (the host uses `import type` only).
// SWAP: add the file: dependency (scripts/fetch-suite-packages.mjs, docs/combined-app/suite-packages.md), then delete
// this file and the `paths` entry in tsconfig.json. Declarations copied verbatim; do not edit by hand.
import type { ComponentType, LazyExoticComponent } from 'react';

export interface ObjRef {
  readonly app: string;
  readonly type: string;
  readonly id: string;
}
export declare function objRefToString(ref: ObjRef): string;

export type KnownModuleId = 'files' | 'docs' | 'sheets' | 'slides';
export declare const MODULE_IDS: readonly KnownModuleId[];
export type ModuleId = KnownModuleId | (string & {});

export interface SessionUser {
  id: string;
  name: string;
  email?: string;
}

export type NotifyTone = 'error' | 'info';

export interface ModuleProps {
  workspaceId: string;
  user: SessionUser;
  navigate: (to: string) => void;
  notify(message: string, tone?: NotifyTone): void;
  apiBase?: string;
  basePath?: string;
  path?: string;
  onSessionExpired?: () => void;
}

export interface SuiteModule {
  id: ModuleId;
  title: string;
  icon?: string;
  apiBase: string;
  Routes: LazyExoticComponent<ComponentType<ModuleProps>>;
}

export interface ModuleManifest {
  id: ModuleId;
  title: string;
  icon?: string;
  apiBase: string;
}

export declare function defaultApiBase(id: string): string;
export declare function moduleBasePath(pathname: string, id: string): string;
export declare function normalizeBasePath(raw: string | undefined | null): string;
export declare function withBasePath(base: string, path: string): string;
export declare function stripBasePath(base: string, url: string): { url: string; prefixed: boolean };
