import { test, expect } from '@playwright/test';

// /api/status is a stand-in, so nothing here depends on how the server was started.
const status = (page, localOnly) => page.route('**/api/status', (r) => r.fulfill({ json: { live: true, localOnly, provider: { type: 'ollama', model: 'qwen2.5-coder:7b', ready: true } } }));

test('local-only mode shows a notice that says only what the test proves, in English and Spanish, without sideways scrolling at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await status(page, true);
  await page.goto('/');
  const note = page.locator('#local-only-note');
  await expect(note).toBeVisible();
  await expect(note).toContainText('Local-only mode is on');
  await expect(note).toContainText('not network-restricted');
  await page.getByLabel('Language').selectOption('es');
  await expect(note).toContainText('modo solo local');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('without local-only mode the notice stays hidden', async ({ page }) => {
  await status(page, false);
  await page.goto('/');
  await expect(page.locator('#live-label')).not.toHaveClass(/disabled/);
  await expect(page.locator('#local-only-note')).toBeHidden();
});
