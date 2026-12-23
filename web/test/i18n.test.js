import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { t, setLang, getLang, savedLang, isSupported, translateDom, MESSAGES, LANGUAGES, LANG_KEY, speechLang } from '../i18n.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const en = JSON.parse(read('../i18n/en.json'));
const es = JSON.parse(read('../i18n/es.json'));
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('English and Spanish have exactly the same keys', () => {
  const only = (a, b) => Object.keys(a).filter((k) => !(k in b));
  assert.deepEqual(only(en, es), [], 'in en.json but not es.json');
  assert.deepEqual(only(es, en), [], 'in es.json but not en.json');
});

test('no message is empty, and every language file is flat text', () => {
  for (const [name, file] of [['en', en], ['es', es]]) {
    for (const [k, v] of Object.entries(file)) {
      assert.equal(typeof v, 'string', `${name}:${k} is text`);
      assert.ok(v.trim().length > 0, `${name}:${k} is not empty`);
    }
  }
});

test('Spanish uses the same {placeholders} as English for every message', () => {
  for (const k of Object.keys(en)) assert.deepEqual(placeholders(es[k]), placeholders(en[k]), k);
});

test('a long Spanish message is not just the English one left as it was', () => {
  const same = Object.keys(en).filter((k) => en[k].trim().split(/\s+/).length >= 4 && en[k] === es[k]);
  assert.deepEqual(same, []);
});

test('every language the page offers has a message file, and the selector names are their own', () => {
  for (const l of LANGUAGES) assert.ok(MESSAGES[l.code], l.code);
  assert.equal(LANGUAGES.find((l) => l.code === 'es').name, 'Español');
  assert.equal(speechLang('es'), 'es');
});

test('t fills {placeholders}, falls back to English, then to the key', () => {
  setLang('en', { doc: null });
  assert.equal(t('say.shipped', { title: 'Discount' }), 'Discount shipped.');
  assert.equal(t('no.such.key'), 'no.such.key');
  assert.equal(t('say.shipped'), '{title} shipped.', 'a missing value leaves the placeholder visible');
  setLang('es', { doc: null });
  assert.equal(getLang(), 'es');
  assert.equal(t('say.shipped', { title: 'Descuento' }), 'Descuento se publicó.');
  setLang('en', { doc: null });
});

test('setLang refuses an unknown language, remembers a known one, and sets <html lang>', () => {
  const kept = {};
  const store = { setItem: (k, v) => { kept[k] = v; }, getItem: (k) => kept[k] ?? null };
  const doc = { documentElement: { lang: 'en' } };
  assert.equal(setLang('xx', { store, doc }), false);
  assert.equal(getLang(), 'en');
  assert.equal(setLang('es', { store, doc }), true);
  assert.equal(doc.documentElement.lang, 'es');
  assert.equal(kept[LANG_KEY], 'es');
  assert.equal(savedLang(store), 'es');
  setLang('en', { doc: null });
});

test('the default is English whatever was saved or the browser says', () => {
  assert.equal(savedLang({ getItem: () => null }), 'en');
  assert.equal(savedLang({ getItem: () => 'fr' }), 'en');
  assert.equal(savedLang({ getItem: () => { throw new Error('blocked'); } }), 'en');
  assert.equal(savedLang(null), 'en');
  assert.ok(isSupported('es') && !isSupported('fr'));
});

test('translateDom fills text, markup and attributes from the current language', () => {
  const mk = (data, set = {}) => ({ dataset: data, textContent: '', innerHTML: '', attrs: {}, setAttribute(a, v) { this.attrs[a] = v; }, ...set });
  const a = mk({ i18n: 'h.run' }); const b = mk({ i18nHtml: 'intro.p2' }); const c = mk({ i18nAttr: 'aria-label=h.mode;title=h.soundHint' });
  const root = { querySelectorAll: (sel) => ({ '[data-i18n]': [a], '[data-i18n-html]': [b], '[data-i18n-attr]': [c] }[sel] ?? []) };
  setLang('es', { doc: null });
  translateDom(root);
  assert.equal(a.textContent, es['h.run']);
  assert.equal(b.innerHTML, es['intro.p2']);
  assert.deepEqual(c.attrs, { 'aria-label': es['h.mode'], title: es['h.soundHint'] });
  setLang('en', { doc: null });
});

