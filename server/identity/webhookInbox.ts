// Core webhooks as an inbox (Church Platform orgs contract v0.4.1 §6, §6.1, §14.2; docs/design/core-org-authority.md).
// In shadow/core: verify → insert into core_webhook_events (de-duplicated on the event id, kept 72 h) → 2xx at once →
// the worker applies it. A failed apply is retried (1, 2, 4 … 60 min, 8 attempts), then marked failed with an alert
// and a delta sweep closes the gap. In local mode the receiver keeps its old synchronous behaviour (routes.ts).
//
// Secrets (never in env for the new path, never logged): CORE_WEBHOOK_SECRET_FILE (default
// /etc/notivelo/core_webhook_secret) plus, when present, the same path + ".next" and + "_previous" (rotation: the core
// signs with `v1=<new>,v1=<old>`; any v1 matching any secret passes). Each file: 64 lower-case hex characters, used as
// their ASCII bytes (not hex-decoded). The legacy CORE_WEBHOOK_SECRET env value is still accepted next to them.
import { now } from '../db.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/coreAuthority/repo.ts';
import { log } from '../log.ts';
import { coreReads, workspaceAuthority } from './authority.ts';
import { fetchMember } from './coreDirectory.ts';
import { applyChanges, endNow, markAppUninstalled, markOrgClosed, refreshOrg, runDeltaSweep, autoCreateWorkspace } from './orgSync.ts';
import { revokeCore } from './sessions.ts';
import { refreshEntitlements } from './memberships.ts';
import { refreshCoreEmail } from './users.ts';
import { storedEntitlementVersion } from './entitlements.ts';
import { alert } from './serviceToken.ts';

export { DEFAULT_WEBHOOK_SECRET_FILE, resetWebhookSecrets, webhookSecretFile, webhookSecrets } from './webhookSecrets.ts';

export const INBOX_TYPES = new Set([
  'membership.added',
  'membership.removed',
  'membership.role_changed',
  'org.updated',
  'org.closed',
  'app.installed',
  'app.uninstalled',
  'account.suspended',
  'account.email_changed',
  'entitlement.changed',
  'app.webhook_test',
]);

export interface InboxEvent {
  id: string;
  type: string;
  org: string | null;
  subject: string | null;
}

/** Store a verified event. 'queued' (new) or 'duplicate'. The worker is woken. */
export async function enqueue(ev: InboxEvent, raw: string): Promise<'queued' | 'duplicate'> {
  const fresh = await withSystemScope('core webhook', (db) => repo.insertInbox(db, { id: ev.id, type: ev.type, payload: raw, org: ev.org, subject: ev.subject }, now()));
  if (fresh) kick();
  return fresh ? 'queued' : 'duplicate';
}

// ── The worker ──

const MAX_ATTEMPTS = 8;
let running: Promise<number> | null = null;
let again = false;

function kick() {
  if (running) {
    again = true;
    return;
  }
  setImmediate(() => void processInbox().catch(() => undefined));
}

/** Apply every due event (in arrival order). Returns how many were handled. Single-flight. */
export function processInbox(): Promise<number> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    let n = 0;
    try {
      do {
        again = false;
        const rows = await withSystemScope('core webhook', (db) => repo.dueInbox(db, now(), 50));
        for (const r of rows) {
          await handleRow(r);
          n++;
        }
        if (rows.length === 50) again = true;
      } while (again);
    } finally {
      running = null;
    }
    return n;
  })();
  return running;
}

async function handleRow(r: repo.InboxRow): Promise<void> {
  let outcome: 'applied' | 'ignored';
  try {
    outcome = await applyEvent(r);
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    const attempts = Number(r.attempts) + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await withSystemScope('core webhook', (db) => repo.finishInbox(db, r.id, 'failed', now(), msg));
      alert('core_webhook_failed', { type: r.type, attempts });
      void runDeltaSweep().catch(() => undefined); // the sweep is the safety net
      return;
    }
    const next = new Date(Date.now() + Math.min(60, 2 ** (attempts - 1)) * 60_000).toISOString();
    await withSystemScope('core webhook', (db) => repo.retryInbox(db, r.id, next, msg));
    log.warn('core webhook not applied; will retry', { type: r.type, attempts, err: msg });
    return;
  }
  await withSystemScope('core webhook', (db) => repo.finishInbox(db, r.id, outcome, now()));
}

