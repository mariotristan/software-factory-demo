import { test, expect } from '@playwright/test';
import { DEFAULT_SETTINGS, validateSettings } from '../web/settings.js';

async function open(page, tab = 'setup') {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/');
  await page.selectOption('#speed', '4');
  if (tab !== 'intro') await page.getByRole('tab', { name: 'Set up' }).click();
  return errors;
}

// Clicks inside the page in one step: the queue re-renders often, and a Playwright click on a button
// that gets replaced mid-click would wait until the test times out.
const approveAll = (page) => page.evaluate(() => {
  document.querySelectorAll('#queue-list button[data-act=approve]:not([disabled])').forEach((b) => b.click());
});

test('first load shows the explainer, the logo and the six agents, with no errors or sideways scrolling', async ({ page }, testInfo) => {
  const errors = await open(page, 'intro');
  await expect(page.getByRole('heading', { name: 'What is a software factory?' })).toBeVisible();
  await expect(page.locator('h1 img.logo')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Intro' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.concept-list li')).toHaveCount(6);
  await page.getByRole('button', { name: 'Go to Set up' }).click();
  await expect(page.getByRole('tab', { name: 'Set up' })).toBeFocused();
  await expect(page.locator('.team-card')).toHaveCount(6);
  await expect(page.locator('link[rel=icon]')).toHaveAttribute('href', /software-factory-logo\.svg/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
  await testInfo.attach('first-load', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
});

test('clicking an agent explains it and the button returns to the team', async ({ page }) => {
  await open(page);
  await page.locator('.team-card[data-stage=coder]').click();
  await expect(page.locator('#caption')).toContainText('What I do.');
  await page.getByRole('button', { name: /Back to the team/ }).click();
  await expect(page.locator('.team-card')).toHaveCount(6);
});

test('three requests run in parallel, wait for approval, and ship after you approve', async ({ page }) => {
  const errors = await open(page);
  await page.click('#run');
  await expect(page.locator('#queue')).toBeVisible();
  await expect(page).toHaveTitle(/Waiting for you/);
  await expect(page.locator('#queue-list button[data-act=approve]').first()).toBeEnabled();
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('3/4');
  await expect(page.locator('#m-stopped')).toHaveText('1');
  await expect(page.locator('#m-fixes')).toHaveText('2'); // one test fix + one security fix
  expect(errors).toEqual([]);
});

test('a security finding is sent back and the Security stage recovers', async ({ page }) => {
  await open(page);
  await page.click('#run');
  const security = page.locator('.lane').nth(3).locator('button[data-stage=security]');
  await expect(security).toContainText('failed');
  await expect(security).toContainText('done');
});

test('conflicting requests block approval until you keep one side', async ({ page }) => {
  await open(page);
  await page.selectOption('#scenario', 'conflict');
  await page.click('#run');
  const card = page.locator('li.conflict');
  await expect(card).toBeVisible();
  await expect(page.getByRole('button', { name: /Approve deploy: Free shipping/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /Approve deploy: Flat \$10/ })).toBeDisabled();
  await page.getByRole('button', { name: 'Keep this one: Flat $10 shipping' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('.lane').first()).toContainText('stopped by you');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('2/3');
});

test('Reset in the middle of a run returns to idle lanes, and a new run works', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect(page.locator('.lane button[data-stage=coder]').first()).toBeVisible();
  await page.click('#reset');
  await expect(page.locator('#run')).toBeEnabled();
  await expect(page.locator('#queue')).toBeHidden();
  await expect(page.locator('.team-card')).toHaveCount(6);
  await page.click('#run');
  await expect(page.locator('#queue')).toBeVisible();
});

test('with Animations off, nothing animates', async ({ page }) => {
  await open(page);
  await page.uncheck('#motion');
  await expect(page.locator('body')).toHaveClass(/no-motion/);
  await page.click('#run');
  await expect(page.locator('.lane button[data-stage=coder]').first()).toBeVisible();
  const found = await page.$$eval('.lane .avatar', (els) => els.map((e) => `${getComputedStyle(e).animationName} on ${e.className} in ${e.parentElement.className} (body: ${document.body.className})`));
  expect(found.length).toBeGreaterThan(0);
  expect(found.filter((f) => !f.startsWith('none ')), 'avatars that still animate').toEqual([]);
});

test('the page stays usable if the sprite image cannot load', async ({ page }) => {
  await page.route('**/*.webp', (r) => r.abort());
  await open(page);
  await expect(page.locator('.team-card')).toHaveCount(6);
  await expect(page.locator('.team-card .tn').first()).toBeVisible();
  await page.click('#run');
  await expect(page.locator('.lane button[data-stage=coder]').first()).toContainText('Coder');
});

test('the Sounds and Notifications switches respond', async ({ page }) => {
  await open(page);
  await expect(page.locator('#sound')).toBeChecked();
  await page.uncheck('#sound');
  await page.reload();
  await expect(page.locator('#sound')).not.toBeChecked();
  await expect(page.locator('#notify')).not.toBeChecked();
});

test('asking an agent to merge ships both requests as one change', async ({ page }) => {
  await open(page);
  await page.selectOption('#scenario', 'conflict');
  await page.click('#run');
  await expect(page.locator('li.conflict')).toBeVisible();
  await page.getByRole('button', { name: 'Ask an agent to merge both changes' }).click();
  await expect(page.locator('li.conflict')).toContainText('An agent is merging');
  await expect(page.getByRole('button', { name: /Approve deploy: Free shipping/ })).toBeDisabled();
  await expect(page.locator('li.conflict')).toHaveCount(0);
  await expect(page.locator('.lane').nth(1)).toContainText('merged into the other item');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('3/3');
  await expect(page.locator('#m-stopped')).toHaveText('0');
});

test('a finished run can be saved, then loaded from the file and replayed', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect(page.locator('#save-row')).toBeHidden();
  await expect.poll(async () => { await approveAll(page); return page.locator('#see-results-row').isVisible(); }).toBe(true);
  await page.getByRole('tab', { name: 'Results' }).click();
  await expect(page.locator('#save-row')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save-run')]);
  const file = await download.path();
  const saved = JSON.parse(await (await import('node:fs/promises')).readFile(file, 'utf8'));
  expect(saved.lanes).toHaveLength(4);
  expect(JSON.stringify(saved)).not.toMatch(/sk-ant-|\/Users\/|ANTHROPIC/);

  await page.reload();
  await page.selectOption('#speed', '4');
  await page.setInputFiles('#load-file', file);
  await expect(page.locator('#scenario')).toHaveValue('file');
  await expect(page.locator('#message')).toContainText('Loaded 4 item');
  await page.click('#run');
  await expect(page.locator('#queue')).toBeVisible();
});

test('loading a file that is not a saved run explains the problem', async ({ page }) => {
  await open(page);
  await page.setInputFiles('#load-file', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"nope":1}') });
  await expect(page.locator('#message')).toContainText('Saved run');
  await page.setInputFiles('#load-file', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('not json') });
  await expect(page.locator('#message')).toContainText('not valid JSON');
});

test('one item can be saved from its detail panel', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect.poll(async () => { await approveAll(page); return page.locator('#see-results-row').isVisible(); }).toBe(true);
  await page.locator('.lane').nth(1).locator('button[data-stage=deployer]').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: "Save this item's recording" }).click()]);
  const events = JSON.parse(await (await import('node:fs/promises')).readFile(await download.path(), 'utf8'));
  expect(Array.isArray(events)).toBe(true);
  expect(events.at(-1).type).toBe('end');
});

test('delivery metrics and an estimated cost appear when items finish, labelled as sample numbers', async ({ page }) => {
  await open(page);
  await expect(page.locator('#m-cost')).toHaveText('—');
  await page.click('#run');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('3/4');
  await expect(page.locator('#m-lead')).toHaveText(/^\d+(\.\d)?s$/);
  await expect(page.locator('#m-fail')).toHaveText('25%'); // one of four items was stopped
  await expect(page.locator('#m-cost')).toHaveText(/^\$\d/);
  await expect(page.locator('#metrics-note')).toContainText('sample numbers');
});

