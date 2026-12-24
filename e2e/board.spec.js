import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
async function scan(page, label) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const summary = violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s), e.g. ${v.nodes[0].target.join(' ')}`);
  expect(summary, `axe violations ${label}`).toEqual([]);
}

async function start(page) {
  await page.goto('/');
  await page.selectOption('#speed', '4');
  await page.uncheck('#motion'); // settled colors for the scans
  await page.getByRole('tab', { name: 'Run' }).click(); // the view switch lives on the Run tab
  await page.click('#view-board');
}
const board = (page) => page.locator('#board');
const inColumn = (page, col) => board(page).locator(`.board-col[data-col=${col}] .board-card`);

// Presses a card button with the keyboard. The board redraws as items move, so retry until the card has moved on.
async function pressOnCard(page, col, act, leaveTo) {
  let lane = null;
  await expect.poll(async () => {
    if (lane === null) {
      const b = board(page).locator(`.board-col[data-col=${col}] button[data-act=${act}]:not([disabled])`).first();
      if (await b.count() === 0) return 'waiting for a card';
      lane = await b.getAttribute('data-lane');
    }
    const card = board(page).locator(`.board-card[data-lane="${lane}"]`);
    if ((await card.getAttribute('data-column')) === leaveTo) return 'moved';
    // The button is gone once the decision was taken (the card then waits for the deploy to finish): do not wait for it.
    const focused = await card.locator(`button[data-act=${act}]`).focus({ timeout: 1000 }).then(() => true, () => false);
    if (focused) await page.keyboard.press('Enter');
    return 'pressed';
  }, { timeout: 30_000 }).toBe('moved');
  return lane;
}

test('the Board is an alternative to the lanes, remembered between visits', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Run' }).click();
  await expect(page.locator('#lanes')).toBeVisible();
  await expect(board(page)).toBeHidden();
  await page.getByRole('button', { name: 'Board' }).click();
  await expect(board(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await page.getByRole('tab', { name: 'Run' }).click();
  await expect(board(page)).toBeVisible();
  await page.getByRole('button', { name: 'Lanes' }).click();
  await expect(page.locator('#lanes')).toBeVisible();
  await expect(board(page)).toBeHidden();
});

test('cards move across the columns; approve and reject work from a card with the keyboard; opening a card shows its lane', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await start(page);
  await page.click('#run');
  // Eight labelled columns, as lists.
  await expect(board(page).getByRole('list')).toHaveCount(8);
  await expect(board(page).getByRole('list', { name: /^Approval, \d+ items?$/ })).toHaveCount(1);
  // Items reach the approval column on their own.
  await expect(inColumn(page, 'approval').first()).toBeVisible();
  await expect(inColumn(page, 'approval').first().locator('.board-status')).toHaveText('needs you');
  await expect(inColumn(page, 'approval').first()).toHaveClass(/needs-you/);
  // Reject one with the keyboard, then approve another.
  const rejected = await pressOnCard(page, 'approval', 'reject', 'stopped');
  await expect(inColumn(page, 'stopped').locator('.board-status').first()).toHaveText('stopped by you');
  const approved = await pressOnCard(page, 'approval', 'approve', 'shipped');
  expect(approved).not.toBe(rejected);
  await expect(board(page).locator(`.board-card[data-lane="${approved}"] .board-status`)).toHaveText('shipped');
  // Open the shipped card: the lane detail appears, and the card follows the scrubber.
  await board(page).locator(`.board-card[data-lane="${approved}"] button[data-act=open]`).press('Enter');
  const lane = page.locator('.lane.opened');
  await expect(lane).toBeVisible();
  await expect(page.locator('.lane:not(.opened)').first()).toBeHidden();
  await expect(lane.locator('.lane-detail')).toBeVisible();
  const slider = lane.locator('input[type=range]');
  await expect(slider).toBeVisible();
  await slider.fill('0');
  await expect(board(page).locator(`.board-card[data-lane="${approved}"]`)).toHaveAttribute('data-column', 'request');
  await lane.locator('.scrub-back').click();
  await expect(board(page).locator(`.board-card[data-lane="${approved}"]`)).toHaveAttribute('data-column', 'shipped');
  await page.locator('#board-close').press('Enter');
  await expect(page.locator('#lanes')).toBeHidden();
  await expect(board(page).locator(`button[data-act=open][data-lane="${approved}"]`)).toBeFocused();
  expect(errors).toEqual([]);
});

test('the same run shows the same status on the card and on the lane', async ({ page }) => {
  await start(page);
  await page.click('#run');
  await expect(inColumn(page, 'approval').first()).toBeVisible();
  const lane = await inColumn(page, 'approval').first().getAttribute('data-lane');
  await page.click('#view-lanes');
  await expect(page.locator(`.lane[data-lane="${lane}"] .lane-status`)).toHaveText('needs you');
});

for (const [name, language, label] of [['English', null, 'in English'], ['Spanish', 'es', 'in Spanish']]) {
  test(`no accessibility violations on the board ${label}`, async ({ page }) => {
    await start(page);
    await page.click('#run');
    await expect(inColumn(page, 'approval').first()).toBeVisible();
    if (language) {
      await page.getByLabel('Language').selectOption(language);
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(board(page).locator('.board-col[data-col=approval] .board-col-title')).toContainText('Aprobación');
    }
    await page.waitForTimeout(400);
    await scan(page, `on the board (${name})`);
  });
}

test('at 320px the page does not scroll sideways; the columns scroll inside the board', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await start(page);
  await page.click('#run');
  await expect(inColumn(page, 'approval').first()).toBeVisible();
  const m = await page.evaluate(() => {
    const c = document.querySelector('.board-cols');
    return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, inner: c.scrollWidth - c.clientWidth };
  });
  expect(m.page).toBeLessThanOrEqual(0);
  expect(m.inner).toBeGreaterThan(0);
});

// The board used to open on four empty columns while the waiting items sat in Approval, off to the right.
for (const lang of ['en', 'es']) {
  test(`items waiting for approval are visible on the board without scrolling it (${lang})`, async ({ page }) => {
    if (lang === 'es') await page.addInitScript(() => localStorage.setItem('sf-lang', 'es'));
    await page.goto('/');
    await page.selectOption('#speed', '4');
    await page.click('#tab-run');
    await page.click('#view-board');
    await page.click('#run');
    const card = inColumn(page, 'approval').first();
    await expect(card).toBeVisible();
    // Measured in one step, because the board redraws as items move. The card is fully inside the scrolling board
    // (not hidden to its right or left), and the empty columns are slimmer than a column with a card.
    await expect.poll(() => page.evaluate(() => {
      const box = document.querySelector('#board .board-cols').getBoundingClientRect();
      const card = document.querySelector('#board .board-col[data-col=approval] .board-card')?.getBoundingClientRect();
      const empty = document.querySelector('#board .board-col.is-empty')?.getBoundingClientRect();
      const busy = document.querySelector('#board .board-col:not(.is-empty)')?.getBoundingClientRect();
      if (!card || !empty || !busy) return 'not drawn yet';
      return card.left >= box.left - 1 && card.right <= box.right + 1 && empty.width < busy.width ? 'ok' : `card ${card.left}-${card.right} in ${box.left}-${box.right}, empty ${empty.width}, busy ${busy.width}`;
    })).toBe('ok');
  });
}
