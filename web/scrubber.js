// Timeline scrubber for a finished item: a slider under the pipeline that steps through the item's
// events. The state at a point is the same reducer a replay uses, run over the events up to that point,
// so what you see is what the replay showed then. The pure functions are tested; mountScrubber does the DOM.
import { initialState, reduce } from './state.js';
import { STAGE_NAMES } from './avatars.js';

// All visible text lives here (one place to translate).
export const TEXT = {
  label: (title) => `Timeline: ${title}`,
  start: 'Start, before any event',
  at: (n, total, what) => `Event ${n} of ${total}: ${what}`,
  readout: (n, total, what) => (n === 0 ? TEXT.start : TEXT.at(n, total, what)),
  hint: 'Drag, or use the arrow keys, Home and End, to see this item at any point.',
  back: 'Back to the end',
  viewing: 'Showing an earlier moment. The rest of the page shows the finished run.',
  atEnd: 'Showing the finished item.',
  stageWord: { running: 'started', done: 'finished', failed: 'failed', waiting: 'is waiting', idle: 'reset' },
  gate: { waiting: 'Approval needed', approved: 'Approved', rejected: 'Rejected', none: 'Approval gate cleared' },
  log: (stage) => `${stage} wrote a log line`,
  output: (stage, kind) => `${stage} produced ${kind || 'an output'}`,
  metrics: 'Delivery numbers recorded',
  usage: 'Model usage recorded',
  clarify: { asking: 'Question for you', answered: 'Question answered', skipped: 'Question skipped' },
  error: 'An error was reported',
  end: { deployed: 'Shipped', merged: 'Merged into the other item', rejected: 'Stopped by you', stopped: 'Stopped by you', failed: 'Stopped before deploy' },
  endOther: 'Run ended',
  other: (type) => `Event: ${type}`,
};

// The state after the first n events (0 = before anything happened). Never mutates the events.
export function stateAt(events, n) {
  const upTo = Math.max(0, Math.min(Math.trunc(Number(n)) || 0, events.length));
  let state = initialState();
  for (let i = 0; i < upTo; i += 1) state = reduce(state, events[i]);
  return state;
}

const name = (stage) => STAGE_NAMES[stage] ?? String(stage ?? 'A stage');

// One short phrase naming an event.
export function eventLabel(e) {
  switch (e?.type) {
    case 'stage': return `${name(e.stage)} ${TEXT.stageWord[e.status] ?? e.status}`;
    case 'log': return TEXT.log(name(e.stage));
    case 'output': return TEXT.output(name(e.stage), e.kind);
    case 'gate': return TEXT.gate[e.status] ?? TEXT.gate.none;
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
