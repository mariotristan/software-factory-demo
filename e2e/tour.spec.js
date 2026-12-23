import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// A brand-new visitor: nothing remembered.
test.use({ storageState: { cookies: [], origins: [] } });

test('first visit offers the tour, Skip dismisses it, later visits stay quiet, Tour replays it', async ({ page }) => {
  await page.goto('/');
  const dlg = page.getByRole('dialog', { name: 'Start with a request' });
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('Step 1 of 4');
  await page.getByRole('button', { name: 'Skip tour' }).click();
  await expect(page.locator('#tour')).toBeHidden();
  await page.reload();
  await expect(page.locator('#tour')).toBeHidden();
  await page.getByRole('button', { name: 'Tour' }).click();
  await expect(page.locator('#tour')).toBeVisible();
  await expect(page.locator('#tour-title')).toHaveText('Start with a request');
});

test('keyboard: Next through to Done, Escape skips and returns focus', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#tour-next')).toBeFocused();
  await expect(page.locator('#tour-back')).toBeDisabled();
  for (const title of ['Watch the pipeline', 'You approve at the gate', 'See the results']) {
    await page.keyboard.press('Enter');
    await expect(page.locator('#tour-title')).toHaveText(title);
  }
  await expect(page.locator('#tour-next')).toHaveText('Done');
  await page.keyboard.press('Enter');
  await expect(page.locator('#tour')).toBeHidden();
  await page.getByRole('button', { name: 'Tour' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#tour')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#tour')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Tour' })).toBeFocused();
});

test('it does not appear in presenter mode', async ({ page }) => {
  await page.goto('/?present=1');
  await expect(page.locator('#pr-title')).toBeVisible();
  await expect(page.locator('#tour')).toBeHidden();
});

test('no animation on the highlight when Animations are off or reduced motion is asked for', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('#tour')).toBeVisible();
  const name = await page.locator('#scenario-label').evaluate((e) => getComputedStyle(e).animationName);
  expect(name).toBe('none');
});

test('no accessibility violations with the tour open', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#tour')).toBeVisible();
  await page.uncheck('#motion', { force: true }).catch(() => {});
  await page.waitForTimeout(300);
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0].target.join(' ')}`)).toEqual([]);
});
