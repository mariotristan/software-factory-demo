// First-run guided tour: the text, the step logic and the "seen once" rule. Pure functions (tested);
// tour-ui.js does the DOM. All visible wording lives in TOUR so it can be edited or translated in one place.

export const TOUR_KEY = 'sf-tour';

export const TOUR = {
  title: 'A quick tour',
  button: 'Tour',
  buttonHint: 'Replay the guided tour',
  skip: 'Skip tour',
  back: 'Back',
  next: 'Next',
  done: 'Done',
  stepOf: (n, total) => `Step ${n} of ${total}`,
  steps: [
    { title: 'Start with a request', target: 'scenario-label', text: 'Pick a scenario here: a few requests, two that conflict, or one that needs a question answered. Each request is a piece of work for the factory.' },
    { title: 'Watch the pipeline', target: 'run', text: 'Run pipeline sends every request through the same agents in parallel lanes: plan, code, test, review and ship. You can see what each agent is doing.' },
    { title: 'You approve at the gate', target: 'tab-run', text: 'Nothing ships without you. When an item needs a decision it appears on the Run tab under "Waiting for you". Approve or reject it, or press A or X.' },
    { title: 'See the results', target: 'tab-results', text: 'When the run finishes, the Results tab shows what shipped, what it cost and how long it took. The Audit trail tab keeps the record of every decision.' },
  ],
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
