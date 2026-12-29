// Builds the HTTP server: REST API, uploads, the built web app and both
// WebSocket endpoints, all on one port (docs/DEPLOY_CONTRACT.md):
//   /api/*        REST
//   /api/events   WebSocket: live task/tree/member events (server/events.ts)
//   /collab/<id>  WebSocket: Yjs sync for one page (server/collab.ts)
//   /uploads/*    uploaded files
//   /oauth/*      OAuth authorization server for AI connectors (server/oauth/routes.ts); open in every AUTH_MODE with MCP_AS=own
//   /auth/callback  the Universal Core's redirect after a web sign-in (server/identity/routes.ts); OIDC only
//   /mcp          the AI connector: a remote MCP server (server/mcp/)
//   everything else: the web app (dist/), with index.html as the SPA fallback (/privacy, /terms and /support carry
//                    their text in that HTML: server/legalPages.ts)
// server/index.ts starts it; tests start it on a random port.
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { WebSocketServer } from 'ws';
import { api } from './routes/index.ts';
import { serveLocalStorage, serveUploads } from './routes/files.ts';
import { LOCAL_STORAGE_PATH } from './storage/files.ts';
import { wellKnownRoutes } from './wellKnown.ts';
import { oauthRoutes } from './oauth/routes.ts';
import { errorHandler } from './http.ts';
import { MAX_SYNC_MESSAGE_BYTES, attachCollab } from './collab.ts';
import { attachEvents } from './events.ts';
import { handleProtocols } from './auth.ts';
import { securityHeaders } from './security.ts';
import { redirectOldHosts } from './redirectHosts.ts';
import { flowHostRedirect } from './flowHost.ts';
import { requestLog } from './requests.ts';
import { testHookRoutes } from './testHooks.ts';
import { testHooksEnabled } from './verification.ts';
import { mcpRoutes } from './mcp/index.ts';
import { publicPageRoutes } from './publicPage.ts';
import { oidcCallbackRoutes } from './identity/routes.ts';
import { refuseSuiteInternal } from './internalPaths.ts';
import { buildLegalPages, serveLegalPages } from './legalPages.ts';

/**
 * Page loads that get index.html. /x/<app>/* belongs to the per-app backends (the tunnel routes it by path;
 * combined-app plan N1), so if one reaches this server it must 404, never come back as the SPA shell.
 */
export const SPA_FALLBACK = /^(?!\/api\/|\/uploads\/|\/collab\/|\/s\/|\/mcp(\/|$)|\/x(\/|$)).*/;

/** `dist` (the built web app) and `legalDir` (legal/*.md) default to the folders beside the working directory; tests pass their own. */
export function createServer(opts: { serveWeb?: boolean; dist?: string; legalDir?: string } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback'); // behind the Cloudflare tunnel / reverse proxy
  app.use(refuseSuiteInternal); // /x/<app>/internal/* (LAN-only suite endpoints): 404, never handled or forwarded (server/internalPaths.ts)
  app.use(securityHeaders); // CSP, HSTS, framing, referrer, permissions (server/security.ts)
  app.use(redirectOldHosts); // REDIRECT_HOSTS: page loads on an old host name → PUBLIC_URL (server/redirectHosts.ts)
  app.use(flowHostRedirect); // FLOW_HOST: page loads on the Flow host → PUBLIC_URL/flow/… (server/flowHost.ts)

  // The API uses bearer tokens, never cookies, so any origin may call it
  // (native shells run on tauri:// and capacitor:// origins).
  app.use('/api', requestLog);
  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id');
    if (req.method !== 'OPTIONS') return next();
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Filename, X-Request-Id, Idempotency-Key, X-Amz-Checksum-Sha256');
    res.setHeader('Access-Control-Max-Age', '86400');
    res.status(204).end();
  });
  if (testHooksEnabled()) app.use('/api/__test', testHookRoutes); // e2e only; never in production (server/verification.ts)
  app.use(LOCAL_STORAGE_PATH, serveLocalStorage); // the disk store's presigned URLs: the signature is the authority (server/storage/files.ts)
  app.use('/api', api);
  app.use('/.well-known', wellKnownRoutes()); // universal / app links for the mobile apps (docs/MOBILE.md), OAuth metadata
  app.use('/auth', oidcCallbackRoutes()); // GET /auth/callback: the core's redirect after a web sign-in (server/identity/routes.ts); 404 unless OIDC is on
  app.use('/oauth', requestLog, oauthRoutes(), errorHandler); // AI connector authorization server (server/oauth/routes.ts); /oauth/consent is a web app page
  app.use('/uploads', serveUploads); // nosniff + sandbox CSP + attachment disposition (routes/files.ts)
  app.use('/mcp', requestLog, mcpRoutes); // AI connector: OAuth bearer tokens only (server/mcp/index.ts)
  app.use('/s', requestLog, publicPageRoutes); // share links: the read-only page for anyone with the link (server/publicPage.ts)

  // In production the server also serves the built web app.
  const dist = path.resolve(opts.dist ?? 'dist');
  if (opts.serveWeb !== false && fs.existsSync(dist)) {
    // Hashed assets can be cached forever; index.html and sw.js must revalidate.
    app.use('/assets', express.static(path.join(dist, 'assets'), { maxAge: '1y', immutable: true }));
    // A missing asset is a plain 404, never index.html: served as HTML, a missing worker or chunk fails with a
    // misleading error (Sheets showed "the file could not be read" when its import worker was missing).
    app.use('/assets', (_req, res) => res.status(404).type('text/plain').send('Not found'));
    app.use(express.static(dist, { index: false, maxAge: 0 }));
    // /privacy, /terms, /support: index.html with the legal text already in it, readable without JavaScript (server/legalPages.ts).
    app.use(serveLegalPages(buildLegalPages(dist, path.resolve(opts.legalDir ?? 'legal'))));
    // `root`: only the name is checked for dot files, so the app is also served from a folder such as ~/.local/….
    app.get(SPA_FALLBACK, (_req, res) => res.sendFile('index.html', { root: dist }));
  }

  const server = http.createServer(app);
  const collab = new WebSocketServer({ noServer: true, maxPayload: MAX_SYNC_MESSAGE_BYTES + 1024, handleProtocols });
  const events = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, handleProtocols });
  attachCollab(collab);
  attachEvents(events);
  server.on('upgrade', (req, socket, head) => {
    // A malformed request target must refuse that one socket, not throw out of the event handler (an
    // uncaught exception takes the whole server down, and this runs before any authentication).
    try {
      const pathname = new URL(req.url ?? '/', 'http://x').pathname;
      const wss = pathname === '/api/events' ? events : pathname.startsWith('/collab/') ? collab : null;
      if (!wss) return socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    } catch {
      socket.destroy();
    }
  });
  return { app, server, collab, events };
}