test('Results opens with what shipped: items with reasons, and the files that shipped items changed', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('3/4');
  await page.getByRole('tab', { name: 'Results' }).click();
  await expect(page.locator('#shipped-headline')).toHaveText('3 of 4 items shipped, 1 stopped before deploy.');
  const items = page.locator('#shipped-items li');
  await expect(items).toHaveCount(4);
  await expect(items.nth(2)).toContainText('Stopped at security');
  await expect(page.locator('#shipped-files tbody tr').first()).toContainText('src/orders.js');
  await expect(page.locator('#shipped-files')).toContainText('touched by more than one item');
});

test('failure drill: the tester gives up, a person is told, and the other item still ships', async ({ page }) => {
  const errors = await open(page);
  await page.selectOption('#scenario', 'drill');
  await expect(page.locator('#request-list li')).toHaveCount(2);
  await page.click('#run');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('1/2');
  // The label reads "tests failed" while the tester is still retrying and settles on "stopped" when the item ends.
  await expect(page.locator('.lane').nth(1).locator('.lane-status')).toHaveText('stopped');
  await page.getByRole('tab', { name: 'Results' }).click();
  await expect(page.locator('#shipped-items li').nth(1)).toContainText('Stopped at tester: Still failing after 2 fix attempts. A person needs to look at this.');
  expect(errors).toEqual([]);
});

test('Audit trail lists who did what and downloads as CSV and JSON', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: 'Audit trail' }).click();
  await expect(page.locator('#audit-empty')).toBeVisible();
  await expect(page.locator('#audit-csv')).toBeDisabled();
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.click('#run');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('3/4');
  await page.getByRole('tab', { name: 'Audit trail' }).click();
  await expect(page.locator('#audit-rules li').first()).toContainText('tests fail');
  const table = page.locator('#audit-table');
  await expect(table).toContainText('Coder agent');
  await expect(table).toContainText('Security agent');
  await expect(table.locator('.pill', { hasText: 'A person' }).first()).toBeVisible();
  await expect(table).toContainText('item ended as failed');
  const [csv] = await Promise.all([page.waitForEvent('download'), page.click('#audit-csv')]);
  expect(csv.suggestedFilename()).toBe('software-factory-audit.csv');
  const [json] = await Promise.all([page.waitForEvent('download'), page.click('#audit-json')]);
  expect(json.suggestedFilename()).toBe('software-factory-audit.json');
});

test('Compare rules replays the run under two rule sets and flags the differences', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('3/4');
  await page.getByRole('tab', { name: 'Results' }).click();
  const rows = page.locator('#compare-table tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(page.locator('#compare-head-a')).toHaveText('A: Strict');
  await expect(page.locator('#compare-table tfoot')).toContainText('human approval');
  await expect(rows.nth(0)).toContainText('differs'); // the self-fix item needs a fix, which strict does not allow
  await expect(rows.nth(2)).not.toContainText('differs'); // a serious finding stops it under any rules
  await page.selectOption('#compare-a', 'balanced');
  await page.selectOption('#compare-b', 'balanced');
  await expect(page.locator('#compare-table .pill', { hasText: 'differs' })).toHaveCount(0);
});

test('a replay link opens the same run on a fresh page', async ({ page, context }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true }); });
  await open(page);
  await page.click('#run');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('3/4');
  await page.getByRole('tab', { name: 'Results' }).click();
  await page.click('#copy-link');
  await expect(page.locator('#message')).toContainText('Replay link copied');
  const link = await page.evaluate(() => window.__copied);
  expect(link).toContain('#run=');
  const other = await context.newPage();
  const errors = [];
  other.on('pageerror', (e) => errors.push(e.message));
  await other.goto(link);
  await expect(other.locator('#message')).toContainText('Opened a shared run with 4 items');
  await expect(other.locator('#scenario')).toHaveValue('file');
  await other.selectOption('#speed', '4');
  await other.click('#run');
  await expect(other.locator('.lane')).toHaveCount(4);
  expect(errors).toEqual([]);
  expect(other.url()).not.toContain('#run=');
});

test('theme.json rebrands the page; a theme with an unreadable colour keeps the default and says why', async ({ page }) => {
  const theme = { name: 'Acme Orders', tagline: 'Ship faster, safely.', colors: { primary: '#0B5FA5', dark: '#0A2A4A', accent: '#ffee00' } };
  await page.route('**/theme.json', (r) => r.fulfill({ json: theme }));
  await page.goto('/');
  await expect(page.locator('h1 span')).toHaveText('Acme Orders');
  await expect(page.locator('.sub')).toHaveText('Ship faster, safely.');
  await expect(page).toHaveTitle('Acme Orders demo');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--blue').trim())).toBe('#0B5FA5');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--coral-dark').trim())).toBe('#C41E3A');
  await expect(page.locator('#message')).toContainText('Part of theme.json was ignored');
});

test('without a theme the default branding shows and nothing is reported', async ({ page }) => {
  const errors = await open(page, 'intro');
  await expect(page.locator('h1 span')).toHaveText('Software factory');
  await expect(page.locator('#message')).toBeHidden();
  expect(errors).toEqual([]);
});

test('the guided tour plays itself: runs, approves, shows the numbers, restarts, and pauses when touched', async ({ page }) => {
  test.setTimeout(60000);
  const steps = [
    { title: 'Meet', target: 'panel-title', points: ['a'], seconds: 3 },
    { title: 'Run', target: 'run', scenario: 'three', speed: '4', run: true, points: ['b'], seconds: 5 },
    { title: 'Approve', target: 'queue', points: ['c'], seconds: 3, approve: true },
    { title: 'Numbers', target: 'impact', points: ['d'], seconds: 3 },
  ];
  await page.route('**/presenter/steps.json', (r) => r.fulfill({ json: steps }));
  await page.goto('/?present=1&auto=1');
  const count = page.locator('#pr-count');
  await expect(page.locator('#pr-play')).toHaveAttribute('aria-pressed', 'true');
  await expect(count).toHaveText('Step 1 of 4');
  await expect(count).toHaveText('Step 2 of 4', { timeout: 6000 });
  await expect(count).toHaveText('Step 4 of 4', { timeout: 15000 });
  await expect(page.locator('#m-shipped')).toHaveText('3/4'); // step 3 approved what was waiting
  await expect(count).toHaveText('Step 1 of 4', { timeout: 8000 }); // loops back to the start
  await expect(page.locator('#m-shipped')).toHaveText('—'); // and resets the page
  await page.locator('#tab-setup').click(); // touching the page pauses the tour
  await expect(page.locator('#pr-play')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#pr-play')).toHaveText('Play tour');
});

test('live mode: a pasted ticket becomes a request with acceptance criteria in the list', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true } }));
  let sent = null;
  await page.route('**/api/intake', (r) => { sent = r.request().postDataJSON(); r.fulfill({ json: { title: 'Refund endpoint', requirement: 'Add POST /orders/:id/refund.', criteria: ['Unknown order returns 404', 'No double refunds'], text: 'Add POST /orders/:id/refund. Acceptance criteria: 1) Unknown order returns 404; 2) No double refunds.' } }); });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await expect(page.locator('#intake')).toBeHidden(); // recorded mode has no model to ask
  await page.check('#live-radio');
  await page.locator('#intake summary').click();
  await page.click('#intake-run');
  await expect(page.locator('#intake-status')).toHaveText('Paste a ticket first.');
  await page.fill('#ticket', 'Customers keep asking for refunds.');
  await page.click('#intake-run');
  await expect(page.locator('#intake-status')).toContainText('Added "Refund endpoint" with 2 acceptance criteria');
  expect(sent).toEqual({ ticket: 'Customers keep asking for refunds.' });
  const lines = (await page.inputValue('#requirement')).split('\n');
  expect(lines).toHaveLength(4); // the three sample requests plus the new one
  expect(lines[3]).toContain('Acceptance criteria: 1) Unknown order returns 404');
  await expect(page.locator('#ticket')).toHaveValue('');
});

