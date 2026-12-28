// Deep links from the Suite apps' AI tools: /open/<app>/<coreOrgId>#<item route> (docs/combined-app/suite-packages.md),
// and the hash that has to survive a sign-in round trip through the core (the server never sees a #fragment).
import { KNOWN_MODULE_IDS } from './modules/registry.ts';

export interface OpenWs {
  id: string;
  orgId?: string | null;
}

export type OpenTarget = { kind: 'go'; to: string } | { kind: 'unknown-app' } | { kind: 'no-access' };

/** Where /open/<app>/<orgId>#hash leads, given the user's workspaces (module availability is checked by the page). */
export function resolveOpen(app: string, orgId: string, hash: string, workspaces: readonly OpenWs[]): OpenTarget {
  if (!KNOWN_MODULE_IDS.includes(app)) return { kind: 'unknown-app' };
  const ws = workspaces.find((w) => !!w.orgId && w.orgId.toLowerCase() === orgId.toLowerCase());
  if (!ws) return { kind: 'no-access' };
  return { kind: 'go', to: `/w/${encodeURIComponent(ws.id)}/${app}${hash.startsWith('#') ? hash : ''}` };
}

const KEY = 'noteapp.returnHash';
const TTL_MS = 60 * 60 * 1000;
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const session = (): Store | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

/** Splits an in-app location ("/p?q#h") into what the server may carry (path+search) and the client-only hash. */
export function splitReturn(from: unknown): { back: string; hash: string } | null {
  if (typeof from !== 'string' || !/^\/(?!\/|\\|login)/.test(from)) return null;
  const i = from.indexOf('#');
  return i < 0 ? { back: from, hash: '' } : { back: from.slice(0, i), hash: from.slice(i) };
}

/** Before the redirect to the core: remembers the hash for `back` (path+search) in this tab. */
export function stashReturnHash(back: string, hash: string, store: Store | null = session(), now = Date.now()): void {
  try {
    if (hash) store?.setItem(KEY, JSON.stringify({ back, hash, at: now }));
    else store?.removeItem(KEY);
  } catch {
    /* storage unavailable: the user still lands on the right page, without the hash */
  }
}

const CREATE_KEY = 'noteapp.createAccount';

/** Before the redirect to the core from "Create account": so the app can say afterwards which account is signed in. */
export function markCreateAccount(store: Store | null = session(), now = Date.now()): void {
  try {
    store?.setItem(CREATE_KEY, String(now));
  } catch {
    /* storage unavailable: no notice */
  }
}

/** After sign-in: true once, when this tab went to the core through "Create account" within the hour. */
export function takeCreateAccount(store: Store | null = session(), now = Date.now()): boolean {
  try {
    const raw = store?.getItem(CREATE_KEY);
    if (!raw) return false;
    store!.removeItem(CREATE_KEY);
    const at = Number(raw);
    return Number.isFinite(at) && now - at >= 0 && now - at <= TTL_MS;
  } catch {
    return false;
  }
}

/** After sign-in: the hash stashed for exactly this path+search, once (null when none, other page, or too old). */
export function takeReturnHash(current: string, store: Store | null = session(), now = Date.now()): string | null {
  try {
    const raw = store?.getItem(KEY);
    if (!raw) return null;
    store!.removeItem(KEY);
    const v = JSON.parse(raw) as { back?: unknown; hash?: unknown; at?: unknown };
    if (v.back !== current || typeof v.hash !== 'string' || !v.hash.startsWith('#') || typeof v.at !== 'number' || now - v.at > TTL_MS) return null;
    return v.hash;
  } catch {
    return null;
  }
}
