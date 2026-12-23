import { defineConfig } from '@playwright/test';

// Recorded scenarios only, so no API key is needed. Locally: PW_CHANNEL=msedge (or chrome) uses an installed browser.
const channel = process.env.PW_CHANNEL || undefined; // applies to the Chromium projects only
const port = process.env.PW_PORT || '4173'; // set PW_PORT when something else already uses 4173

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 20_000 },
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  outputDir: 'test-results',
  // Baselines live in e2e/__screenshots__ with the platform in the name; only the Linux ones from CI are committed.
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}-{platform}{ext}',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // The first-run tour is off for every test except e2e/tour.spec.js, which starts with empty storage.
    storageState: { cookies: [], origins: [{ origin: `http://127.0.0.1:${port}`, localStorage: [{ name: 'sf-tour', value: 'done' }] }] },
    screenshot: 'only-on-failure', trace: 'retain-on-failure',
  },
  webServer: { command: 'node server/server.js', url: `http://127.0.0.1:${port}/api/status`, env: { PORT: port }, reuseExistingServer: !process.env.CI },
  projects: [
    { name: 'desktop', use: { channel, viewport: { width: 1100, height: 900 } } },
    { name: 'firefox', use: { browserName: 'firefox', viewport: { width: 1100, height: 900 } } },
    { name: 'webkit', use: { browserName: 'webkit', viewport: { width: 1100, height: 900 } } },
    { name: 'mobile', use: { channel, viewport: { width: 420, height: 900 }, isMobile: true, hasTouch: true } },
  ],
});