test('live mode: the intake agent failing is reported without losing the ticket', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true } }));
  await page.route('**/api/intake', (r) => r.fulfill({ status: 502, json: { error: 'Intake returned invalid JSON' } }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.check('#live-radio');
  await page.locator('#intake summary').click();
  await page.fill('#ticket', 'Please add refunds');
  await page.click('#intake-run');
  await expect(page.locator('#intake-status')).toContainText('Could not draft a request: Intake returned invalid JSON');
  await expect(page.locator('#ticket')).toHaveValue('Please add refunds');
  await expect(page.locator('#intake-run')).toBeEnabled();
});

// The Settings tab is tested against a stand-in for /api/settings, so these tests never write the real config file.
async function mockSettings(page, { canEdit = true, initial = {} } = {}) {
  const state = { saved: validateSettings(initial).settings, puts: [] };
  await page.route('**/api/settings', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { settings: state.saved, defaults: DEFAULT_SETTINGS, canEdit } });
    const body = req.postDataJSON();
    state.puts.push(body);
    const { settings, errors } = validateSettings(body);
    if (errors.length) return route.fulfill({ status: 400, json: { error: errors[0].message, errors } });
    state.saved = settings;
    return route.fulfill({ json: { settings, defaults: DEFAULT_SETTINGS, canEdit } });
  });
  return state;
}