// ---- no missing keys: everything the page asks for exists in en.json ----

// A template such as `stage.${id}.what` becomes a pattern: the ${...} parts match anything.
const keyOf = (tpl) => new RegExp(`^${tpl.split(/\$\{[^}]*\}/).map((p) => p.replace(/[.*+?^$()|[\]\\]/g, '\\$&')).join('.+')}$`);

test('every data-i18n key in index.html exists, and its English default text matches en.json', () => {
  const html = read('../index.html');
  const keys = new Set();
  for (const m of html.matchAll(/data-i18n(?:-html)?="([^"]+)"/g)) keys.add(m[1]);
  for (const m of html.matchAll(/data-i18n-attr="([^"]+)"/g)) for (const pair of m[1].split(';')) keys.add(pair.split('=')[1].trim());
  assert.ok(keys.size > 80, 'the page marks its text for translation');
  for (const k of keys) assert.ok(k in en, `index.html uses "${k}", which en.json does not have`);
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  for (const m of html.matchAll(/<(\w+)\b[^>]*\bdata-i18n(-html)?="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
    if (m[4].includes('<') && !m[2]) continue; // nested markup that is not translated as a whole
    assert.equal(norm(m[4]), norm(en[m[3]]), `the default text of ${m[3]} in index.html drifted from en.json`);
  }
});

test('every t(...) key used in web/*.js exists in en.json', () => {
  const dir = new URL('../', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'i18n.js');
  const missing = [];
  let literals = 0; let dynamic = 0;
  const namespaces = new Set(Object.keys(en).map((k) => k.split('.')[0]));
  for (const f of files) {
    const src = read(`../${f}`);
    for (const m of src.matchAll(/\bt\(\s*'([^']+)'/g)) { literals += 1; if (!(m[1] in en)) missing.push(`${f}: ${m[1]}`); }
    for (const m of src.matchAll(/\bt\(\s*`([^`]+)`/g)) {
      dynamic += 1;
      const re = keyOf(m[1]);
      if (!Object.keys(en).some((k) => re.test(k))) missing.push(`${f}: ${m[1]} (matches no key)`);
    }
    // keys named in a condition or a table, such as t(x ? 'a.b' : 'c.d') or { deployed: 'say.shipped' }
    for (const m of src.matchAll(/'([a-z][A-Za-z]*(?:\.[A-Za-z0-9_:]+)+)'/g)) {
      const k = m[1];
      const known = k in en || Object.keys(en).some((e) => e.startsWith(`${k}.`)); // a full key, or the prefix of a family of keys
      if (namespaces.has(k.split('.')[0]) && !known && !/\.(js|json|svg|css)$/.test(k)) missing.push(`${f}: ${k}`);
    }
  }
  assert.ok(literals > 150 && dynamic > 10, 'the scan found the calls');
  assert.deepEqual([...new Set(missing)], []);
});

test('the presenter steps in steps.json match the English messages (Spanish comes from es.json)', () => {
  const steps = JSON.parse(read('../presenter/steps.json'));
  steps.forEach((s, i) => {
    assert.equal(en[`presenter.step.${i}.title`], s.title, `step ${i + 1} title`);
    s.points.forEach((p, k) => assert.equal(en[`presenter.step.${i}.point.${k}`], p, `step ${i + 1} point ${k + 1}`));
    assert.ok(`presenter.step.${i}.title` in es);
  });
  assert.equal(Object.keys(en).filter((k) => /^presenter\.step\.\d+\.title$/.test(k)).length, steps.length);
});

test('the narrator has the same moments in both languages', () => {
  const moments = (f) => Object.keys(f).filter((k) => k.startsWith('narrator.')).sort();
  assert.deepEqual(moments(es), moments(en));
  assert.ok(moments(en).length >= 17);
});
