// Minimal Playwright config for the BDD web run (phase 1, docs/testing/bdd.md section 8). bdd.yml uses the repo's own
// playwright.bdd.config.ts when the web checkout has one (main, phase 2: with the server, E2E_TEST_HOOKS=1 and the
// fixture route); otherwise it copies this one next to the runtime. No web server here: with an empty step registry
// every scenario is skipped as pending before a page is opened.
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const out = path.join(process.env.BDD_OUT || 'bdd-out', 'web');

export default defineConfig({
  testDir: './.gen',
  testMatch: '**/*.spec.ts',
  retries: 1,
  workers: 2,
  timeout: 90_000,
  expect: { timeout: 7_000 },
  reporter: [['list'], ['junit', { outputFile: path.join(out, 'junit.xml') }]],
  outputDir: path.join(out, 'test-results'),
  use: {
    locale: 'en-US',
    timezoneId: 'UTC',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'bdd-web', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
});
