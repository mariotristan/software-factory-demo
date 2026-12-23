import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function scan(page, label) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const summary = violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s), e.g. ${v.nodes[0].target.join(' ')}`);
  expect(summary, `axe violations ${label}`).toEqual([]);
}

async function start(page, scenario, tab = 'setup') {
  await page.goto('/');
  await page.selectOption('#speed', '4');
  await page.uncheck('#motion'); // scan settled colors, not the middle of a transition
  if (tab === 'setup') await page.getByRole('tab', { name: 'Set up' }).click();
  if (scenario) await page.selectOption('#scenario', scenario);
}

test('no automated accessibility violations on first load', async ({ page }) => {
  await start(page);
  await scan(page, 'on first load');
});

test('none while an agent is explained', async ({ page }) => {
  await start(page);
  await page.locator('.team-card[data-stage=tester]').click();
  await scan(page, 'with an agent selected');
});

test('none while items wait for approval', async ({ page }) => {
  await start(page);
  await page.click('#run');
  await expect(page.locator('#queue')).toBeVisible();
  await page.waitForTimeout(500);
  await scan(page, 'with the approval queue open');
});

test('none on the conflict card', async ({ page }) => {
  await start(page, 'conflict');
  await page.click('#run');
  await expect(page.locator('li.conflict')).toBeVisible();
  await scan(page, 'on the conflict card');
});

test('none after a run has finished', async ({ page }) => {
  await start(page);
  await page.click('#run');
  await expect.poll(async () => {
    await page.evaluate(() => document.querySelectorAll('#queue-list button[data-act=approve]:not([disabled])').forEach((b) => b.click()));
    return page.locator('#see-results-row').isVisible();
  }).toBe(true);
  await page.locator('.lane').nth(1).locator('button[data-stage=tester]').click();
  await scan(page, 'after the run');
});

test('at 320px wide (about 400% zoom) nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await start(page);
  await page.click('#run');
  await expect(page.locator('#queue')).toBeVisible();
  const { overflow, wide } = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > vw + 1)
      .slice(0, 8).map((e) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${String(e.className).slice(0, 30)} right=${Math.round(e.getBoundingClientRect().right)}`);
    return { overflow: document.documentElement.scrollWidth - vw, wide };
  });
  expect(overflow, `wider than the screen: ${wide.join(' | ')}`).toBeLessThanOrEqual(0);
});

test('a system that asks for reduced motion gets no animation and sounds off', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('#motion')).not.toBeChecked();
  await expect(page.locator('#sound')).not.toBeChecked();
  await page.selectOption('#speed', '4');
  await page.click('#run');
  await expect(page.locator('.lane button[data-stage=coder]').first()).toBeVisible();
  const names = await page.$$eval('.lane .avatar, .token', (els) => els.map((e) => getComputedStyle(e).animationName));
  expect(names.every((n) => n === 'none')).toBe(true);
});

test('none in presenter mode, with the notes open', async ({ page }) => {
  await page.goto('/?present=1');
  await page.uncheck('#motion');
  await page.getByRole('button', { name: 'Notes' }).click();
  await scan(page, 'in presenter mode');
});

test('none on the Intro tab', async ({ page }) => {
  await start(page, undefined, 'intro');
  await scan(page, 'on the intro tab');
});

test('none on the Results tab after a run', async ({ page }) => {
  await start(page);
  await page.click('#run');
  await expect(page.locator('#queue')).toBeVisible();
  await page.evaluate(() => document.querySelectorAll('#queue-list button[data-act=approve]:not([disabled])').forEach((b) => b.click()));
  await page.getByRole('tab', { name: 'Results' }).click();
  await scan(page, 'on the results tab');
});

test('none on the Audit trail tab after a run', async ({ page }) => {
  await start(page);
  await page.click('#run');
  await expect(page.locator('#queue')).toBeVisible();
  await page.evaluate(() => document.querySelectorAll('#queue-list button[data-act=approve]:not([disabled])').forEach((b) => b.click()));
  await page.getByRole('tab', { name: 'Audit trail' }).click();
  await expect(page.locator('#audit-table')).toBeVisible();
  await scan(page, 'on the audit trail tab');
});

test('none on the Settings tab', async ({ page }) => {
  await start(page);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#f-maxFixes')).toBeVisible();
  await scan(page, 'on the settings tab');
});