test('Settings: change fix attempts, save, and the rules panel shows the new rule', async ({ page }) => {
  const state = await mockSettings(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#settings-summary')).toHaveText('No settings differ from the defaults.');
  await page.fill('#f-maxFixes', '0');
  await expect(page.locator('[data-field=maxFixes] .changed')).toBeVisible();
  await expect(page.locator('[data-field=maxParallel] .changed')).toBeHidden();
  await expect(page.locator('#settings-summary')).toHaveText('1 setting differs from the defaults.');
  await page.click('#settings-save');
  await expect(page.locator('#settings-summary')).toContainText('Saved.');
  expect(state.puts).toEqual([{ maxFixes: 0 }]);
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.locator('#policy summary').click();
  await expect(page.locator('#policy-list')).toContainText('does not fix its own work');
});

test('Settings: an agent on another model and with instructions shows in the rules and on its team card', async ({ page }) => {
  await mockSettings(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.selectOption('#f-agents-coder-model', 'claude-haiku-5-5');
  await page.fill('#f-agents-coder-instructions', 'Use two-space indents.');
  await expect(page.locator('[data-counter="agents.coder.instructions"]')).toHaveText('22 / 2000');
  await page.uncheck('#f-agents-reviewer-enabled');
  await page.click('#settings-save');
  await expect(page.locator('#settings-summary')).toContainText('3 settings differ');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.locator('#policy summary').click();
  await expect(page.locator('#policy-list')).toContainText('The coder uses Claude Haiku 5.5.');
  await expect(page.locator('#policy-list')).toContainText('security reviewer is switched off');
  await expect(page.locator('.team-card[data-stage=coder] .tm')).toHaveText('Model: Claude Haiku 5.5. Extra instructions set.');
  await expect(page.locator('.team-card[data-stage=security] .tm')).toHaveText('Switched off in the settings.');
});

test('Settings: a bad value shows an error next to the field, is announced, and nothing is sent', async ({ page }) => {
  const state = await mockSettings(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.fill('#f-maxFixes', '9');
  await page.fill('#f-agents-planner-maxTokens', '5');
  await expect(page.locator('#settings-save')).toBeEnabled(); // never disabled, so keyboard users can find the errors
  await page.click('#settings-save');
  await expect(page.locator('#e-f-maxFixes')).toContainText('maxFixes must be a whole number from 0 to 5');
  await expect(page.locator('#e-f-agents-planner-maxTokens')).toBeVisible();
  await expect(page.locator('#f-maxFixes')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#f-maxFixes')).toBeFocused();
  await expect(page.locator('#settings-problems')).toContainText('2 problems found, so nothing was saved');
  await expect(page.locator('#settings-problems')).toHaveAttribute('role', 'alert');
  expect(state.puts).toEqual([]);
  await page.fill('#f-maxFixes', '3');
  await expect(page.locator('#e-f-maxFixes')).toBeHidden();
});

test('Settings: pull requests need a valid repository, and the rules panel says where they go', async ({ page }) => {
  const state = await mockSettings(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#pr-token-note')).toContainText('FACTORY_GITHUB_TOKEN');
  await page.check('#f-pullRequest-enabled');
  await page.click('#settings-save');
  await expect(page.locator('#e-f-pullRequest-repo')).toContainText('owner/name');
  await expect(page.locator('#f-pullRequest-repo')).toBeFocused();
  expect(state.puts).toEqual([]);
  await page.fill('#f-pullRequest-repo', 'acme/sandbox');
  await page.click('#settings-save');
  await expect(page.locator('#settings-summary')).toContainText('Saved.');
  expect(state.puts).toEqual([{ pullRequest: { enabled: true, repo: 'acme/sandbox' } }]);
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.locator('#policy summary').click();
  await expect(page.locator('#policy-list')).toContainText('opens a pull request on acme/sandbox against main. It is never merged automatically.');
});

test('Results links to the pull request an item opened, and only to a GitHub one', async ({ page }) => {
  await open(page);
  const lane = (title, url) => ({ title, events: [
    { at: 0, type: 'stage', stage: 'planner', status: 'running' },
    { at: 50, type: 'output', stage: 'deployer', kind: 'deploy', content: `Opened pull request #7: ${url}. It is not merged.` },
    { at: 60, type: 'end', outcome: 'deployed' }] });
  const bundle = { format: 'software-factory-run', version: 1, savedAt: '2026-01-01T00:00:00.000Z', conflicts: [], warnings: [],
    lanes: [lane('Good item', 'https://github.com/acme/sandbox/pull/7'), lane('Odd item', 'https://evil.example/acme/sandbox/pull/7')] };
  await page.setInputFiles('#load-file', { name: 'run.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle)) });
  await page.click('#run');
  await expect(page.locator('#m-shipped')).toHaveText('2/2');
  await page.getByRole('tab', { name: 'Results' }).click();
  const links = page.locator('#shipped-items a');
  await expect(links).toHaveCount(1);
  await expect(links).toHaveAttribute('href', 'https://github.com/acme/sandbox/pull/7');
  await expect(links).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(links).toHaveAttribute('target', '_blank');
});

test('Settings: Discard changes and Reset to defaults', async ({ page }) => {
  await mockSettings(page, { initial: { maxFixes: 1 } });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#f-maxFixes')).toHaveValue('1');
  await page.fill('#f-maxFixes', '4');
  await page.click('#settings-discard');
  await expect(page.locator('#f-maxFixes')).toHaveValue('1');
  await page.click('#settings-reset');
  await expect(page.locator('#f-maxFixes')).toHaveValue('2');
  await expect(page.locator('#settings-summary')).toHaveText('No settings differ from the defaults.');
});

test('Settings: summary lists what is customised, and one click resets a single setting', async ({ page }) => {
  await mockSettings(page, { initial: { maxFixes: 1, approvals: 'auto' } });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#settings-summary')).toHaveText('2 settings differ from the defaults.');
  await expect(page.locator('#settings-customised li')).toHaveCount(2);
  await expect(page.locator('#settings-customised')).toContainText('Fix attempts');
  await expect(page.locator('#settings-customised')).toContainText('default 2');
  await expect(page.locator('[data-field=maxParallel] .reset-one')).toBeHidden();
  await page.getByRole('button', { name: 'Reset Fix attempts (Factory rules) to its default' }).click();
  await expect(page.locator('#f-maxFixes')).toHaveValue('2');
  await expect(page.locator('#f-maxFixes')).toBeFocused();
  await expect(page.locator('#settings-summary')).toHaveText('1 setting differs from the defaults.');
  await expect(page.locator('#settings-customised li')).toHaveCount(1);
  await expect(page.locator('#f-approvals')).toHaveValue('auto'); // the other one is untouched
});

test('Settings: search filters the fields, announces the count, and every setting is reachable again when cleared', async ({ page }) => {
  const state = await mockSettings(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#settings-filter-count')).toHaveAttribute('role', 'status');
  const total = await page.locator('#settings-form .field').count();
  await page.getByLabel('Find a setting').fill('base branch');
  await expect(page.locator('#settings-filter-count')).toHaveText(`1 of ${total} settings matches your search.`);
  await expect(page.locator('#f-pullRequest-base')).toBeVisible();
  await expect(page.locator('#f-maxFixes')).toBeHidden();
  await expect(page.locator('[data-section=agents\\.coder]')).toBeHidden();
  await page.getByLabel('Find a setting').fill('nothing like this');
  await expect(page.locator('#settings-filter-count')).toHaveText('No settings match your search.');
  await page.getByLabel('Find a setting').press('Escape');
  await expect(page.locator('#settings-filter-count')).toHaveText(`Showing all ${total} settings.`);
  await expect(page.locator('#settings-form .field:visible')).toHaveCount(total);
  // a filtered setting still saves as before
  await page.getByLabel('Find a setting').fill('fix attempts');
  await page.fill('#f-maxFixes', '3');
  await page.click('#settings-save');
  await expect(page.locator('#settings-summary')).toContainText('Saved.');
  expect(state.puts).toEqual([{ maxFixes: 3 }]);
});

test('Settings: read-only on the recorded demo, and says why', async ({ page }) => {
  await page.route('**/api/settings', (r) => r.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#settings-note')).toContainText('recorded demo');
  await expect(page.locator('#f-maxFixes')).toBeDisabled();
  await expect(page.locator('#f-agents-coder-model')).toBeDisabled();
  await expect(page.locator('#settings-save')).toBeDisabled();
});

test('Settings: keyboard only, a value is typed and Enter saves it', async ({ page }) => {
  const state = await mockSettings(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).focus();
  await page.keyboard.press('Enter');
  await page.locator('#f-maxParallel').fill('2');
  await page.keyboard.press('Enter'); // implicit submit from a number field
  await expect(page.locator('#settings-summary')).toContainText('Saved.');
  expect(state.puts).toEqual([{ maxParallel: 2 }]);
});

test('Settings: download the config, and load one from a file without saving it', async ({ page }) => {
  const state = await mockSettings(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.fill('#f-maxFixes', '1');
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#settings-export')]);
  expect(file.suggestedFilename()).toBe('factory.config.json');
  await page.setInputFiles('#settings-import', { name: 'c.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ approvals: 2, agents: { merger: { maxTokens: 2048 } } })) });
  await expect(page.locator('#f-approvals')).toHaveValue('2');
  await expect(page.locator('#f-maxFixes')).toHaveValue('2');
  await expect(page.locator('#f-agents-merger-maxTokens')).toHaveValue('2048');
  expect(state.puts).toEqual([]); // loading does not save
  await page.setInputFiles('#settings-import', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"maxFixes": 99}') });
  await expect(page.locator('#settings-problems')).toContainText('That file was not loaded');
  await expect(page.locator('#f-approvals')).toHaveValue('2'); // the form keeps what it had
});

test('a broken replay link says so instead of failing silently', async ({ page }) => {
  await page.goto('/#run=AAAA');
  await expect(page.locator('#message')).toContainText('does not contain a run');
});

test('Results lists cost and time per item and compares shipped items with a manual estimate', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('3/4');
  await page.getByRole('tab', { name: 'Results' }).click();
  const rows = page.locator('#item-costs tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText('Shipped');
  await expect(page.locator('#manual-note')).toContainText('3 shipped items: about 9 hours by hand');
  await expect(page.locator('#manual-note')).toContainText('estimate');
  await page.fill('#manual-minutes', '60');
  await expect(page.locator('#manual-note')).toContainText('about 3 hours by hand');
});

// ---------- keyboard and screen reader flow ----------

test('the live region is always present and announces approvals; the queue itself is not a live region', async ({ page }) => {
  await open(page);
  await expect(page.locator('#announcer')).toHaveAttribute('role', 'status');
  await expect(page.locator('#queue')).not.toHaveAttribute('aria-live', /.*/);
  await page.click('#run');
  await expect(page.locator('#announcer')).toContainText('needs your approval');
});

test('stage buttons have a name that includes the stage and its status', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect(page.getByRole('button', { name: 'Coder done' }).first()).toBeVisible();
  await expect(page.locator('.lane').first()).toHaveAttribute('aria-labelledby', /lane-title-0/);
});

test('approving from the keyboard keeps focus in the queue, and lands on the work items when it empties', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect(page.locator('#queue-list button[data-act=approve]')).toHaveCount(3, { timeout: 30000 });
  const first = page.locator('#queue-list button[data-act=approve]').first();
  await first.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('#queue-list') !== null)).toBe(true);
  // approve the rest by keyboard: focus never falls back to the page body while items remain
  for (let i = 0; i < 5; i++) {
    const inQueue = await page.evaluate(() => !!document.activeElement?.closest('#queue-list'));
    if (!inQueue) break;
    const isApprove = await page.evaluate(() => document.activeElement?.dataset.act === 'approve');
    if (!isApprove) await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
  }
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).not.toBe('');
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
});

test('choosing an agent or a stage is announced to screen readers', async ({ page }) => {
  await open(page);
  await page.locator('.team-card[data-stage=security]').click();
  await expect(page.locator('#announcer')).toContainText('Security.');
});

test('M mutes and unmutes the sounds, and the volume is remembered', async ({ page }) => {
  await open(page);
  await expect(page.locator('#sound')).toBeChecked();
  await page.keyboard.press('m');
  await expect(page.locator('#sound')).not.toBeChecked();
  await expect(page.locator('#announcer')).toContainText('Sounds muted');
  await page.keyboard.press('m');
  await expect(page.locator('#sound')).toBeChecked();
  await page.locator('#volume').fill('0.2');
  await page.reload();
  await expect(page.locator('#volume')).toHaveValue('0.2');
});

test('typing M in the live requests box does not mute the sounds', async ({ page }) => {
  await open(page);
  await page.locator('#requirement').evaluate((el) => { el.hidden = false; el.focus(); });
  await page.keyboard.type('mmm');
  await expect(page.locator('#sound')).toBeChecked();
});

test('the coder panel shows a readable diff, and the conflict card shows highlighted code', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect(page.locator('#queue')).toBeVisible();
  await page.locator('.lane').nth(1).locator('button[data-stage=coder]').click();
  await expect(page.locator('.diff-file').first()).toBeVisible();
  await expect(page.locator('.diff-file .dl.add').first()).toBeVisible();
  await expect(page.locator('.diff-file .badge').first()).toHaveText('new file');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.selectOption('#scenario', 'conflict');
  await page.click('#reset');
  await page.click('#run');
  await expect(page.locator('li.conflict pre.code .tk-kw').first()).toBeVisible();
});

test('a change that clashes with already shipped work offers a rebase or a reject (live mode, mocked server)', async ({ page }) => {
  const ev = (o) => `data: ${JSON.stringify(o)}\n\n`;
  const stages = (run) => ['requirement', 'planner', 'coder', 'tester', 'security'].flatMap((stage, i) => [
    ev({ at: i * 10, type: 'stage', stage, status: 'running', run }), ev({ at: i * 10 + 5, type: 'stage', stage, status: 'done', run })]).join('');
  const body = stages(0) + ev({ at: 60, type: 'gate', stage: 'deployer', status: 'waiting', run: 0 })
    + ev({ at: 70, type: 'gate', stage: 'deployer', status: 'approved', run: 0 }) + ev({ at: 80, type: 'end', outcome: 'deployed', run: 0 })
    + stages(1) + ev({ at: 90, type: 'gate', stage: 'deployer', status: 'waiting', run: 1 })
    + ev({ at: 91, type: 'conflict', status: 'found', runs: [0, 1], shipped: 0, files: ['src/orders.js'], details: [{ run: 0, snippet: 'const shipping = 5;' }, { run: 1, snippet: 'const shipping = 10;' }] });
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true } }));
  let resolved = null;
  await page.route('**/api/resolve', (r) => { resolved = r.request().postDataJSON(); r.fulfill({ json: { ok: true } }); });
  await page.route('**/api/batch', (r) => r.fulfill({ status: 200, contentType: 'text/event-stream', body }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.selectOption('#speed', '4');
  await page.check('#live-radio');
  await page.fill('#requirement', 'Free shipping over 100\nFlat 10 shipping');
  await page.click('#run');
  const card = page.locator('li.conflict');
  await expect(card).toContainText('already shipped');
  await expect(page.getByRole('button', { name: /Approve deploy: Flat 10 shipping/ })).toBeDisabled();
  await page.getByRole('button', { name: 'Rebuild this change on top of the shipped one' }).click();
  await expect.poll(() => resolved).toEqual({ runs: [0, 1], keep: 'rebase' });
  await expect(page.getByRole('button', { name: /Reject: Flat 10 shipping/ }).first()).toBeVisible();
});

test('the early overlap warning shows on both lanes right after planning, and blocks nothing', async ({ page }) => {
  await open(page);
  await page.selectOption('#scenario', 'conflict');
  await page.click('#run');
  const warnings = page.locator('.lane-warning:not([hidden])');
  await expect(warnings).toHaveCount(2);
  await expect(warnings.first()).toContainText('Heads up');
  await expect(warnings.first()).toContainText('shipping');
  // It appears while the lanes are still working, not at the approval gate.
  await expect(page.locator('li.conflict')).toHaveCount(0);
  await expect(page.locator('#announcer')).toContainText(/Heads up|conflict/);
});

test('Stop ends one item and leaves the others running; the button names the item (recorded mode)', async ({ page }) => {
  await open(page);
  await page.click('#run');
  const stop = page.getByRole('button', { name: /^Stop: / });
  await expect(stop.first()).toBeVisible();
  const total = await stop.count();
  const name = await stop.last().getAttribute('aria-label');
  await stop.last().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.lane').last().locator('.lane-status')).toHaveText('stopped by you');
  await expect(page.getByRole('button', { name })).toBeHidden();
  await expect(page.locator('#m-stopped')).not.toHaveText('—');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe(`2/${total}`); // the default run ships 3 of 4; the stopped one is no longer shipped
  await expect(page.getByRole('button', { name: /^Hold: / })).toHaveCount(0);
});

test('in live mode Stop and Hold call the lane API with the item number (mocked server)', async ({ page }) => {
  const ev = (o) => `data: ${JSON.stringify(o)}\n\n`;
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true } }));
  const sent = [];
  await page.route('**/api/lane', (r) => { sent.push(r.request().postDataJSON()); r.fulfill({ json: { ok: true } }); });
  // The stream stays open so the items keep running while we press the buttons.
  await page.route('**/api/batch', (r) => r.fulfill({ status: 200, contentType: 'text/event-stream',
    body: [0, 1].map((run) => ev({ at: 0, type: 'stage', stage: 'requirement', status: 'running', run })).join('') }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.check('#live-radio');
  await page.fill('#requirement', 'First item\nSecond item');
  await page.click('#run');
  await page.getByRole('button', { name: 'Hold: Second item' }).click();
  await expect(page.getByRole('button', { name: 'Resume: Second item' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Stop: First item' }).click();
  expect(sent).toEqual([{ run: 1, action: 'hold' }, { run: 0, action: 'stop' }]);
});

test('presenter mode steps through the script, highlights the target, and never shows on a normal visit', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.presenter')).toHaveCount(0);
  await page.goto('/?present=1');
  const bar = page.locator('.presenter');
  await expect(bar).toContainText('Step 1 of 5');
  await expect(page.getByRole('button', { name: 'Back' })).toBeDisabled();
  await expect(page.locator('#panel-title')).toHaveClass(/present-target/);
  await page.keyboard.press('ArrowRight');
  await expect(bar).toContainText('Step 2 of 5');
  await expect(page.locator('#run')).toHaveClass(/present-target/);
  await expect(page.locator('#panel-title')).not.toHaveClass(/present-target/);
  await page.keyboard.press('ArrowLeft');
  await expect(bar).toContainText('Step 1 of 5');
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('ArrowRight');
  await expect(bar).toContainText('Step 5 of 5');
  await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled();
  await page.getByRole('button', { name: 'Notes' }).click();
  await expect(page.locator('#pr-notes-view')).toContainText('Close with the numbers');
});

test('arrow keys in presenter mode do not steal the cursor from the live requests box', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true } }));
  await page.goto('/?present=1');
  await page.check('#live-radio');
  await page.locator('#requirement').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.presenter')).toContainText('Step 1 of 5');
});

