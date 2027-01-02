import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
async function scan(page, label) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0].target.join(' ')}`), `axe violations ${label}`).toEqual([]);
}

// Live mode against a stand-in server: one item pauses at a budget gate. Nothing here calls a real model.
const ev = (o) => `data: ${JSON.stringify(o)}\n\n`;
const body = ['requirement', 'planner'].flatMap((stage, i) => [ev({ at: i * 10, type: 'stage', stage, status: 'running', run: 0 }), ev({ at: i * 10 + 5, type: 'stage', stage, status: 'done', run: 0 })]).join('')
  + ev({ at: 30, type: 'stage', stage: 'coder', status: 'running', run: 0 })
  + ev({ at: 40, type: 'gate', kind: 'budget', stage: 'coder', status: 'waiting', run: 0, budget: { scope: 'request', cap: 0.05, spent: 0.06, estimateLeft: 0.12 } });

async function pause(page) {
  const approvals = [];
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true } }));
  await page.route('**/api/approve', (r) => { approvals.push(r.request().postDataJSON()); r.fulfill({ json: { ok: true } }); });
  await page.route('**/api/batch', (r) => r.fulfill({ status: 200, contentType: 'text/event-stream', body }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.selectOption('#speed', '4');
  await page.uncheck('#motion');
  await page.check('#live-radio');
  await page.fill('#requirement', 'Add a discount code\nAdd a tax line');
  await page.click('#run');
  await expect(page.locator('#queue-list li.budget')).toBeVisible();
  return approvals;
}

test('a budget pause shows the spend and the estimate, and offers Continue, Raise cap and Stop', async ({ page }) => {
  await pause(page);
  const card = page.locator('#queue-list li.budget');
  await expect(card).toContainText('$0.060 spent of the $0.050 cap for this item');
  await expect(card).toContainText('about $0.12 more needed to finish');
  await expect(card).toContainText('illustrative');
  await expect(page.locator('.lane-status').first()).toHaveText('budget pause');
  await expect(page.locator('#queue-note')).toContainText('spending cap was reached');
  await expect(card.getByRole('button', { name: /^Continue past the budget: / })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Stop at the budget: / })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Raise cap and continue: / })).toBeVisible();
  // It is in the audit trail with its numbers.
  await page.getByRole('tab', { name: 'Audit trail' }).click();
  await expect(page.locator('#audit-table')).toContainText('budget pause: $0.060 spent of the $0.050 cap');
});

test('Continue sends a plain approval; Stop sends a rejection', async ({ page }) => {
  const approvals = await pause(page);
  await page.getByRole('button', { name: /^Continue past the budget: / }).click();
  await expect.poll(() => approvals).toEqual([{ approved: true, run: 0 }]);
  await page.getByRole('button', { name: /^Stop at the budget: / }).click();
  await expect.poll(() => approvals.at(-1)).toEqual({ approved: false, run: 0 });
});

test('raising the cap asks for an amount above the current cap, says so when it is not, then sends it', async ({ page }) => {
  const approvals = await pause(page);
  const box = page.getByLabel('New cap for this run (US dollars)');
  await expect(box).toHaveValue('0.12');
  await box.fill('0.01');
  await page.getByRole('button', { name: /^Raise cap and continue: / }).click();
  await expect(page.locator('#cap-err-0')).toHaveText('Enter an amount higher than the current cap.');
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await expect(box).toBeFocused();
  expect(approvals).toEqual([]);
  await box.fill('0.5');
  await page.getByRole('button', { name: /^Raise cap and continue: / }).click();
  await expect.poll(() => approvals).toEqual([{ approved: true, run: 0, raiseCap: 0.5 }]);
});

test('the A key never approves a budget pause', async ({ page }) => {
  const approvals = await pause(page);
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press('a');
  await expect(page.locator('#announcer')).toContainText('needs a choice');
  expect(approvals).toEqual([]);
});

test('no accessibility violations on the budget pause, in English and Spanish, and no sideways scroll at 320px', async ({ page }) => {
  await pause(page);
  await scan(page, 'on the budget pause');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.getByLabel('Language').selectOption('es');
  await expect(page.locator('#queue-list li.budget')).toContainText('gastados del tope de $0.050');
  await expect(page.locator('.lane-status').first()).toHaveText('pausa por presupuesto');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await scan(page, 'on the budget pause in Spanish');
});
