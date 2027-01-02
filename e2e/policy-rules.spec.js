import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
async function scan(page, label) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0].target.join(' ')}`), `axe violations ${label}`).toEqual([]);
}
const noSideScroll = async (page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

// Live mode against a stand-in server: one item stops at a policy gate. Nothing here calls a real model.
const RULES = [
  { id: 'no-network', check: 'noNetwork', onViolation: 'block' },
  { id: 'tests-needed', check: 'testsRequired', onViolation: 'fix' },
  { id: 'keep-out', check: 'forbiddenPaths', paths: ['**/.env*'], onViolation: 'block' },
];
const VIOLATION = { rule: 'no-network', check: 'noNetwork', onViolation: 'block', file: 'src/a-very-long-folder-name/another-long-folder/handler.js', line: 12, detail: 'the code reaches the network through fetch()' };
const ev = (o) => `data: ${JSON.stringify(o)}\n\n`;
const body = ['requirement', 'planner', 'coder', 'tester'].flatMap((stage, i) => [ev({ at: i * 10, type: 'stage', stage, status: 'running', run: 0 }), ev({ at: i * 10 + 5, type: 'stage', stage, status: 'done', run: 0 })]).join('')
  + ev({ at: 50, type: 'policy', status: 'violated', rules: 3, violations: [VIOLATION], run: 0 })
  + ev({ at: 55, type: 'gate', kind: 'policy', stage: 'tester', status: 'waiting', run: 0, policy: { violations: [VIOLATION] } });

async function pause(page) {
  const approvals = [];
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true, rules: RULES } }));
  await page.route('**/api/approve', (r) => { approvals.push(r.request().postDataJSON()); r.fulfill({ json: { ok: true } }); });
  await page.route('**/api/batch', (r) => r.fulfill({ status: 200, contentType: 'text/event-stream', body }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.selectOption('#speed', '4');
  await page.uncheck('#motion');
  await page.check('#live-radio');
  await page.fill('#requirement', 'Add a discount code\nAdd a tax line');
  await page.click('#run');
  await expect(page.locator('#queue-list li.budget[data-gate="policy"]')).toBeVisible();
  return approvals;
}

test('the rules file shows in the rules panel and in Settings', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: false, rules: RULES } }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.locator('#policy summary').click();
  await expect(page.locator('#policy-list')).toContainText('Rule no-network: Code the agents write makes no network calls.');
  await expect(page.locator('#policy-list')).toContainText('Rule keep-out: No change to these paths: **/.env*.');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Policy rules' })).toBeVisible();
  await expect(page.locator('#settings-rules-list')).toContainText('Rule tests-needed');
});

test('with no rules file, Settings says how to add one', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#settings-rules-list')).toContainText('No policy rules are set');
});

test('a policy pause names the rule and where, offers Override and Stop, and is in the audit trail', async ({ page }) => {
  const approvals = await pause(page);
  const card = page.locator('#queue-list li.budget');
  await expect(card).toContainText('broke a policy rule');
  await expect(card).toContainText('Rule no-network: the code reaches the network through fetch()');
  await expect(card).toContainText('handler.js, line 12');
  await expect(page.locator('.lane-status').first()).toHaveText('policy pause');
  await expect(page.locator('#queue-note')).toContainText('policy rule was broken');
  await expect(card.getByRole('button', { name: /^Override the policy rule and continue: / })).toBeVisible();
  await page.getByRole('button', { name: /^Stop at the policy pause: / }).click();
  await expect.poll(() => approvals).toEqual([{ approved: false, run: 0 }]);
  await page.getByRole('tab', { name: 'Audit trail' }).click();
  await expect(page.locator('#audit-table')).toContainText('policy rules broken: Rule no-network');
  await expect(page.locator('#audit-table')).toContainText('policy pause:');
  await expect(page.locator('#audit-rules')).toContainText('Rule no-network');
});

test('Override sends a plain approval, and the A key never approves a policy pause', async ({ page }) => {
  const approvals = await pause(page);
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press('a');
  expect(approvals).toEqual([]);
  await page.getByRole('button', { name: /^Override the policy rule and continue: / }).click();
  await expect.poll(() => approvals).toEqual([{ approved: true, run: 0 }]);
});

test('no accessibility violations on the policy pause, rules panel and Settings, in English and Spanish, and no sideways scroll at 320px', async ({ page }) => {
  await pause(page);
  await scan(page, 'on the policy pause');
  await page.setViewportSize({ width: 320, height: 800 });
  await noSideScroll(page);
  await page.getByLabel('Language').selectOption('es');
  await expect(page.locator('.lane-status').first()).toHaveText('pausa de política');
  await expect(page.locator('#queue-list li.budget')).toContainText('Regla no-network');
  await noSideScroll(page);
  await scan(page, 'on the policy pause in Spanish');
  await page.getByRole('tab', { name: 'Ajustes' }).click();
  await expect(page.locator('#settings-rules-list')).toContainText('Regla no-network');
  await noSideScroll(page);
  await scan(page, 'on Settings with rules in Spanish');
});
