// The operator's hold on closed-org deletion (docs/design/core-org-authority.md "Operator hold").
//
// CLOSED_ORG_RETENTION_HOLD names org ids (separated by commas or white space) whose workspace content must not be
// deleted: the closed-org retention job (orgRetention.ts) skips them, and the daily Trash expiry (data/trash/core.ts)
// leaves what is in the Trash of their workspaces. Read on every run, from the environment only: no database row, so
// it is set and removed with the deployment's configuration and a restart.
//
// A value that cannot be read in full (any entry that is not an org id) holds EVERY closed org: a typing mistake must
// not be the reason content is deleted. The hold is not read by the account erasure (accountErasure.ts): an
// account.deleted from the core is still carried out.
import { log } from '../log.ts';

export const HOLD_ENV = 'CLOSED_ORG_RETENTION_HOLD';
const ORG_ID = /^[\w.:-]{1,200}$/;

export interface RetentionHold {
  /** Org ids named, when the value could be read. */
  orgs: Set<string>;
  /** The value could not be read: every closed org is held. */
  malformed: boolean;
}

export function parseRetentionHold(raw: string | undefined): RetentionHold {
  const tokens = (raw ?? '').split(/[\s,]+/).filter(Boolean);
  const bad = tokens.some((t) => !ORG_ID.test(t));
  return { orgs: new Set(bad ? [] : tokens), malformed: bad };
}

let lastLogged: string | null = null;

/**
 * The hold as configured now. Logs one line whenever the value differs from the last one seen in this process (so also
 * once after a start): which org ids are held, or that the value is malformed and everything closed is held.
 */
export function retentionHold(): RetentionHold {
  const raw = process.env[HOLD_ENV];
  const hold = parseRetentionHold(raw);
  const key = raw ?? '';
  if (key !== lastLogged) {
    lastLogged = key;
    if (hold.malformed) log.error('closed-org retention hold: value not readable, every closed org is held', { env: HOLD_ENV });
    else if (hold.orgs.size) log.warn('closed-org retention hold active', { env: HOLD_ENV, orgIds: [...hold.orgs].sort() });
    else log.info('closed-org retention hold: none', { env: HOLD_ENV });
  }
  return hold;
}

export const isHeld = (hold: RetentionHold, orgId: string) => hold.malformed || hold.orgs.has(orgId);