const versionOf = (data: Record<string, unknown>, key: string): number => {
  const v = Number(data[key]);
  return Number.isFinite(v) ? v : 0;
};

/** Apply one event. shadow: only the cache changes (orgSync's functions check the mode). */
async function applyEvent(r: repo.InboxRow): Promise<'applied' | 'ignored'> {
  if (!coreReads()) return 'ignored'; // the flag went back to local: the inbox is kept, nothing applied
  let ev: { org?: unknown; subject?: unknown; data?: unknown };
  try {
    ev = JSON.parse(r.payload);
  } catch {
    return 'ignored';
  }
  const data = ev.data && typeof ev.data === 'object' ? (ev.data as Record<string, unknown>) : {};
  const org = r.org_id;
  const subject = r.subject ?? '';
  switch (r.type) {
    case 'membership.added':
    case 'membership.role_changed': {
      if (!org) return 'ignored';
      const version = versionOf(data, 'membership_version');
      const stored = await withSystemScope('core webhook', (db) => repo.membershipRow(db, subject, org));
      if (stored && version > 0 && version <= Number(stored.membership_version)) return 'ignored';
      const m = await fetchMember(org, subject);
      if (!m) {
        await endNow(subject, org, version);
        return 'applied';
      }
      await applyChanges([{ org, sub: subject, status: m.status, org_role: m.org_role, membership_version: m.membership_version, reason: null, display_name: m.display_name }], [], { fresh: true });
      return 'applied';
    }
    case 'membership.removed': {
      if (!org) return 'ignored';
      // At once, no fetch. The reason (removed, app_disabled, …) changes nothing: access ends, content stays.
      await endNow(subject, org, versionOf(data, 'membership_version'), { role: data.org_role });
      return 'applied';
    }
    case 'org.updated': {
      const id = org ?? subject;
      const stored = await withSystemScope('core webhook', (db) => repo.orgMap(db, id));
      if (!stored) return 'ignored';
      const version = versionOf(data, 'org_version');
      if (version > 0 && stored.org_version !== null && version <= Number(stored.org_version)) return 'ignored';
      return (await refreshOrg(id)) === 'unmapped' ? 'ignored' : 'applied';
    }
    case 'org.closed': {
      const id = org ?? subject;
      await markOrgClosed(id, versionOf(data, 'org_version'), typeof data.closed_at === 'string' ? data.closed_at : null);
      return 'applied';
    }
    case 'app.installed': {
      if (!org) return 'ignored';
      try {
        await refreshOrg(org); // clears an earlier "uninstalled" marker
      } catch {
        /* the sweep below and the next one cover it */
      }
      await runDeltaSweep(); // a newly installed app gets every member of the org in the delta
      if (workspaceAuthority() === 'core') await autoCreateWorkspace(org);
      return 'applied';
    }
    case 'app.uninstalled': {
      if (!org) return 'ignored';
      await markAppUninstalled(org);
      return 'applied';
    }
    case 'account.suspended': {
      await revokeCore(subject, null, r.type);
      return 'applied';
    }
    case 'account.email_changed': {
      // The event is only the trigger (no data.email needed). A core that can't be asked: the retry above.
      const r = await refreshCoreEmail(subject);
      return r === 'updated' ? 'applied' : 'ignored';
    }
    case 'entitlement.changed': {
      const id = subject;
      const version = versionOf(data, 'version');
      if (version > 0 && version <= (await storedEntitlementVersion(id))) return 'ignored';
      await refreshEntitlements([id]);
      return 'applied';
    }
    default:
      return 'ignored'; // app.webhook_test and anything new
  }
}

/** Start the worker's retry tick (every 30 s). Returns a stop function. */
export function startInboxWorker(everyMs = 30_000): () => void {
  const t = setInterval(() => {
    if (coreReads()) void processInbox().catch(() => undefined);
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
}

/** Counts per status (admin status page; no payloads). */
export const inboxStatus = () => withSystemScope('core webhook', async (db) => Object.fromEntries((await repo.inboxCounts(db)).map((r) => [r.status ?? 'legacy', Number(r.n)])));

