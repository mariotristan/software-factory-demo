import { defineConfig } from '@playwright/test';

// Recorded scenarios only, so no API key is needed. Locally: PW_CHANNEL=msedge (or chrome) uses an installed browser.
const port = process.env.PW_PORT || '4173'; // set another port if something else already uses 4173
const channel = process.env.PW_CHANNEL || undefined;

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
  use: { baseURL: `http://127.0.0.1:${port}`, channel, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'node server/server.js', url: `http://127.0.0.1:${port}/api/status`, env: { PORT: port }, reuseExistingServer: !process.env.CI },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1100, height: 900 } } },
    { name: 'mobile', use: { viewport: { width: 420, height: 900 }, isMobile: true, hasTouch: true } },
  ],
});
