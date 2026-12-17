// MCP gateway D′ (docs/design/mcp-gateway.md): connecting Notivelo's connector to the Suite apps. Every route answers
// 404 unless the gateway is on (MCP_GATEWAY=on and configured, server/mcpGateway/config.ts).
import { Router, type RequestHandler, type Response } from 'express';
import { HttpError, h } from '../http.ts';
import { IS_PROD } from '../config.ts';
import { gatewayConfig, type GatewayConfig } from '../mcpGateway/config.ts';
import { authorizeConnect, completeConnect, COOKIE, COOKIE_PATH, FLOW_TTL_MS, startConnect, type OAuthContinuation } from '../mcpGateway/connect.ts';
import { disconnect, grantStatus } from '../mcpGateway/tokens.ts';
import { finishOAuthRequest } from '../oauth/routes.ts';
import { log } from '../log.ts';

export const mcpGatewayGate: RequestHandler = (_req, res, next) => (gatewayConfig() ? next() : void res.status(404).json({ error: 'Not found' }));

const cfg = (): GatewayConfig => {
  const c = gatewayConfig();
  if (!c) throw new HttpError(404, 'Not found');
  return c;
};

const cookieAttrs = (maxAge: number) => `Path=${COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${IS_PROD ? '; Secure' : ''}`;
const readCookie = (header: string | undefined): string | undefined => {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return undefined;
};
const plain = (res: Response, status: number, text: string) => {
  res.status(status).setHeader('Cache-Control', 'no-store');
  res.type('text/plain').send(text);
};

const MESSAGES = {
  bad_state: 'This link could not be verified (it expired, was already used, or was opened in another browser). Ask your AI app for a new connect link, or start again from Notivelo Settings.',
  denied: 'Connecting was cancelled. Nothing was changed.',
  wrong_account: 'You approved with a different account than the one signed in to Notivelo. Sign in to the same account at both and try again.',
  not_linked: 'Your Notivelo account is not linked to a Notivelo sign-in account yet. Sign in to Notivelo once with "Sign in with Notivelo", then try again.',
  core_error: 'Notivelo sign-in could not finish connecting the apps. Try again in a minute.',
} as const;

/** Browser navigations to and from the core: no bearer token, so public; one-time ticket, then state + cookie. */
export const publicMcpGatewayRoutes = Router();

/** GET /mcp-gateway/authorize?ticket=… → 302 to the core's consent. */
publicMcpGatewayRoutes.get(
  '/mcp-gateway/authorize',
  h(async (req, res) => {
    const r = await authorizeConnect(req.query.ticket, cfg());
    if (!r) return plain(res, 400, 'This connect link has expired or was already used. Ask your AI app for a new one, or start again from Notivelo Settings.');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!r.ok) {
      // The core couldn't be asked (PAR refused, discovery down) or the account isn't linked. From the one-step consent:
      // still back to the AI app with Notivelo's own code (connect_suite_apps offers the link again later).
      if (r.then) return oneStepBack(res, r.then, r.userId, r.reason, false);
      return plain(res, r.reason === 'core_error' ? 502 : 400, MESSAGES[r.reason]);
    }
    res.setHeader('Set-Cookie', `${COOKIE}=${r.cookie}; ${cookieAttrs(FLOW_TTL_MS / 1000)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, r.location);
  }),
);

/** One-step consent: answer the waiting Notivelo request and go back to the AI app (or say why that can't be done). */
async function oneStepBack(res: Response, then: OAuthContinuation, userId: string, suite: string, connected: boolean) {
  const to = await finishOAuthRequest(then, userId);
  log.info('mcp gateway one-step consent', { action: 'mcp.gateway_one_step', userId, suite, notivelo: to ? 'approved' : 'expired' });
  if (to) {
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, to);
  }
  return plain(
    res,
    400,
    `${connected ? 'The Notivelo apps you allowed are connected, but your' : 'Your'} AI app's connection request expired or was already answered. Go back to the AI app and connect Notivelo again.`,
  );
}

/** GET /mcp-gateway/callback?code&state → a plain page saying what happened (the user is usually coming from an AI chat). */
publicMcpGatewayRoutes.get(
  '/mcp-gateway/callback',
  h(async (req, res) => {
    res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieAttrs(0)}`);
    res.setHeader('Referrer-Policy', 'no-referrer');
    const r = await completeConnect(req.query, readCookie(req.headers.cookie), cfg());
    // One-step consent: back to the AI app with Notivelo's own code, whether or not the Suite apps connected (if they
    // didn't, connect_suite_apps still offers the link).
    if (r.then && r.userId) return oneStepBack(res, r.then, r.userId, r.ok ? 'connected' : r.reason, r.ok);
    if (!r.ok) return plain(res, r.reason === 'core_error' ? 502 : 400, MESSAGES[r.reason]);
    plain(res, 200, 'Connected. Your AI app can now use the Notivelo apps you allowed. You can close this tab and go back to your chat (ask it to list its tools again).');
  }),
);

/** Signed-in routes. */
export const mcpGatewayRoutes = Router();

/** GET /mcp-gateway → {enabled, connected, apps, connectedAt, refreshedAt, available}. */
mcpGatewayRoutes.get(
  '/mcp-gateway',
  h(async (req) => {
    const c = cfg();
    return { enabled: true, ...(await grantStatus(req.user.id)), available: c.apps.map((a) => ({ id: a.id, name: a.label })) };
  }),
);

/** POST /mcp-gateway/start → {url}: open it in the browser to approve the apps at the core. */
mcpGatewayRoutes.post(
  '/mcp-gateway/start',
  h((req) => {
    cfg();
    return startConnect(req.user.id);
  }),
);

/** DELETE /mcp-gateway → {disconnected}: revokes the grant at the core (best effort) and forgets it. */
mcpGatewayRoutes.delete(
  '/mcp-gateway',
  h(async (req) => ({ disconnected: await disconnect(req.user.id, cfg()) })),
);
