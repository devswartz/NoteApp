// POST /api/internal/session/verify: the per-app BFFs of the combined app ask who a web session cookie belongs to
// (combined-app plan N6). Contract: docs/api/session-verify.md; checks: server/identity/sessionVerify.ts.
//
// Mounted before requireAuth (server/routes/index.ts): the caller is a core service client, never a user. Off (404)
// unless SESSION_VERIFY_CLIENT_IDS is set.
import { Router } from 'express';
import { verifySession, verifySessionVerifyCaller, SESSION_VERIFY_SCOPE } from '../identity/sessionVerify.ts';
import { orgMembers } from '../identity/orgMembers.ts';
import { log } from '../log.ts';

const DESCRIPTIONS = {
  not_found: 'Not found',
  invalid_token: 'A valid core service token is required.',
  insufficient_scope: `The token lacks the ${SESSION_VERIFY_SCOPE} scope.`,
  client_not_allowed: 'This client may not verify sessions.',
} as const;

export const sessionVerifyRoutes = Router();

sessionVerifyRoutes.post('/internal/session/verify', async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const auth = await verifySessionVerifyCaller(req.get('authorization'));
    if (!auth.ok) {
      if (auth.status === 401) res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      else if (auth.error === 'insufficient_scope') res.setHeader('WWW-Authenticate', `Bearer error="insufficient_scope", scope="${SESSION_VERIFY_SCOPE}"`);
      return res.status(auth.status).json(auth.status === 404 ? { error: DESCRIPTIONS.not_found } : { error: DESCRIPTIONS[auth.error], code: auth.error });
    }
    const body = (req.body ?? {}) as { session?: unknown; csrf?: unknown };
    const out = await verifySession(body.session, body.csrf);
    if (!out.active) log.info('session verify: inactive', { clientId: auth.clientId });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

// POST /api/internal/org/members: who is in a core org, for a user who belongs to it (docs/combined-app/org-members.md).
sessionVerifyRoutes.post('/internal/org/members', async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const auth = await verifySessionVerifyCaller(req.get('authorization'));
    if (!auth.ok) {
      if (auth.status === 401) res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      else if (auth.error === 'insufficient_scope') res.setHeader('WWW-Authenticate', `Bearer error="insufficient_scope", scope="${SESSION_VERIFY_SCOPE}"`);
      return res.status(auth.status).json(auth.status === 404 ? { error: DESCRIPTIONS.not_found } : { error: DESCRIPTIONS[auth.error], code: auth.error });
    }
    const body = (req.body ?? {}) as { org_id?: unknown; sub?: unknown };
    const out = await orgMembers(body.org_id, body.sub);
    if (!out.ok) return res.status(404).json({ error: 'No such org, or the user is not a member.', code: 'not_a_member' });
    res.json(out);
  } catch (err) {
    next(err);
  }
});