test('none on the Settings tab with customised values, a search and no matches', async ({ page }) => {
  await start(page);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#settings-note')).toContainText('factory.config.json');
  await page.fill('#f-maxFixes', '0');
  await expect(page.locator('#settings-customised li')).toHaveCount(1);
  await scan(page, 'on the settings tab with a customised value');
  await page.getByLabel('Find a setting').fill('planner');
  await expect(page.locator('#f-agents-coder-model')).toBeHidden();
  await scan(page, 'on the settings tab while filtered');
  await page.getByLabel('Find a setting').fill('zzzz');
  await expect(page.locator('#settings-filter-count')).toHaveText('No settings match your search.');
  await scan(page, 'on the settings tab with no matches');
});

test('none on the Settings tab with errors showing', async ({ page }) => {
  await start(page);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#settings-note')).toContainText('factory.config.json');
  await page.fill('#f-maxFixes', '9');
  await page.click('#settings-save');
  await expect(page.locator('#e-f-maxFixes')).toBeVisible();
  await scan(page, 'on the settings tab with errors');
});

test('none on the read-only Settings tab', async ({ page }) => {
  await page.route('**/api/settings', (r) => r.fulfill({ status: 404, body: '' }));
  await start(page);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#settings-note')).toContainText('recorded demo');
  await scan(page, 'on the read-only settings tab');
});

test.describe('dark mode', () => {
  test.use({ colorScheme: 'dark' });
  test('no violations on every tab, with the approval queue open', async ({ page }) => {
    await start(page);
    await scan(page, 'dark: set up');
    await page.click('#run');
    await expect(page.locator('#queue')).toBeVisible();
    await page.waitForTimeout(500);
    await scan(page, 'dark: run with approval queue');
    for (const name of ['Intro', 'Audit trail', 'Settings']) {
      await page.getByRole('tab', { name }).click();
      await scan(page, `dark: ${name}`);
    }
  });
});

test('none on the clarifier question card, with the narrator on and a failure armed', async ({ page }) => {
  await page.goto('/?present=1');
  await page.selectOption('#speed', '4');
  await page.uncheck('#motion');
  await page.check('#narrator-on');
  await page.selectOption('#pr-inject', 'reject');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.selectOption('#scenario', 'clarify');
  await expect(page.locator('#armed')).toBeVisible();
  await page.click('#run');
  await expect(page.locator('#queue-list li.clarify')).toBeVisible();
  await expect(page.locator('#narrator')).toBeVisible();
  await page.waitForTimeout(400);
  await scan(page, 'with a question, the narrator and an armed failure');
});

test('none after a rollback has been started', async ({ page }) => {
  await start(page);
  await page.click('#run');
  await expect(page.locator('#queue-list button[data-act=approve]')).toHaveCount(3, { timeout: 40000 });
  await page.evaluate(() => document.querySelectorAll('#queue-list button[data-act=approve]').forEach((b) => b.click()));
  await expect(page.locator('#see-results-row')).toBeVisible({ timeout: 40000 });
  await page.getByRole('tab', { name: 'Run' }).click();
  await page.locator('.lane-rollback button:visible').first().click();
  await expect(page.locator('#queue-list li:has(button[data-act=approve])')).toHaveCount(1, { timeout: 30000 });
  await scan(page, 'with a rollback waiting for approval');
  await page.evaluate(() => document.querySelectorAll('#queue-list button[data-act=approve]').forEach((b) => b.click()));
  await expect(page.locator('.lane').last().locator('.lane-status')).toHaveText('shipped', { timeout: 30000 });
  await page.getByRole('tab', { name: 'Results' }).click();
  await scan(page, 'on Results with a rollback row');
});

test('none with the keyboard shortcuts list open', async ({ page }) => {
  await start(page);
  await page.keyboard.press('?');
  await expect(page.locator('#shortcuts')).toBeVisible();
  await scan(page, 'with the shortcuts list open');
});

test('none in live mode on your own project', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true, project: { name: 'billing-service', custom: true, testCommand: 'pytest -q', writable: ['app/', 'tests/'], files: 42 } } }));
  await start(page);
  await page.check('#live-radio');
  await expect(page.locator('#project-note')).toBeVisible();
  await scan(page, 'in live mode on your own project');
});

test('none with the timeline scrubber on a finished item, at the start and at the end', async ({ page }) => {
  await start(page);
  await page.click('#run');
  await expect.poll(async () => {
    await page.evaluate(() => document.querySelectorAll('#queue-list button[data-act=approve]:not([disabled])').forEach((b) => b.click()));
    return page.locator('#m-shipped').textContent();
  }).toBe('3/4');
  const slider = page.getByRole('slider', { name: /^Timeline:/ }).first();
  await expect(slider).toBeVisible();
  await scan(page, 'with the timeline scrubber at the end');
  await slider.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await scan(page, 'with the timeline scrubber at an earlier event');
});