test('the presenter bar does not cover the approval buttons (mobile and desktop)', async ({ page }) => {
  await page.goto('/?present=1');
  await page.selectOption('#speed', '4');
  await page.click('#run');
  const btn = page.getByRole('button', { name: /^Approve deploy/ }).first();
  await expect(btn).toBeVisible();
  await btn.scrollIntoViewIfNeeded();
  const [b, bar] = await Promise.all([btn.boundingBox(), page.locator('.presenter').boundingBox()]);
  expect(b.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
});

test('clicking an agent in an item shows its result inside that item, not in the team panel', async ({ page }) => {
  await open(page);
  await page.click('#run');
  await expect(page.locator('.lane').nth(1)).toContainText('Planner');
  await page.locator('.lane').nth(1).getByRole('button', { name: /^Coder/ }).click();
  const detail = page.locator('.lane').nth(1).locator('.lane-detail');
  await expect(detail).toBeVisible();
  await expect(detail.locator('h4')).toHaveText('Coder agent');
  await expect(detail.locator('.diff')).toBeVisible();
  await expect(page.locator('.lane').nth(0).locator('.lane-detail')).toBeHidden();
  await expect(page.locator('#panel-title')).toHaveText('Meet the team');
  await detail.getByRole('button', { name: /^Close/ }).click();
  await expect(detail).toBeHidden();
});

test('the rules panel explains the default policy, and the live server policy replaces it', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: false, policy: { maxFixes: 0, securityBlocksOn: 'medium', approvals: 2, maxParallel: 1 } } }));
  await page.route('**/api/settings', (r) => r.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.getByText('The rules this factory follows').click();
  await expect(page.locator('#policy-list')).toContainText('two separate approvals');
  await expect(page.locator('#policy-list')).toContainText('one item at a time');
});

test('the rules panel shows the default rules on the static site', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ status: 404, body: '' }));
  await page.route('**/api/settings', (r) => r.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.getByText('The rules this factory follows').click();
  await expect(page.locator('#policy-list li')).toHaveCount(5); // four rules and one line about the agents
  await expect(page.locator('#policy-list')).toContainText('one person approves');
  await expect(page.locator('#policy-list')).toContainText('Every agent uses Claude Sonnet 5.5 with no extra instructions.');
});

