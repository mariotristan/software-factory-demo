import { defineConfig } from '@playwright/test';

// Recorded scenarios only, so no API key is needed. Locally: PW_CHANNEL=msedge (or chrome) uses an installed browser.
const channel = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 20_000 },
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  outputDir: 'test-results',
  use: {
    baseURL: 'http://127.0.0.1:4173', channel,
    // The first-run tour is off for every test except e2e/tour.spec.js, which starts with empty storage.
    storageState: { cookies: [], origins: [{ origin: 'http://127.0.0.1:4173', localStorage: [{ name: 'sf-tour', value: 'done' }] }] }, screenshot: 'only-on-failure', trace: 'retain-on-failure',
  },
  webServer: { command: 'node server/server.js', url: 'http://127.0.0.1:4173/api/status', env: { PORT: '4173' }, reuseExistingServer: !process.env.CI },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1100, height: 900 } } },
    { name: 'mobile', use: { viewport: { width: 420, height: 900 }, isMobile: true, hasTouch: true } },
  ],
});
