// Notivelo Flow's own host name (FLOW_HOST, e.g. flow.notiveloapp.com; docs/flow/DESIGN.md §4).
// Flow is the /flow/* route of the web app, so a browser page load on FLOW_HOST gets a 302 to
// ${PUBLIC_URL}/flow<path> (sign-in lives in localStorage per origin: one origin means one sign-in).
// 302, not 301, so Flow can later be served on its own origin without browsers having cached a redirect.
// Everything that isn't a page load (API, sockets, /mcp, assets) keeps working on that host.
// Mounted in server/app.ts next to redirectOldHosts; unset FLOW_HOST = no redirect. See docs/DEPLOY_CONTRACT.md.
import type { RequestHandler } from 'express';
import { isPageLoad, parseRedirectHosts } from './redirectHosts.ts';

/** Read per request so tests can change it. */
export const flowHostRedirect: RequestHandler = (req, res, next) => {
  const [flowHost] = parseRedirectHosts(process.env.FLOW_HOST);
  const target = (process.env.PUBLIC_URL ?? '').replace(/\/+$/, '');
  if (!flowHost || !target || !isPageLoad(req.method, req.path)) return next();
  let targetHost: string;
  try {
    targetHost = new URL(target).hostname.toLowerCase();
  } catch {
    return next();
  }
  const host = (req.hostname ?? '').toLowerCase().replace(/:\d+$/, '');
  if (host !== flowHost || host === targetHost) return next(); // never loop onto ourselves
  // "/" → "/flow", "/g/abc" → "/flow/g/abc"; a path already under /flow is kept as it is.
  const url = req.originalUrl;
  const path = url === '/' || url.startsWith('/?') ? `/flow${url.slice(1)}` : /^\/flow(\/|\?|$)/.test(url) ? url : `/flow${url}`;
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, target + path);
};
