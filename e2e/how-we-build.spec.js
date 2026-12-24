import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('development guide is navigable, accessible, and fits a narrow screen', async ({ page }) => {
  await page.goto('/how-we-build.html');
  await expect(page).toHaveTitle('How we build | Software factory');
  await expect(page.getByRole('heading', { name: 'Six agents. A human at the gate.' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Try the demo' })).toHaveAttribute('href', 'index.html');

  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.map((violation) => `${violation.id}: ${violation.nodes[0].target.join(' ')}`)).toEqual([]);

  await page.setViewportSize({ width: 320, height: 800 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
