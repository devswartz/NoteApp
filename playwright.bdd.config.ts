// Playwright config for the BDD web run (docs/testing/bdd.md, section 8; .github/workflows/bdd.yml job "web").
// Kept apart from playwright.config.ts so `npm run test:e2e` is unchanged. Generate the scenarios first:
//   node scripts/bdd/gen.mjs --platform web --out tests/bdd/web/.gen && npx playwright test -c playwright.bdd.config.ts
// One server, built once, with the test-only hooks (E2E_TEST_HOOKS=1 and NODE_ENV=test: the BDD fixture route,
// server/bddFixture.ts; never in production). Each scenario makes its own account, so they run in parallel.
// E2E_NO_BUILD=1 reuses dist/; E2E_BASE_URL points at a server you started yourself (with those two variables).
import path from 'node:path';
import fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.BDD_PORT ?? 4417);
const external = process.env.E2E_BASE_URL;
const baseURL = external ?? `http://127.0.0.1:${PORT}`;
const out = path.join(process.env.BDD_OUT || 'bdd-out', 'web');
const dataDir = process.env.TEST_WORKER_INDEX ? '' : mkdtempSync(join(tmpdir(), 'noteapp-bdd-'));
// The scenarios' fixtures: bdd.yml checks features_ref out into .bdd/; locally, this checkout's.
const fixtures = path.resolve(fs.existsSync('.bdd/features/fixtures/sample-data.json') ? '.bdd/features/fixtures' : 'features/fixtures');

export default defineConfig({
  testDir: 'tests/bdd/web/.gen',
  testMatch: '**/*.spec.ts',
  retries: 1,
  workers: 2,
  timeout: 90_000,
  expect: { timeout: 7_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: path.join(out, 'html') }], ['junit', { outputFile: path.join(out, 'junit.xml') }]],
  outputDir: path.join(out, 'test-results'),
  use: {
    baseURL,
    locale: 'en-US',
    timezoneId: 'UTC',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'bdd-web', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: external
    ? undefined
    : {
        command: `${process.env.E2E_NO_BUILD ? '' : 'npm run build && '}npx tsx server/index.ts`,
        url: `${baseURL}/api/health`,
        timeout: 240_000,
        reuseExistingServer: false,
        stdout: 'ignore',
        stderr: 'pipe',
        env: {
          JWT_SECRET: 'bdd-only-secret-not-used-anywhere-else-0123456789',
          GIT_SHA: 'bdd',
          SIGNUP_MODE: 'open',
          NODE_ENV: 'test',
          E2E_TEST_HOOKS: '1',
          MAIL_QUIET: '1',
          NV_BDD_FIXTURES: fixtures,
          PORT: String(PORT),
          DATA_DIR: dataDir,
          PUBLIC_URL: baseURL,
        },
      },
});
