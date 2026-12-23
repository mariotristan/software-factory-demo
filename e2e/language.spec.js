import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function scan(page, label) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const summary = violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s), e.g. ${v.nodes[0].target.join(' ')}`);
  expect(summary, `axe violations ${label}`).toEqual([]);
}

// Items reach the approval gate at different times: keep approving what waits until every item has finished.
const approveAll = (page) => expect.poll(async () => {
  await page.evaluate(() => document.querySelectorAll('#queue-list button[data-act=approve]:not([disabled])').forEach((b) => b.click()));
  return page.locator('#see-results-row').isVisible();
}).toBe(true);

const spanish = (page) => page.getByLabel('Language').selectOption('es');

test('the page speaks English by default, even when the browser prefers Spanish', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'es-ES', storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto('/?tour=0');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('button', { name: 'Run pipeline' })).toBeVisible();
  await expect(page.getByLabel('Language')).toHaveValue('en');
  await context.close();
});

test('switching to Spanish changes the whole page live, sets <html lang>, and survives a reload', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.selectOption('#speed', '4');
  await spanish(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.getByRole('button', { name: 'Ejecutar flujo' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Preparación' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Auditoría' })).toBeVisible();
  await expect(page.locator('#what-title')).toHaveText('¿Qué es una fábrica de software?');
  await expect(page.locator('h1')).toContainText('Fábrica de software');
  await expect(page).toHaveTitle(/Fábrica de software/);
  await expect(page.locator('.skip-link')).toHaveText('Saltar al contenido');
  expect(await page.evaluate(() => localStorage.getItem('sf-lang'))).toBe('es');

  await page.getByRole('tab', { name: 'Preparación' }).click();
  await expect(page.locator('#panel-title')).toHaveText('Conoce al equipo');
  await expect(page.locator('.team-card[data-stage=tester] .tn')).toHaveText('Pruebas');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.getByLabel('Idioma')).toHaveValue('es');
  await expect(page.getByRole('button', { name: 'Ejecutar flujo' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a run in Spanish: statuses, the approval card, narrator and results are Spanish, and switching back needs no reload', async ({ page }) => {
  await page.goto('/');
  await page.selectOption('#speed', '4');
  await spanish(page);
  await page.check('#narrator-on');
  await page.getByRole('button', { name: 'Ejecutar flujo' }).click();
  await expect(page.locator('#narrator-text')).toContainText(/:/);
  await expect(page.locator('#narrator-text')).toContainText(/agente|pruebas|solicitud|persona|Todo/);
  await expect(page.locator('#queue')).toBeVisible();
  await expect(page.locator('#queue-title')).toHaveText('Te esperan');
  await expect(page.getByRole('button', { name: /^Aprobar despliegue:/ }).first()).toBeVisible();
  await expect(page.locator('.lane-status').first()).toHaveText('te necesita');
  await expect(page.locator('#tab-badge')).toContainText('en espera');
  // back to English while the run is on screen: no reload, the same items, new words
  await page.getByLabel('Idioma').selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('button', { name: /^Approve deploy:/ }).first()).toBeVisible();
  await expect(page.locator('.lane-status').first()).toHaveText('needs you');
  await expect(page.locator('.lane')).toHaveCount(4);
  await spanish(page);
  await approveAll(page);
  await expect(page.locator('#see-results-row')).toContainText('Todos los elementos han terminado.');
  await page.getByRole('tab', { name: 'Resultados' }).click();
  await expect(page.locator('#shipped-headline')).toContainText(/elementos publicados/);
  await expect(page.locator('#m-time-note')).toContainText('en paralelo');
  await page.getByRole('tab', { name: 'Auditoría' }).click();
  await expect(page.locator('#audit-table tbody')).toContainText('Agente probador');
  await expect(page.locator('#audit-rules')).toContainText('Nada se publica hasta que una persona lo apruebe.');
});

test('read aloud speaks in the chosen language', async ({ page }) => {
  await page.addInitScript(() => {
    const calls = [];
    const synth = { paused: false, voices: [{ name: 'Test', lang: 'es-ES', localService: true }], getVoices() { return this.voices; }, speak(u) { calls.push({ lang: u.lang, say: u.text }); }, cancel() {}, resume() {}, addEventListener() {} };
    window.SpeechSynthesisUtterance = function (t) { this.text = t; };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    window.__calls = calls;
  });
  await page.goto('/');
  await page.selectOption('#speed', '4');
  await spanish(page);
  await page.check('#narrator-on');
  await page.check('#narrator-speak');
  await page.getByRole('button', { name: 'Ejecutar flujo' }).click();
  await expect.poll(() => page.evaluate(() => window.__calls.length)).toBeGreaterThan(0);
  const first = await page.evaluate(() => window.__calls[0]);
  expect(first.lang).toBe('es');
  expect(first.say).toMatch(/agente|persona|solicitud|pruebas/);
});

test('Spanish settings, tour and shortcuts dialog are translated too', async ({ page }) => {
  await page.goto('/');
  await spanish(page);
  await page.getByRole('tab', { name: 'Ajustes' }).click();
  await expect(page.locator('#settings-title')).toHaveText('Ajustes');
  await expect(page.locator('#settings-form legend').first()).toHaveText('Reglas de la fábrica');
  await expect(page.locator('#settings-save')).toHaveText('Guardar');
  await expect(page.locator('#settings-note')).toContainText('factory.config.json');
  await page.locator('#settings-search').fill('modelo');
  await expect(page.locator('#settings-filter-count')).toContainText('coinciden con tu búsqueda');
  await page.getByRole('button', { name: 'Atajos' }).click();
  await expect(page.locator('#shortcuts-title')).toHaveText('Atajos de teclado');
  await expect(page.locator('#shortcuts-body')).toContainText('Aprobar el primer elemento');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Recorrido' }).click();
  await expect(page.locator('#tour-title')).toHaveText('Empieza con una solicitud');
  await expect(page.locator('#tour-count')).toHaveText('Paso 1 de 4');
  await page.getByLabel('Idioma').selectOption('en').catch(() => {}); // the dialog is modal; closing is enough
});

test('presenter mode shows the steps in Spanish', async ({ page }) => {
  await page.goto('/?present=1');
  await spanish(page);
  await expect(page.locator('#pr-title')).toHaveText('Conoce al equipo');
  await expect(page.locator('#pr-count')).toHaveText('Paso 1 de 5');
  await expect(page.locator('#pr-next')).toHaveText('Siguiente');
  await page.locator('#pr-next').click();
  await expect(page.locator('#pr-title')).toHaveText('Prepara la escena');
});

test('no automated accessibility violations in Spanish (intro, set up, run, results, settings)', async ({ page }) => {
  await page.goto('/');
  await page.selectOption('#speed', '4');
  await page.uncheck('#motion');
  await spanish(page);
  await scan(page, 'on the Spanish intro');
  await page.getByRole('tab', { name: 'Preparación' }).click();
  await scan(page, 'on the Spanish set up tab');
  await page.getByRole('button', { name: 'Ejecutar flujo' }).click();
  await expect(page.locator('#queue')).toBeVisible();
  await scan(page, 'in Spanish while items wait for approval');
  await approveAll(page);
  await page.getByRole('tab', { name: 'Resultados' }).click();
  await scan(page, 'on the Spanish results tab');
  await page.getByRole('tab', { name: 'Auditoría' }).click();
  await scan(page, 'on the Spanish audit tab');
  await page.getByRole('tab', { name: 'Ajustes' }).click();
  await scan(page, 'on the Spanish settings tab');
});

test('at 320px wide in Spanish nothing scrolls sideways, on any tab', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');
  await page.selectOption('#speed', '4');
  await spanish(page);
  const wide = () => page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > vw && e.getBoundingClientRect().width > 0)
      .slice(0, 8).map((e) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${String(e.className).slice(0, 30)} right=${Math.round(e.getBoundingClientRect().right)}`);
    return { overflow: document.documentElement.scrollWidth - vw, wide };
  });
  const check = async (label) => {
    const { overflow, wide: list } = await wide();
    expect(overflow, `${label}: wider than the screen: ${list.join(' | ')}`).toBeLessThanOrEqual(0);
  };
  await check('intro');
  await page.getByRole('tab', { name: 'Preparación' }).click();
  await check('set up');
  await page.getByRole('button', { name: 'Ejecutar flujo' }).click();
  await expect(page.locator('#queue')).toBeVisible();
  await check('run');
  await approveAll(page);
  await page.getByRole('tab', { name: 'Resultados' }).click();
  await check('results');
  await page.getByRole('tab', { name: 'Auditoría' }).click();
  await check('audit trail');
  await page.getByRole('tab', { name: 'Ajustes' }).click();
  await check('settings');
});