test('Run pipeline switches to the Run tab; the tabs work with the keyboard; Reset goes back', async ({ page }) => {
  await open(page, 'intro');
  await expect(page.getByRole('tab', { name: 'Intro' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Intro' }).press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Set up' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#view-run')).toBeHidden();
  await expect(page.locator('#view-setup')).toBeVisible();
  await page.click('#run');
  await expect(page.getByRole('tab', { name: /^Run/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#view-run')).toBeVisible();
  await expect(page.locator('#view-setup')).toBeHidden();
  await expect(page.locator('.lane').first()).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Run/ })).toContainText('waiting'); // items waiting for approval show on the tab
  await page.getByRole('tab', { name: 'Set up' }).click();
  await expect(page.locator('#view-setup')).toBeVisible();
  await page.getByRole('tab', { name: 'Set up' }).press('ArrowRight');
  await expect(page.locator('#view-run')).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Run/ })).toBeFocused();
  await page.click('#reset');
  await expect(page.locator('#view-setup')).toBeVisible();
});

test('the Results tab is last and holds the delivery numbers; a button offers it when every item has finished', async ({ page }) => {
  await open(page);
  const tabNames = await page.getByRole('tab').allTextContents();
  expect(tabNames.map((t) => t.trim().split(' ')[0])).toEqual(['Intro', 'Set', 'Run', 'Results', 'Audit', 'Settings']);
  await page.click('#run');
  await expect(page.locator('#see-results-row')).toBeHidden();
  await expect.poll(async () => { await approveAll(page); return page.locator('#see-results-row').isVisible(); }).toBe(true);
  const banner = await page.locator('#see-results-row').boundingBox();
  const tabStrip = await page.locator('[role=tablist]').boundingBox();
  expect(banner.y + banner.height).toBeLessThanOrEqual(tabStrip.y); // at the top of the page, above the tabs
  await page.getByRole('button', { name: 'See the results' }).click();
  await expect(page.getByRole('tab', { name: 'Results' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#see-results-row')).toBeHidden(); // already there
  await page.getByRole('tab', { name: 'Run' }).click();
  await expect(page.locator('#see-results-row')).toBeVisible(); // and it is back on the other tabs
  await expect(page.locator('#m-shipped')).toHaveText('3/4');
  await page.getByRole('tab', { name: 'Results' }).click();
  await expect(page.locator('#save-row')).toBeVisible();
});

test('the requests section sits below the team and lists what each item will build', async ({ page }) => {
  await open(page);
  const items = page.locator('#request-list li');
  await expect(items).toHaveCount(4);
  await expect(items.first()).toContainText('Discount code (with a self-fix)');
  await expect(items.first()).toContainText('POST /orders/:id/discount');
  await expect(items.nth(3)).toContainText('Discount validation (with a security fix)');
  await expect(page.locator('#recorded-note')).toContainText('4 work items run together');
  const [team, reqs] = await Promise.all([page.locator('#panel-body').boundingBox(), page.locator('#req-title').boundingBox()]);
  expect(reqs.y).toBeGreaterThan(team.y);
  await page.selectOption('#scenario', 'conflict');
  await expect(page.locator('#request-list li').first()).toContainText('Free shipping over $100');
});

test('clarifier: a vague request asks a question, the answer is kept while other lanes redraw, and it lands in the audit trail', async ({ page }) => {
  const errors = await open(page);
  await page.selectOption('#scenario', 'clarify');
  await page.click('#run');
  const card = page.locator('#queue-list li.clarify');
  await expect(card).toBeVisible();
  await expect(card.locator('input')).toHaveCount(2);
  await expect(page.locator('#queue-note')).toContainText(/answer/i);
  // The other lane keeps working while this one waits.
  await expect(page.locator('.lane').nth(1).locator('.lane-status')).not.toHaveText('waiting');
  const first = card.locator('input').first();
  await first.click();
  await first.pressSequentially('Flat amount', { delay: 120 });
  await expect(first).toBeFocused();
  await expect(first).toHaveValue('Flat amount'); // not wiped by redraws caused by the other lane
  await first.press('Enter');
  await expect(card).toHaveCount(0);
  await expect(page.locator('.lane').first().locator('.lane-status')).not.toHaveText(/waiting for answers/i);
  await expect(page.locator('#queue-list li:not(.clarify) button[data-act=approve]')).toHaveCount(2, { timeout: 30000 }); // both items have reached the gate
  await approveAll(page);
  await expect(page.locator('#see-results-row')).toBeVisible({ timeout: 30000 });
  await page.getByRole('tab', { name: 'Audit trail' }).click();
  await expect(page.locator('#audit-table tbody')).toContainText('Clarifier agent');
  await expect(page.locator('#audit-table tbody')).toContainText('Flat amount');
  expect(errors).toEqual([]);
});

test('clarifier: skipping the questions carries on and is recorded', async ({ page }) => {
  await open(page);
  await page.selectOption('#scenario', 'clarify');
  await page.click('#run');
  await page.getByRole('button', { name: /^Skip the questions/ }).click();
  await expect(page.locator('#queue-list li.clarify')).toHaveCount(0);
  await expect(page.locator('#queue-list li:not(.clarify) button[data-act=approve]')).toHaveCount(2, { timeout: 30000 }); // both items have reached the gate
  await approveAll(page);
  await expect(page.locator('#see-results-row')).toBeVisible({ timeout: 30000 });
  await page.getByRole('tab', { name: 'Audit trail' }).click();
  await expect(page.locator('#audit-table tbody')).toContainText('skipped the questions');
});

test('narrator: off by default, then one plain sentence per moment, remembered, and cleared on Reset', async ({ page }) => {
  await open(page);
  await expect(page.locator('#narrator')).toBeHidden();
  await page.check('#narrator-on');
  await page.click('#run');
  await expect(page.locator('#narrator')).toBeVisible();
  await expect(page.locator('#narrator-text')).toContainText(/:/);
  await expect(page.locator('#narrator-text')).toContainText(/tests|plan|coding|review|call|ships/i);
  const seen = new Set();
  for (let i = 0; i < 40 && seen.size < 3; i++) { seen.add(await page.locator('#narrator-text').innerText()); await page.waitForTimeout(250); }
  expect(seen.size).toBeGreaterThanOrEqual(2); // it moves with the story
  await page.click('#reset');
  await expect(page.locator('#narrator')).toBeHidden();
  await page.reload();
  await expect(page.locator('#narrator-on')).toBeChecked();
  await page.uncheck('#narrator-on');
  await page.reload();
  await expect(page.locator('#narrator-on')).not.toBeChecked();
});

test('narrator: the strip is not a live region, so screen readers are not told twice', async ({ page }) => {
  await open(page);
  await expect(page.locator('#narrator')).not.toHaveAttribute('aria-live', /.+/);
  await expect(page.locator('#narrator')).not.toHaveAttribute('role', /status|alert|log/);
});

test('failure injection: arming a failure from the presenter bar breaks the first item once', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?present=1');
  await page.selectOption('#speed', '4');
  await page.selectOption('#pr-inject', 'security');
  await expect(page.locator('#armed')).toBeVisible();
  await expect(page.locator('#armed-text')).toContainText(/security finding/i);
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.click('#run');
  await expect(page.locator('#armed')).toBeHidden(); // used up by the run
  await expect(page.locator('#pr-inject')).toHaveValue('none');
  await expect(page.locator('.lane').first().locator('h3')).toContainText('(injected failure)');
  await expect(page.locator('.lane').first().locator('.lane-status')).toHaveText('stopped', { timeout: 30000 });
  await expect(page.locator('.lane').nth(1).locator('h3')).not.toContainText('injected');
  await page.click('#reset');
  await page.click('#run');
  await expect(page.locator('.lane').first().locator('h3')).not.toContainText('injected'); // one run only
  expect(errors).toEqual([]);
});

test('failure injection: a rejected deploy is rejected at the gate after the item passes everything', async ({ page }) => {
  await page.goto('/?present=1');
  await page.selectOption('#speed', '4');
  await page.selectOption('#pr-inject', 'reject');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.click('#run');
  await expect(page.locator('.lane').first().locator('.lane-status')).toHaveText('stopped by you', { timeout: 40000 });
  await expect(page.locator('.lane').first().locator('.lane-status')).toBeVisible();
  await expect(page.locator('.lane').nth(1).locator('.lane-status')).not.toHaveText('stopped by you');
});

test('failure injection: a live run says it cannot be armed and still goes ahead', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true, policy: { maxFixes: 2, securityBlocksOn: 'high', approvals: 1, maxParallel: 4 } } }));
  await page.route('**/api/settings', (r) => r.fulfill({ status: 404, body: '' }));
  await page.route('**/api/batch', (r) => r.fulfill({ status: 503, json: { error: 'stubbed' } }));
  await page.route('**/api/run', (r) => r.fulfill({ status: 503, json: { error: 'stubbed' } }));
  await page.goto('/?present=1');
  await page.selectOption('#pr-inject', 'tests');
  await page.check('#live-radio');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.click('#run');
  await expect(page.locator('#announcer')).toContainText(/Armed failures only work on recorded runs/);
  await expect(page.locator('#armed')).toBeHidden();
});

