// Timeline scrubber for a finished item: a slider under the pipeline that steps through the item's
// events. The state at a point is the same reducer a replay uses, run over the events up to that point,
// so what you see is what the replay showed then. The pure functions are tested; mountScrubber does the DOM.
import { initialState, reduce } from './state.js';
import { STAGE_NAMES } from './avatars.js';
import { t } from './i18n.js';
import { gateKindOf, gateText } from './gates.js';

// All visible text lives in i18n/*.json (scrub.*); TEXT reads it when asked, so it follows the language.
const lazy = (prefix, ids) => { const o = {}; for (const id of ids) Object.defineProperty(o, id, { enumerable: true, get: () => t(`${prefix}.${id}`) }); return o; };
const GATE_PART = { waiting: 'scrubWaiting', approved: 'scrubApproved', rejected: 'scrubRejected' };
export const TEXT = {
  label: (title) => t('scrub.label', { title }),
  get start() { return t('scrub.start'); },
  at: (n, total, what) => t('scrub.at', { n, total, what }),
  readout: (n, total, what) => (n === 0 ? TEXT.start : TEXT.at(n, total, what)),
  get hint() { return t('scrub.hint'); },
  get back() { return t('scrub.back'); },
  get viewing() { return t('scrub.viewing'); },
  get atEnd() { return t('scrub.atEnd'); },
  stageWord: lazy('scrub.stage', ['running', 'done', 'failed', 'waiting', 'idle']),
  gate: lazy('scrub.gate', ['waiting', 'approved', 'rejected', 'none']),
  log: (stage) => t('scrub.log', { stage }),
  output: (stage, kind) => t('scrub.output', { stage, kind: kind || t('scrub.outputDefault') }),
  policy: lazy('scrub.policy', ['passed', 'violated']),
  get metrics() { return t('scrub.metrics'); },
  get usage() { return t('scrub.usage'); },
  clarify: lazy('scrub.clarify', ['asking', 'answered', 'skipped']),
  get error() { return t('scrub.error'); },
  end: lazy('scrub.end', ['deployed', 'merged', 'rejected', 'stopped', 'failed']),
  get endOther() { return t('scrub.endOther'); },
  other: (type) => t('scrub.other', { type }),
};

// The state after the first n events (0 = before anything happened). Never mutates the events.
export function stateAt(events, n) {
  const upTo = Math.max(0, Math.min(Math.trunc(Number(n)) || 0, events.length));
  let state = initialState();
  for (let i = 0; i < upTo; i += 1) state = reduce(state, events[i]);
  return state;
}

const name = (stage) => STAGE_NAMES[stage] ?? String(stage ?? t('scrub.aStage'));

// One short phrase naming an event.
export function eventLabel(e) {
  switch (e?.type) {
    case 'stage': return `${name(e.stage)} ${TEXT.stageWord[e.status] ?? e.status}`;
    case 'log': return TEXT.log(name(e.stage));
    case 'output': return TEXT.output(name(e.stage), e.kind);
    case 'gate': return GATE_PART[e.status] ? gateText(gateKindOf(e), GATE_PART[e.status]) : TEXT.gate.none;
    case 'policy': return TEXT.policy[e.status] ?? TEXT.other('policy');
    case 'metrics': return TEXT.metrics;
    case 'usage': return TEXT.usage;
    case 'clarify': return TEXT.clarify[e.status] ?? TEXT.other('clarify');
    case 'error': return TEXT.error;
    case 'end': return TEXT.end[e.outcome] ?? TEXT.endOther;
    default: return TEXT.other(e?.type ?? 'unknown');
  }
}

// The text a screen reader announces for slider position n.
export const valueText = (events, n) => TEXT.readout(n, events.length, n > 0 ? eventLabel(events[n - 1]) : '');

// Positions where a stage changes, as fractions along the slider (for the marks).
export function stageMarks(events) {
  if (events.length === 0) return [];
  return events.flatMap((e, i) => (e.type === 'stage' && e.status !== 'idle'
    ? [{ index: i + 1, fraction: (i + 1) / events.length, label: eventLabel(e) }] : []));
}

let uid = 0;

// Fills `root` (an empty element) with the slider. onChange() is called when the position changes.
// Returns { index(), active(), update(events, title, finished) }. index() is null while at the end.
export function mountScrubber(root, onChange) {
  const id = `scrub-${uid += 1}`;
  root.innerHTML = `<label for="${id}" class="scrub-label"></label>
    <div class="scrub-row"><input type="range" id="${id}" min="0" max="0" step="1" value="0" aria-describedby="${id}-hint ${id}-now">
    <button type="button" class="scrub-back">${TEXT.back}</button></div>
    <div class="scrub-marks" aria-hidden="true"></div>
    <p class="scrub-hint muted" id="${id}-hint">${TEXT.hint}</p>
    <p class="scrub-now" id="${id}-now"></p>`;
  const input = root.querySelector('input');
  const label = root.querySelector('.scrub-label');
  const back = root.querySelector('.scrub-back');
  const now = root.querySelector('.scrub-now');
  const marksEl = root.querySelector('.scrub-marks');
  let current = null; // null = at the end (showing the real state)
  let events = [];
  let markKey = '';

  function paint() {
    const n = current ?? events.length;
    input.max = String(events.length);
    input.value = String(n);
    const text = valueText(events, n);
    input.setAttribute('aria-valuetext', text);
    now.textContent = current === null ? TEXT.atEnd : `${text}. ${TEXT.viewing}`;
    back.hidden = current === null;
    root.classList.toggle('scrubbing', current !== null);
  }
  input.addEventListener('input', () => {
    const n = Number(input.value);
    current = n >= events.length ? null : n;
    paint();
    onChange();
  });
  back.addEventListener('click', () => {
    current = null;
    paint();
    onChange();
    input.focus();
  });
  return {
    index: () => current,
    active: () => !root.hidden,
    update(list, title, finished) {
      events = list;
      root.hidden = !finished || list.length === 0;
      if (root.hidden) { current = null; return; }
      label.textContent = TEXT.label(title);
      if (current !== null && current > events.length) current = null;
      const key = `${events.length}`;
      if (key !== markKey) {
        markKey = key;
        marksEl.innerHTML = stageMarks(events).map((m) => `<span style="left:${(m.fraction * 100).toFixed(2)}%"></span>`).join('');
      }
      paint();
    },
  };
}
