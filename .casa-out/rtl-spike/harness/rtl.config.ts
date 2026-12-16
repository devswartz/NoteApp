// RTL spike screenshots (docs/design/rtl-spike.md). Runs against a server you started yourself:
//   E2E_BASE_URL=http://127.0.0.1:4637 RTL_STAGE=a npx playwright test --config .casa-out/rtl-spike/harness/rtl.config.ts
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.rtl.ts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 2,
  reporter: [['list']],
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4637', timezoneId: 'UTC', locale: 'ar' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
});
