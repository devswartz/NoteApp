import { createServer } from './app.ts';
import { shutdownCollab } from './collab.ts';
import { closeAllEvents } from './events.ts';
import { db, dbDescription } from './db.ts';
import { PORT, VERSION, DATA_DIR, SEED_DEMO, IS_PROD, PUBLIC_URL } from './config.ts';
import { seedDemoIfEmpty } from './demo.ts';
import { runDataMigrations } from './dataMigrations.ts';
import { pruneRefreshTokens } from './auth.ts';
import { pruneActivity } from './metrics/activity.ts';
import { pruneOAuth } from './oauth/store.ts';
import { pruneClients } from './oauth/clients.ts';
import { pruneEmailVerifications, pruneUnverifiedAccounts } from './verification.ts';
import { startReminderScheduler } from './reminders/scheduler.ts';
import { TRASH_DAYS } from './trash.ts';
import { purgeExpired } from './data/trash/repo.ts';
import { startFileDecisions } from './data/files/decide.ts';
import { logFileDeletionSettings } from './data/files/purge.ts';
import { withSystemScope } from './data/db.ts';
import { pruneFeed, RETENTION_DAYS } from './feed.ts';
import { APP_NAME } from '../shared/config.ts';
import { checkIdentityConfig, oidcHonoured } from './identity/config.ts';
import { refreshJwks } from './identity/core.ts';
import { pruneIdentity, settleRefreshes } from './identity/sessions.ts';
import { checkPendingRequests, pruneDeletionRequests } from './identity/deletionRequests.ts';
import { startMembershipSweep } from './identity/memberships.ts';
import { checkAuthorityConfig, workspaceAuthority } from './identity/authority.ts';
import { startDeltaSweep } from './identity/orgSync.ts';
import { startInboxWorker } from './identity/webhookInbox.ts';
import { startAccountErasureWorker } from './identity/accountErasure.ts';
import { startClosedOrgRetention } from './identity/orgRetention.ts';
import { pruneWebhookDeliveries, startWebhookWorker } from './webhooks.ts';
import { pruneCatchUp } from './catchup.ts';
import { fileStorage, startBlobSweeper } from './storage/files.ts';
import type { AddressInfo } from 'node:net';

// Universal Core sign-in (docs/design/core-auth-migration.md): AUTH_MODE oidc/both must be fully configured.
const identityProblem = checkIdentityConfig();
if (identityProblem) {
  console.error(identityProblem);
  if (IS_PROD) process.exit(1);
}
// Workspace authority (docs/design/core-org-authority.md): shadow/core need AUTH_MODE=oidc, CORE_API_URL and the
// notivelo-core key; a local-only install is forced to local.
const authorityProblem = checkAuthorityConfig();
if (authorityProblem) {
  console.error(authorityProblem);
  if (IS_PROD) process.exit(1);
}
console.log(`workspace authority: ${workspaceAuthority()}`);
if (oidcHonoured()) void refreshJwks(true); // warm the key cache so the first WebSocket with a core token connects

