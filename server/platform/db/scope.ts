// Tenant scopes (ADR-068 item 3, ADR-016 item 4). Generic: no app imports.
//
// Every repository call runs inside one of these, so that Postgres row-level security later is a swap here, not a
// change in every caller:
//
//   withOrgScope(org, fn)          writes and reads in one organization (workspace)   → withTenant: SET LOCAL app.org_id
//   withTwoOrgScope(a, b, fn)      a write that spans two organizations (cross-workspace moves; ADR-068 Q4)
//   withAccountScope(account, fn)  user-scoped work across that account's organizations: their own rows, and reads
//                                  over every organization they belong to → current_account() + current_orgs()
//   withSystemScope(reason, fn)    no user context yet or none at all (sign-in, /s/ share links, invites, ICS feeds,
//                                  AI connector token lookups, housekeeping). AUDITED: every use is reported with its reason
//
// On SQLite there is no RLS: each scope hands `fn` the root handle unchanged (no transaction is opened, so behaviour
// is exactly as before) and reports the scope to `onScope`. A repository function receives the scoped handle (a
// `Scoped<DB>`): it can't be called without one, which is how "every repository call goes through a scope" is
// enforced at compile time. Inside a scope, `inTx` composes as usual.
//
// On Postgres (later) each scope opens a transaction on the runtime role and sets the context with SET LOCAL before
// running `fn`; the transaction is what `fn` receives.
import type { Kysely } from 'kysely';

export type ScopeKind = 'org' | 'two-org' | 'account' | 'system';

declare const scoped: unique symbol;
/** A database handle obtained from a scope. Repository functions take this, never the bare root handle. */
export type Scoped<DB> = Kysely<DB> & { readonly [scoped]: true };

export interface ScopeEvent {
  kind: ScopeKind;
  /** Organization ids (org, two-org), the account id (account), or empty (system). */
  ids: string[];
  /** Why a system scope was needed (required for system scopes). */
  reason?: string;
}

export interface Scopes<DB> {
  withOrgScope<R>(orgId: string, fn: (db: Scoped<DB>) => Promise<R>): Promise<R>;
  withTwoOrgScope<R>(orgA: string, orgB: string, fn: (db: Scoped<DB>) => Promise<R>): Promise<R>;
  withAccountScope<R>(accountId: string, fn: (db: Scoped<DB>) => Promise<R>): Promise<R>;
  withSystemScope<R>(reason: string, fn: (db: Scoped<DB>) => Promise<R>): Promise<R>;
}

export function createScopes<DB>(opts: {
  /** The root handle for the current engine (called per scope, so an in-process engine flip is picked up). */
  root: () => Kysely<DB>;
  /** Audit and metrics sink: called once per scope opened. */
  onScope?: (e: ScopeEvent) => void;
}): Scopes<DB> {
  const open = <R>(e: ScopeEvent, fn: (db: Scoped<DB>) => Promise<R>): Promise<R> => {
    if (e.ids.some((id) => typeof id !== 'string' || !id)) throw new Error(`${e.kind} scope needs ids`);
    opts.onScope?.(e);
    // SQLite: no row-level security to set up. Postgres: a transaction with SET LOCAL context goes here.
    return fn(opts.root() as Scoped<DB>);
  };
  return {
    withOrgScope: (orgId, fn) => open({ kind: 'org', ids: [orgId] }, fn),
    withTwoOrgScope: (a, b, fn) => open({ kind: 'two-org', ids: a === b ? [a] : [a, b] }, fn),
    withAccountScope: (accountId, fn) => open({ kind: 'account', ids: [accountId] }, fn),
    withSystemScope: (reason, fn) => {
      if (!reason) throw new Error('withSystemScope needs a reason');
      return open({ kind: 'system', ids: [], reason }, fn);
    },
  };
}
