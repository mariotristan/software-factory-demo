// A tiny translation module. Messages live in i18n/<lang>.json as flat "key": "text" pairs; {name} marks a
// value that t(key, { name }) fills in. English is the default and the fallback: the page speaks English
// unless the person chose another language (remembered in localStorage), whatever the browser's locale is.
// Agent prompts, model output and recorded run content are not translated and never come through here.
import en from './i18n/en.json' with { type: 'json' };
import es from './i18n/es.json' with { type: 'json' };

export const MESSAGES = { en, es };
// `name` is shown in the selector in its own language; `speech` is the voice language for read-aloud.
export const LANGUAGES = [
  { code: 'en', name: 'English', speech: 'en' },
  { code: 'es', name: 'Español', speech: 'es' },
];
export const DEFAULT_LANG = 'en';
export const LANG_KEY = 'sf-lang';

let lang = DEFAULT_LANG;
const listeners = new Set();

export const isSupported = (code) => Object.hasOwn(MESSAGES, code);
export const getLang = () => lang;
export const speechLang = (code = lang) => LANGUAGES.find((l) => l.code === code)?.speech ?? 'en-US';
// For number and date formatting.
export const localeTag = (code = lang) => speechLang(code);

// The text for a key in the current language, then English, then the key itself (so a gap is visible, never blank).
export function t(key, params) {
  const text = MESSAGES[lang][key] ?? MESSAGES.en[key] ?? key;
  return params ? text.replace(/\{(\w+)\}/g, (m, name) => (params[name] === undefined ? m : String(params[name]))) : text;
}

// The language to start in: the saved choice if it is one we have, else English.
export function savedLang(store) {
  try { const v = store?.getItem(LANG_KEY); return isSupported(v) ? v : DEFAULT_LANG; } catch { return DEFAULT_LANG; }
}

// Changes the language. Calls the listeners (they redraw) and, with `store`, remembers the choice.
export function setLang(code, { store = null, doc = globalThis.document } = {}) {
  if (!isSupported(code)) return false;
  lang = code;
  if (doc?.documentElement) doc.documentElement.lang = code;
  try { store?.setItem(LANG_KEY, code); } catch { /* storage blocked: the choice lasts for this visit */ }
  if (doc?.querySelectorAll) translateDom(doc);
  listeners.forEach((fn) => fn(code));
  return true;
}
export const onLangChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

// Fills every element marked for translation under `root`:
//   data-i18n="key"                  the element's text
//   data-i18n-html="key"             the element's markup (messages are our own, never user input)
//   data-i18n-attr="attr=key;a2=k2"  attributes such as aria-label, title, placeholder, content
export function translateDom(root = globalThis.document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.dataset.i18nHtml);
  for (const el of root.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of el.dataset.i18nAttr.split(';')) {
      const [attr, key] = pair.split('=').map((s) => s.trim());
      if (attr && key) el.setAttribute(attr, t(key));
    }
  }
}

// Builds an object whose text fields are read from the messages each time, so it follows the language.
// `fields` maps a property name to a key (or a function returning a key).
export function localized(base, fields) {
  const out = { ...base };
  for (const [prop, key] of Object.entries(fields)) Object.defineProperty(out, prop, { enumerable: true, get: () => t(typeof key === 'function' ? key() : key) });
  return out;
}
