// The REST API: one router per area, registered here. To add an area, create
// server/routes/<area>.ts exporting a Router and add one line below.
import express, { Router } from 'express';
import { requireAuth, requireVerifiedEmail } from '../auth.ts';
import { errorHandler } from '../http.ts';
import { authRateLimit } from '../ratelimit.ts';
import { authRoutes, publicAuthRoutes } from './auth.ts';
import { healthRoutes } from './health.ts';
import { clientErrorRoutes } from './clientErrors.ts';
import { publicWorkspaceRoutes, workspaceRoutes } from './workspaces.ts';
import { treeRoutes } from './tree.ts';
import { pageRoutes } from './pages.ts';
import { pageLinkRoutes } from './pageLinks.ts';
import { trashRoutes } from './trash.ts';
import { lockRoutes } from './locks.ts';
import { taskRoutes } from './tasks.ts';
import { teamRoutes } from './teams.ts';
import { savedViewRoutes } from './savedViews.ts';
import { flowRoutes } from './flow.ts';
import { searchRoutes } from './search.ts';
import { unifiedRoutes } from './unified.ts';
import { feedRoutes } from './feed.ts';
import { accessRequestRoutes } from './accessRequests.ts';
import { fileRoutes } from './files.ts';
import { publicReminderRoutes, reminderRoutes } from './reminders.ts';
import { commentRoutes } from './comments.ts';
import { notificationRoutes } from './notifications.ts';
import { catchupRoutes } from './catchup.ts';
import { activityRecorder, activityRoutes } from './activity.ts';
import { templateRoutes } from './templates.ts';
import { feedbackRoutes } from './feedback.ts';
import { oauthApiRoutes } from '../oauth/routes.ts';
import { oidcRoutes } from '../identity/routes.ts';
import { workspaceAuthorityMiddleware } from '../identity/shadow.ts';
import { webhookRoutes } from './webhooks.ts';
import { taskApiRoutes } from '../taskApi.ts';

import { adminRoutes } from './admin.ts';
import { metricsRoutes } from './metrics.ts';
import { sessionVerifyRoutes } from './sessionVerify.ts';
import { exportRoutes } from './export.ts';
import { oneNoteGate, oneNoteRoutes, publicOneNoteRoutes } from './onenote.ts';
import { evernoteRoutes } from './evernote.ts';
import { mcpGatewayGate, mcpGatewayRoutes, publicMcpGatewayRoutes } from './mcpGateway.ts';

export { UPLOAD_DIR } from './files.ts';

export const api = Router();
// JSON bodies are small: the largest field is a task description (50 000 chars, up to ~200 KB of UTF-8). Uploads and imports are raw, not JSON.
const json = express.json({ limit: '512kb' });
api.use((req, res, next) => (req.path === '/uploads' || req.path === '/workspaces/import' || req.path === '/client-errors' || req.path === '/core/webhooks' ? next() : json(req, res, next))); // /client-errors parses its own, much smaller, body

// No token needed.
api.use(healthRoutes);
api.use(clientErrorRoutes); // POST /client-errors: browser error reports, logged only
api.use(metricsRoutes); // GET /admin/metrics: core service token only, never a user (server/routes/metrics.ts); before requireAuth and adminRoutes
api.use(sessionVerifyRoutes); // POST /internal/session/verify: the combined app's per-app BFFs (core service token; 404 unless SESSION_VERIFY_CLIENT_IDS)
api.use(authRateLimit); // 429 + Retry-After on login/sign-up/refresh/invite endpoints
api.use(publicAuthRoutes);
api.use(oidcRoutes); // Universal Core sign-in (BFF), back-channel logout, native linking, core webhooks: 404 unless AUTH_MODE enables OIDC (server/identity/)
api.use(publicReminderRoutes);
api.use(publicWorkspaceRoutes);
api.use('/import/onenote', oneNoteGate); // OneNote import (#117): 404 for everyone unless MS_CLIENT_ID + MS_CLIENT_SECRET are set
api.use(publicOneNoteRoutes); // the browser's OAuth redirects (one-time ticket, then state + flow cookie)
api.use('/mcp-gateway', mcpGatewayGate); // MCP gateway D′ (Suite apps on /mcp): 404 for everyone unless MCP_GATEWAY=on and configured
api.use(publicMcpGatewayRoutes); // its browser redirects to and from the core (one-time ticket, then state + flow cookie)

// The live event stream (/api/events) is a WebSocket: see server/events.ts and server/app.ts.

// Everything below requires a signed-in user.
api.use(requireAuth);
api.use(requireVerifiedEmail); // unverified users get 403 email_unverified on everything below except GET /me and POST /auth/resend-verification
api.use(workspaceAuthorityMiddleware); // WORKSPACE_AUTHORITY shadow: compare with the core; core: fresh membership (server/identity/shadow.ts). local: nothing
api.use(activityRecorder); // activity feed: observes mutating requests, never blocks them
api.use(authRoutes);
api.use(oneNoteRoutes);
api.use(evernoteRoutes); // Evernote import: .enex uploads in chunks (raw bodies, not JSON)
api.use(mcpGatewayRoutes);
api.use(exportRoutes); // before workspaceRoutes: /workspaces/import must not hit /workspaces/:id
api.use(workspaceRoutes);
api.use(treeRoutes);
api.use(pageRoutes);
api.use(pageLinkRoutes); // share links: /pages/:id/link
api.use(lockRoutes); // locked pages: password, unlock/relock, lock a page (server/locks.ts)
api.use(trashRoutes);
api.use(feedRoutes); // GET /changes: the account-wide change feed (server/feed.ts)
api.use(unifiedRoutes); // unified workspaces: /tree, /tasks, /search across workspaces, notebook grants (before taskRoutes)
api.use(accessRequestRoutes); // request access to a notebook (migration 033), the user's workspace order
api.use(taskRoutes);
api.use(teamRoutes); // tags, teams, saved task views (old per-workspace API)
api.use(savedViewRoutes); // saved task views above workspaces: /saved-views (server/savedViews.ts)
api.use(flowRoutes); // Notivelo Flow: architecture graphs (server/flow/service.ts, docs/flow/DESIGN.md)
api.use(searchRoutes);
api.use(fileRoutes);
api.use(reminderRoutes);
api.use(commentRoutes);
api.use(notificationRoutes);
api.use(catchupRoutes); // Catch up: /catchup, /follow, /pages/:id/seen (server/catchup.ts, docs/design/catch-up-api.md)
api.use(activityRoutes);
api.use(templateRoutes);
api.use(feedbackRoutes);
api.use(oauthApiRoutes);
api.use(webhookRoutes); // outbound task webhooks: subscriptions and delivery log (server/webhooks.ts)
api.use('/v1', taskApiRoutes); // public task API v1 (server/taskApi.ts, docs/design/task-webhooks-api.md) // AI connectors: consent decisions and Settings → Connected apps (server/oauth/routes.ts)

api.use(adminRoutes);

api.use(errorHandler);
