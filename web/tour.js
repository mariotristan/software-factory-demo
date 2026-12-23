// First-run guided tour: the text, the step logic and the "seen once" rule. Pure functions (tested);
// tour-ui.js does the DOM. All visible wording lives in TOUR so it can be edited or translated in one place.

import { t } from './i18n.js';

export const TOUR_KEY = 'sf-tour';

// The wording lives in i18n/*.json (tour.*); TOUR reads it when asked, so it follows the language.
const STEP_TARGETS = ['scenario-label', 'run', 'tab-run', 'tab-results'];
export const TOUR = {
  get title() { return t('tour.title'); },
  get button() { return t('tour.button'); },
  get buttonHint() { return t('tour.buttonHint'); },
  get skip() { return t('tour.skip'); },
  get back() { return t('tour.back'); },
  get next() { return t('tour.next'); },
  get done() { return t('tour.done'); },
  stepOf: (n, total) => t('tour.stepOf', { n, total }),
  get steps() { return STEP_TARGETS.map((target, i) => ({ title: t(`tour.step.${i}.title`), target, text: t(`tour.step.${i}.text`) })); },
};

// Problems with a step list: empty means fine. `ids` (optional) is the set of element ids on the page.
export function validateTour(steps, { ids } = {}) {
  if (!Array.isArray(steps) || steps.length === 0) return ['the tour needs at least one step'];
  const out = [];
  steps.forEach((s, i) => {
    if (!s?.title || !s?.text) out.push(`step ${i + 1} needs a title and text`);
    if (ids && s?.target && !ids.has(s.target)) out.push(`step ${i + 1} points at "${s.target}", which is not on the page`);
  });
  return out;
}

// Next step index, kept inside the list.
export const move = (steps, index, delta) => Math.min(steps.length - 1, Math.max(0, index + delta));

// Whether to open the tour by itself: only on a first visit, only for a person at a normal page
// (not presenter or hands-free screens), and only if we can remember that it was shown.
export function shouldAutoShow({ seen, search = '', storageOk = true } = {}) {
  if (!storageOk || seen) return false;
  const q = new URLSearchParams(search);
  return q.get('present') !== '1' && q.get('auto') !== '1' && q.get('tour') !== '0';
}

export const isSeen = (store) => { try { return store?.getItem(TOUR_KEY) === 'done'; } catch { return false; } };
export function markSeen(store) { try { store?.setItem(TOUR_KEY, 'done'); return true; } catch { return false; } }
export function canStore(store) {
  try { store.setItem('sf-probe', '1'); store.removeItem('sf-probe'); return true; } catch { return false; }
}