test('rollback drill: a shipped item can be rolled back through the same pipeline and approval, and Results says how long it took', async ({ page }) => {
  const errors = await open(page);
  await page.click('#run');
  await expect(page.locator('#queue-list button[data-act=approve]')).toHaveCount(3, { timeout: 40000 });
  await approveAll(page);
  await expect(page.locator('#see-results-row')).toBeVisible({ timeout: 40000 });
  await page.getByRole('tab', { name: 'Run' }).click();
  // Only shipped items offer it.
  await expect(page.locator('.lane-rollback button:visible')).toHaveCount(3);
  await page.getByRole('button', { name: 'Something broke, roll back: Order cancellation' }).click();
  await expect(page.locator('.lane')).toHaveCount(5);
  await expect(page.locator('.lane').last().locator('h3')).toHaveText('Revert: Order cancellation');
  await expect(page.getByRole('button', { name: /roll back: Order cancellation/ })).toHaveCount(0); // once only
  await expect(page.locator('.lane').last().locator('.lane-rollback button')).toBeHidden(); // a revert is not rolled back again
  // The revert waits for a person like any other item.
  await expect(page.locator('#queue-list li:has(button[data-act=approve])')).toHaveCount(1, { timeout: 30000 });
  await expect(page.locator('#queue-list .who')).toContainText('Revert: Order cancellation');
  await approveAll(page);
  await expect(page.locator('.lane').last().locator('.lane-status')).toHaveText('shipped', { timeout: 30000 });
  await page.getByRole('tab', { name: 'Results' }).click();
  await expect(page.locator('#rollbacks')).toBeVisible();
  await expect(page.locator('#rollbacks-body')).toContainText('Order cancellation');
  await expect(page.locator('#rollbacks-body')).toContainText(/\d+s of agent work/);
  await page.getByRole('tab', { name: 'Audit trail' }).click();
  await expect(page.locator('#audit-table tbody')).toContainText('opened to undo "Order cancellation"');
  expect(errors).toEqual([]);
});

test('rollback drill: Reset clears the revert item, and a new run starts clean', async ({ page }) => {
  await open(page);
  await page.selectOption('#scenario', 'clarify');
  await page.click('#run');
  await page.getByRole('button', { name: /^Skip the questions/ }).click();
  await expect(page.locator('#queue-list button[data-act=approve]')).toHaveCount(2, { timeout: 40000 });
  await approveAll(page);
  await expect(page.locator('#see-results-row')).toBeVisible({ timeout: 40000 });
  await page.getByRole('tab', { name: 'Run' }).click();
  await page.getByRole('button', { name: /roll back: Order cancellation/ }).click();
  await expect(page.locator('.lane')).toHaveCount(3);
  await page.click('#reset');
  await page.click('#run');
  await expect(page.locator('.lane')).toHaveCount(2);
  await expect(page.locator('.lane-rollback button:visible')).toHaveCount(0);
});

test('shortcuts: ? opens the list and Escape closes it, number keys change tab, keys do nothing while typing', async ({ page }) => {
  const errors = await open(page, 'intro');
  await page.keyboard.press('?');
  await expect(page.locator('#shortcuts')).toBeVisible();
  await expect(page.locator('#shortcuts-body tr')).not.toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#shortcuts')).toBeHidden();
  await page.keyboard.press('4');
  await expect(page.getByRole('tab', { name: 'Results' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.locator('#request-list').scrollIntoViewIfNeeded();
  await page.selectOption('#scenario', 'three');
  await page.evaluate(() => document.getElementById('requirement').removeAttribute('hidden'));
  await page.locator('#requirement').focus();
  await page.keyboard.type('a x 3 s ?');
  await expect(page.locator('#shortcuts')).toBeHidden();
  await expect(page.getByRole('tab', { name: 'Set up' })).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});

test('shortcuts: S starts the run, A approves the first waiting item, X rejects the next', async ({ page }) => {
  const errors = await open(page);
  await page.keyboard.press('s');
  await expect(page.getByRole('tab', { name: /^Run/ })).toHaveAttribute('aria-selected', 'true');
  const buttons = page.locator('#queue-list button[data-act=approve]');
  await expect(buttons.first()).toBeVisible();
  const first = await page.locator('#queue-list li .who').first().textContent();
  await page.keyboard.press('a');
  await expect(page.locator('#queue-list li .who').filter({ hasText: first })).toHaveCount(0); // it left the queue
  await expect(buttons.first()).toBeVisible(); // another item reaches the gate
  await page.keyboard.press('x');
  // X rejects whichever item is first in the queue. Another item can reach the gate and reorder the queue just before the
  // key press, so do not assume which one: exactly one item ends as stopped by you. (The announcer line is no use here,
  // a later "needs your approval" message can replace it.)
  await expect(page.locator('.lane-status', { hasText: 'stopped by you' })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('shortcuts: A with nothing waiting says so and changes nothing', async ({ page }) => {
  await open(page);
  await page.keyboard.press('a');
  await expect(page.locator('#announcer')).toHaveText('Nothing is waiting for you.');
});

// A stand-in speech engine: no voices at first (as in Edge), then some arrive; it records what it was asked to say.
const FAKE_SPEECH = () => {
  const calls = [];
  const listeners = [];
  const synth = {
    paused: false, voices: [],
    getVoices() { return this.voices; },
    speak(u) { calls.push({ say: u.text, lang: u.lang }); },
    cancel() { calls.push({ cancel: true }); }, resume() {},
    addEventListener(n, fn) { if (n === 'voiceschanged') listeners.push(fn); },
  };
  window.SpeechSynthesisUtterance = function (t) { this.text = t; };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.__speech = { calls, giveVoices() { synth.voices = [{ name: 'Test', lang: 'en-US', localService: true }]; listeners.forEach((f) => f()); } };
};

test('read aloud: shown only once the browser has a voice, speaks the narrator, and stops on Reset', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await open(page);
  await expect(page.locator('#speak-label')).toBeHidden(); // no voices yet
  await page.evaluate(() => window.__speech.giveVoices());
  await expect(page.locator('#speak-label')).toBeVisible();
  await page.check('#narrator-on');
  await page.check('#narrator-speak');
  await page.getByRole('button', { name: 'Run pipeline' }).click();
  await expect.poll(() => page.evaluate(() => window.__speech.calls.filter((c) => c.say).length)).toBeGreaterThan(0);
  const spoken = await page.evaluate(() => window.__speech.calls.find((c) => c.say));
  expect(spoken.say).toMatch(/:/);
  expect(spoken.lang).toBe('en');
  await page.evaluate(() => { window.__speech.calls.length = 0; });
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect.poll(() => page.evaluate(() => window.__speech.calls.some((c) => c.cancel))).toBe(true);
});

test('read aloud: a browser with no speech support hides the option and still runs', async ({ page }) => {
  await page.addInitScript(() => { delete window.SpeechSynthesisUtterance; Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true }); });
  const errors = await open(page);
  await expect(page.locator('#speak-label')).toBeHidden();
  await page.check('#narrator-on');
  await page.getByRole('button', { name: 'Run pipeline' }).click();
  await expect(page.locator('#narrator-text')).toContainText(/:/);
  expect(errors).toEqual([]);
});

test('print: only the page content shows, as a light document, whatever the screen theme', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: 'Results' }).click();
  await expect(page.locator('[data-print]:visible')).toHaveCount(1);
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  await expect(page.locator('header.top')).toBeHidden();
  await expect(page.locator('.tabs')).toBeHidden();
  await expect(page.locator('#view-results [data-print]')).toBeHidden();
  await expect(page.locator('#shipped')).toBeVisible();
  const colors = await page.evaluate(() => ({ bg: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.querySelector('#shipped h2')).color }));
  expect(colors.bg).toBe('rgb(255, 255, 255)');
  expect(colors.text).toBe('rgb(0, 0, 0)');
});

