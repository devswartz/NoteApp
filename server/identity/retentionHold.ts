// The operator's hold on closed-org deletion (docs/design/core-org-authority.md "Operator hold").
//
// CLOSED_ORG_RETENTION_HOLD names org ids (separated by commas or white space) whose workspace content must not be
// deleted: the closed-org retention job (orgRetention.ts) skips them, and the daily Trash expiry (data/trash/core.ts)
// leaves what is in the Trash of their workspaces. Read on every run, from the environment only: no database row, so
// it is set and removed with the deployment's configuration and a restart. Ids are compared without regard to case.
//
// A typing mistake must not be the reason content is deleted, so a value holds EVERY closed org (and says so in an
// error line and on the admin status page) when
//   - an entry is not an org id (forbidden characters, "*"), or there are more than MAX_IDS entries; or
//   - an entry matches no row of org_workspaces: a slip in the id, or a word such as "all".
// The second rule has a side effect: when a held org's mapping row goes away later (an account.deleted from the core
// erases a held personal org), its id is left in the list, matches nothing, and holds everything until it is removed.
//
// The hold is not read by the account erasure (accountErasure.ts): an account.deleted is still carried out.
import { log } from '../log.ts';

export const HOLD_ENV = 'CLOSED_ORG_RETENTION_HOLD';
const ORG_ID = /^[\w.:-]{1,200}$/;
const MAX_IDS = 200;
const DAY_MS = 86_400_000;

export interface RetentionHold {
  /** Org ids named (lower case), when every entry reads as an id. */
  orgs: Set<string>;
  /** Every closed org is held: the value could not be read, or names an id that matches no org. */
  malformed: boolean;
  /** Ids named that match no org (lower case). Empty until settleRetentionHold has compared them. */
  unknown: string[];
}

/** The value as written: which ids it names. Whether they exist is settleRetentionHold's part. */
export function parseRetentionHold(raw: string | undefined): RetentionHold {
  const tokens = (raw ?? '').split(/[\s,]+/).filter(Boolean);
  const bad = tokens.length > MAX_IDS || tokens.some((t) => !ORG_ID.test(t));
  return { orgs: new Set(bad ? [] : tokens.map((t) => t.toLowerCase())), malformed: bad, unknown: [] };
}

/** The value of the environment now, parsed. The caller looks the ids up and passes them to settleRetentionHold. */
export const readRetentionHold = (): RetentionHold => parseRetentionHold(process.env[HOLD_ENV]);

let lastLogged: { key: string; at: number } | null = null;
/** Tests: forget what was logged, so the next look at the hold logs its line again. */
export const resetHoldLog = () => {
  lastLogged = null;
};

/**
 * The hold in force: `parsed` compared with `known`, the ids of org_workspaces rows that match its entries without
 * regard to case (data/coreAuthority/repo.ts orgIdsMatching). An entry among them holds that org; one that is not holds
 * every closed org. Logs one line whenever the outcome differs from the last one seen in this process (so also once
 * after a start), and the error again once a day while everything is held.
 */
export function settleRetentionHold(parsed: RetentionHold, known: string[]): RetentionHold {
  const have = new Set(known.map((k) => k.toLowerCase()));
  const unknown = parsed.malformed ? [] : [...parsed.orgs].filter((o) => !have.has(o)).sort();
  const hold: RetentionHold = { orgs: parsed.orgs, malformed: parsed.malformed || unknown.length > 0, unknown };
  const key = `${parsed.malformed ? '!' : ''}${[...hold.orgs].sort().join(',')}|${unknown.join(',')}`;
  const at = Date.now();
  if (!lastLogged || lastLogged.key !== key || (hold.malformed && at - lastLogged.at >= DAY_MS)) {
    lastLogged = { key, at };
    if (parsed.malformed) log.error('closed-org retention hold: value not readable, every closed org is held', { env: HOLD_ENV });
    else if (unknown.length) log.error('closed-org retention hold: an id matches no org, every closed org is held', { env: HOLD_ENV, unknownIds: unknown });
    else if (hold.orgs.size) log.warn('closed-org retention hold active', { env: HOLD_ENV, orgIds: [...hold.orgs].sort() });
    else log.info('closed-org retention hold: none', { env: HOLD_ENV });
  }
  return hold;
}

export const isHeld = (hold: RetentionHold, orgId: string) => hold.malformed || hold.orgs.has(orgId.toLowerCase());

/**
 * The same answer without the log lines, for a caller outside the job (an operator's deletion of a kept workspace):
 * is `orgId` held by the value in the environment now? `known` as for settleRetentionHold.
 */
export const heldNow = (parsed: RetentionHold, known: string[], orgId: string) => {
  const have = new Set(known.map((k) => k.toLowerCase()));
  return isHeld({ ...parsed, malformed: parsed.malformed || [...parsed.orgs].some((o) => !have.has(o)) }, orgId);
};
