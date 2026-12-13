// Test-only HTTP hooks for the e2e suite (tests/e2e/23-*): read the mail "outbox" of a server that has no
// SMTP; and for the BDD scenarios (docs/testing/bdd.md section 6): POST /bdd-fixture makes a fresh account with the
// sample data, GET /bdd-page/:id reads counts from a page's doc (server/bddFixture.ts). Mounted by server/app.ts
// ONLY when testHooksEnabled() (E2E_TEST_HOOKS=1 and NODE_ENV not "production"); the check also runs on every
// request, so flipping NODE_ENV can't leave it exposed (tests/bdd-fixture.test.ts).
import { Router } from 'express';
import { outbox } from './mail.ts';
import { testHooksEnabled } from './verification.ts';
import { bddFixtureRoutes } from './bddFixture.ts';

export const testHookRoutes = Router();

testHookRoutes.use((_req, res, next) => (testHooksEnabled() ? next() : void res.status(404).json({ error: 'Not found' })));

// GET /api/__test/outbox?to=<address> → messages "sent" to that address (newest last).
testHookRoutes.get('/outbox', (req, res) => {
  const to = String(req.query.to ?? '').toLowerCase();
  res.json(outbox.filter((m) => !to || m.to.toLowerCase() === to));
});

testHookRoutes.use(bddFixtureRoutes);