test('print: the Print button on Results and Audit trail calls the browser print', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await page.getByRole('tab', { name: 'Results' }).click();
  await page.locator('#view-results [data-print]').click();
  await page.getByRole('tab', { name: 'Audit trail' }).click();
  await page.locator('#view-audit [data-print]').click();
  expect(await page.evaluate(() => window.__printed)).toBe(2);
});

test('live mode on your own project: the page says so, and does not prefill the sample requests', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true, project: { name: 'billing-service', custom: true, testCommand: 'pytest -q', writable: ['app/', 'tests/'], files: 42 } } }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await expect(page.locator('#project-note')).toBeHidden(); // recorded mode shows the sample app
  await page.check('#live-radio');
  await expect(page.locator('#project-note')).toBeVisible();
  await expect(page.locator('#project-note-text')).toContainText('"billing-service" (42 files), not the sample app. Tests run with: pytest -q. Agents may change: app/, tests/.');
  await expect(page.locator('#requirement')).toHaveValue('');
  await expect(page.locator('#requirement')).toHaveAttribute('placeholder', /billing-service/);
  await page.check('input[name=mode][value=recorded]');
  await expect(page.locator('#project-note')).toBeHidden();
});

test('live mode on the sample app: no project note, and the sample requests are prefilled', async ({ page }) => {
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true, project: { name: 'sample-app', custom: false, testCommand: 'node --test', writable: ['src/', 'test/'] } } }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.check('#live-radio');
  await expect(page.locator('#project-note')).toBeHidden();
  await expect(page.locator('#requirement')).not.toHaveValue('');
});

test('status badges: a question or an approval makes the item stand out until the person acts', async ({ page }) => {
  await open(page);
  await page.selectOption('#scenario', 'clarify');
  await page.getByRole('button', { name: 'Run pipeline' }).click();
  const lane = page.locator('.lane').first();
  const badge = lane.locator('.lane-status');
  await expect(badge).toHaveText('has a question for you');
  await expect(badge).toHaveAttribute('data-tone', 'attention');
  await expect(lane).toHaveClass(/needs-you/);
  const border = await lane.evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(border).toBe('2px');
  await page.locator('#queue-list').getByRole('button', { name: /^Skip/ }).click();
  await expect(lane).not.toHaveClass(/needs-you/);
  await expect(badge).toHaveText('needs you'); // next it waits for approval: still attention
  await expect(badge).toHaveAttribute('data-tone', 'attention');
  await approveAll(page);
  await expect(badge).toHaveText('shipped', { timeout: 30000 });
  await expect(badge).toHaveAttribute('data-tone', 'good');
  await expect(lane).not.toHaveClass(/needs-you/);
});

test('a finished item can be stepped through with the keyboard and shows the state a replay had then', async ({ page }) => {
  const errors = await open(page);
  await page.click('#run');
  await expect.poll(async () => { await approveAll(page); return page.locator('#m-shipped').textContent(); }).toBe('3/4');
  const lane = page.locator('.lane').first();
  const slider = lane.getByRole('slider', { name: /^Timeline:/ });
  await expect(slider).toBeVisible();
  await expect(lane.locator('.lane-status')).toHaveText('shipped');
  await expect(lane.locator('.scrub-now')).toContainText('finished item');
  const total = Number(await slider.getAttribute('max'));
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(slider).toHaveAttribute('aria-valuetext', /Start, before any event/);
  await expect(lane.locator('.lane-status')).toHaveText('waiting');
  await expect(lane.locator('.timeline li.done')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuetext', `Event 1 of ${total}: Request started`);
  await expect(lane.locator('li[data-id=requirement]')).toHaveClass(/running/);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(slider).toHaveValue('1');
  await page.keyboard.press('End');
  await expect(lane.locator('.lane-status')).toHaveText('shipped');
  await expect(slider).toHaveAttribute('aria-valuetext', new RegExp(`Event ${total} of ${total}`));
  // Going back and using the button returns to the finished item
  await page.keyboard.press('Home');
  await lane.getByRole('button', { name: 'Back to the end' }).click();
  await expect(lane.locator('.lane-status')).toHaveText('shipped');
  await expect(slider).toBeFocused();
  expect(errors).toEqual([]);
});

test('an approved live item can be downloaded as a patch, and a branch asks first (mocked server)', async ({ page }) => {
  const ev = (o) => `data: ${JSON.stringify(o)}\n\n`;
  const STAGES = ['planner', 'coder', 'tester', 'security'];
  const body = STAGES.flatMap((stage, i) => [ev({ at: i * 10, type: 'stage', stage, status: 'running' }), ev({ at: i * 10 + 5, type: 'stage', stage, status: 'done' })]).join('')
    + ev({ at: 60, type: 'gate', stage: 'deployer', status: 'waiting' }) + ev({ at: 70, type: 'gate', stage: 'deployer', status: 'approved' }) + ev({ at: 80, type: 'end', outcome: 'deployed' });
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true, project: { name: 'x', custom: false, targets: ['patch', 'branch'] } } }));
  const sent = [];
  await page.route('**/api/ship', (r) => {
    const req = r.request().postDataJSON();
    sent.push(req);
    r.fulfill({ json: req.target === 'patch' ? { target: 'patch', filename: 'factory-change.patch', patch: 'diff --git a/src/a.js b/src/a.js\n', files: ['src/a.js'] } : { target: 'branch', branch: 'factory/add-x-1', commit: 'abc', files: ['src/a.js'] } });
  });
  await page.route('**/api/run', (r) => r.fulfill({ status: 200, contentType: 'text/event-stream', body }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Set up' }).click();
  await page.selectOption('#speed', '4');
  await page.check('#live-radio');
  await page.fill('#requirement', 'Add x');
  await page.click('#run');
  await page.getByRole('tab', { name: 'Results' }).click();
  const patch = page.getByRole('button', { name: /Download a patch for/ });
  await expect(patch).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), patch.click()]);
  expect(download.suggestedFilename()).toBe('factory-change.patch');
  await expect(page.locator('[data-ship-note]')).toContainText('Patch downloaded');
  // The branch option asks first: dismissing the question sends nothing.
  page.once('dialog', (d) => d.dismiss());
  await page.getByRole('button', { name: /to a new git branch/ }).click();
  expect(sent.map((s) => s.target)).toEqual(['patch']);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /to a new git branch/ }).click();
  await expect(page.locator('[data-ship-note]')).toContainText('factory/add-x-1');
  expect(sent[1]).toEqual({ target: 'branch', confirm: true });
  // Spanish, and no sideways scrolling at 320px.
  await page.setViewportSize({ width: 320, height: 800 });
  await page.getByLabel('Language').selectOption('es');
  await expect(page.getByRole('button', { name: /Descargar un parche para/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