if (IS_PROD && !PUBLIC_URL) console.warn('PUBLIC_URL is not set: links in emails (password reset, invites) will be broken');
// Content changes SQL can't make (e.g. every page becomes a canvas); idempotent, after the schema migrations.
await runDataMigrations();
if (SEED_DEMO) await seedDemoIfEmpty();
// Housekeeping: expired refresh tokens, expired email-confirmation tokens, and accounts never confirmed within
// UNVERIFIED_ACCOUNT_DAYS, Trash items older than TRASH_DAYS, and change-feed rows only cursors older than
// RETENTION_DAYS could need (all idempotent, so they simply run on every 6-hourly pass).
const housekeeping = async () => {
  await pruneRefreshTokens();
  await pruneEmailVerifications();
  try {
    await pruneIdentity();
    await pruneWebhookDeliveries();
  } catch (e) {
    console.error('identity cleanup crashed', e);
  }
  try {
    // Requests to delete an account, on record (server/identity/deletionRequests.ts): closed rows go after 90 days
    // whatever the switch says; the account reads are made only while it is on.
    await pruneDeletionRequests();
    await checkPendingRequests();
  } catch (e) {
    console.error('deletion request cleanup crashed', e);
  }
  try {
    await pruneOAuth();
    await pruneClients();
  } catch (e) {
    console.error('oauth cleanup crashed', e);
  }
  try {
    const n = await withSystemScope('housekeeping', (db) => purgeExpired(db));
    if (n) console.log(`[trash] removed ${n} item${n === 1 ? '' : 's'} older than ${TRASH_DAYS} days`);
  } catch (e) {
    console.error('trash purge crashed', e);
  }
  try {
    const n = await pruneFeed();
    if (n) console.log(`[feed] forgot ${n} change${n === 1 ? '' : 's'} (cursors older than ${RETENTION_DAYS} days now resync)`);
  } catch (e) {
    console.error('change feed cleanup crashed', e);
  }
  try {
    await pruneCatchUp();
  } catch (e) {
    console.error('catch up cleanup crashed', e);
  }
  try {
    await pruneActivity();
  } catch (e) {
    console.error('activity days cleanup crashed', e);
  }
  try {
    await pruneUnverifiedAccounts();
  } catch (e) {
    console.error('unverified account cleanup crashed', e);
  }
};
void housekeeping();
setInterval(() => void housekeeping(), 6 * 3600_000).unref();
// Uploaded-file storage (STORAGE_PROVIDER; docs/design/file-storage.md): fail at start on a bad configuration, then
// sweep unreferenced objects hourly.
console.log(`file storage: ${fileStorage().provider} (${fileStorage().store.kind}, prefix ${fileStorage().prefix})`);
startBlobSweeper();
// Files whose "delete or keep" decision was lost (a failed search, or a stop right after their pages went) are
// decided by a job (server/data/files/decide.ts): started below, after the server listens.

const { server } = createServer();
const stopReminders = startReminderScheduler();
const stopWebhooks = startWebhookWorker(); // outbound task webhooks: deliveries and retries (server/webhooks.ts)
const stopMembershipSweep = startMembershipSweep(); // hourly re-sync of core memberships (heals lost webhooks)
// shadow/core only (each tick checks the flag): the 15-minute delta sweep and the webhook inbox's retry tick.
const stopDeltaSweep = startDeltaSweep();
const stopInbox = startInboxWorker();
// Every mode: core account.deleted tasks (erase, confirm, retries) and the 15-minute GET /v1/deletions safety net.
const stopErasure = startAccountErasureWorker();
const stopRetention = startClosedOrgRetention(); // core only: content of closed orgs deleted 30 days after closed_at (Q10)
logFileDeletionSettings(); // the values in force for removing files with deleted pages, once per start
// The bound port, not PORT: with PORT=0 (tests) the OS picks a free one and this line names it.
server.listen(PORT, () => console.log(`${APP_NAME} ${VERSION} listening on http://localhost:${(server.address() as AddressInfo).port} (data: ${DATA_DIR}; database: ${dbDescription()})`));
// After listen, and a little later still: the first run searches every document and must not hold up the start.
const stopFileDecisions = startFileDecisions();

// Graceful shutdown (contract: exit within 10 s of SIGTERM): stop accepting
// connections, save open documents, close sockets and the database.
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, shutting down`);
  setTimeout(() => {
    console.error('Shutdown timed out; exiting');
    process.exit(1);
  }, 8000).unref();
  server.close();
  // A core refresh in flight must store its rotated refresh token before the database closes (sessions.ts).
  await settleRefreshes(3000);
  let saved = true;
  try {
    stopReminders();
    stopWebhooks();
    stopMembershipSweep();
    stopDeltaSweep();
    stopInbox();
    stopErasure();
    stopRetention();
    stopFileDecisions();
    saved = shutdownCollab(); // false: a page couldn't be saved (logged); exit non-zero so it shows
    closeAllEvents();
    server.closeAllConnections();
    db.close();
  } catch (e) {
    console.error('Error during shutdown', e);
    process.exit(1);
  }
  process.exit(saved ? 0 : 1);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
