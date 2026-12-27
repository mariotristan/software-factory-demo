import { test, expect } from '@playwright/test';
import { DEFAULT_SETTINGS } from '../web/settings.js';

// With a provider other than Anthropic, the agents' model setting shows (and offers) that provider's own model.
// Both /api/status and /api/settings are stand-ins, so nothing here reads or writes the real config file.
async function azure(page, provider = { type: 'azure-openai', model: 'gpt-5.4-mini', ready: true }, models = []) {
  await page.route('**/api/provider/models', (r) => r.fulfill({ json: { models } }));
  await page.route('**/api/status', (r) => r.fulfill({ json: { live: true, provider } }));
  await page.route('**/api/settings', (r) => r.fulfill({ json: { settings: DEFAULT_SETTINGS, defaults: DEFAULT_SETTINGS, canEdit: true } }));
}

test('another provider: the model field offers only that provider\'s model, with an explanation', async ({ page }) => {
  await azure(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  const select = page.locator('#f-agents-coder-model');
  await expect(select.locator('option')).toHaveCount(1);
  await expect(select).toHaveText('gpt-5.4-mini');
  await expect(page.locator('[data-field="agents.coder.model"]')).toContainText('factory.config.json');
  await expect(page.locator('#policy-list')).toContainText('Every agent uses gpt-5.4-mini');
  await expect(page.locator('.team-card[data-stage=coder] .tm')).toContainText('gpt-5.4-mini');
});

test('another provider: the explanation follows the language and the page does not scroll sideways at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await azure(page);
  await page.goto('/');
  await page.getByLabel('Language').selectOption('es');
  await page.getByRole('tab', { name: 'Ajustes' }).click();
  await expect(page.locator('[data-field="agents.coder.model"]')).toContainText('el proveedor de modelos');
  await expect(page.locator('#f-agents-coder-model')).toHaveText('gpt-5.4-mini');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('Anthropic: the Claude model list and labels are unchanged', async ({ page }) => {
  await azure(page, { type: 'anthropic', model: 'claude-sonnet-5-5', ready: true });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#f-agents-coder-model option')).toHaveCount(4);
  await expect(page.locator('#policy-list')).toContainText('Every agent uses Claude Sonnet 5.5');
});

test('Ollama: the installed models are listed next to the model field, in both languages, without sideways scrolling at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await azure(page, { type: 'ollama', model: 'qwen2.5-coder:7b', ready: true }, ['qwen2.5-coder:7b', 'gemma3:4b']);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Settings' }).click();
  const field = page.locator('[data-field="agents.coder.model"]');
  await expect(field).toContainText('Installed in Ollama: qwen2.5-coder:7b, gemma3:4b.');
  await expect(page.locator('#f-agents-coder-model option')).toHaveCount(1);
  await page.getByLabel('Language').selectOption('es');
  await expect(field).toContainText('Instalados en Ollama: qwen2.5-coder:7b, gemma3:4b.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
