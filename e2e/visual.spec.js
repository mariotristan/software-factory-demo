import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Visual regression: main screens in light, dark and narrow widths. See "Visual regression" in the README.
// Baselines are per platform (file names end in -linux / -darwin). Only the Linux ones made by CI are committed,
// so on any platform with no baselines (for example a Mac) this whole file skips instead of failing.
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '__screenshots__', 'visual.spec.js');
const hasBaselines = fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith(`-${process.platform}.png`));
const updating = !!process.env.VISUAL_UPDATE; // set by npm run test:visual:update

test.skip(!hasBaselines && !updating, `no visual baselines for ${process.platform}; generate them with the "Update visual baselines" workflow`);
test.beforeEach(({}, testInfo) => { test.skip(testInfo.project.name !== 'desktop', 'sizes are set per test, so run once'); });

const SIZES = { desktop: { width: 1100, height: 900 }, mobile: { width: 420, height: 900 }, narrow: { width: 320, height: 800 } };
const SCREENS = [['intro', 'Intro'], ['setup', 'Set up'], ['settings', 'Settings']];

for (const scheme of ['light', 'dark']) {
  for (const [size, viewport] of Object.entries(SIZES)) {
    test(`screens at ${size} width, ${scheme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.goto('/');
      await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'
        // The Read aloud switch appears only once the browser reports speech voices, which depends on the machine.
        + '#speak-label{display:none!important}' });
      for (const [id, name] of SCREENS) {
        await page.getByRole('tab', { name }).click();
        await expect(page.locator(`#view-${id}`)).toBeVisible();
        // Layout must be settled: fonts and images loaded, or the page height differs between runs.
        await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
        await expect(page).toHaveScreenshot(`${id}-${size}-${scheme}.png`, {
          fullPage: true,
          animations: 'disabled',
          maxDiffPixelRatio: 0.002,
          // Anything that changes between runs: the tab badge.
          mask: [page.locator('#tab-badge')],
        });
      }
    });
  }
}

// The Board view (issue 69): a run waiting at the gate, with the cards in their columns. The baselines for these
// come from the "Update visual baselines" workflow, like the others.
for (const scheme of ['light', 'dark']) {
  for (const size of ['desktop', 'mobile']) {
    test(`board at ${size} width, ${scheme}`, async ({ page }) => {
      await page.setViewportSize(SIZES[size]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.goto('/');
      await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}#speak-label{display:none!important}' });
      await page.selectOption('#speed', '4');
      await page.getByRole('tab', { name: 'Run' }).click();
      await page.click('#view-board');
      await page.click('#run');
      await expect(page.locator('.board-col[data-col=approval] .board-card')).toHaveCount(3); // the three items that pass every check wait for you
      await page.evaluate(async () => { await document.fonts.ready; });
      await expect(page).toHaveScreenshot(`board-${size}-${scheme}.png`, {
        fullPage: true,
        animations: 'disabled',
        maxDiffPixelRatio: 0.002,
        mask: [page.locator('#tab-badge'), page.locator('.board-meta')], // time in column changes with the run
      });
    });
  }
}
