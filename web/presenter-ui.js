import { move, stepActions, validateSteps, notesHtml, dwellMs, nextAuto } from './presenter.js';
import { INJECTIONS, injectionKeys } from './inject.js';

const typing = (el) => el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Adds the presenter bar when the page is opened with ?present=1. It only uses the page's own controls,
// so it needs nothing from app.js.
export async function initPresenter({ announce = () => {} } = {}) {
  if (new URLSearchParams(location.search).get('present') !== '1') return;
  const bar = document.createElement('section');
  bar.className = 'presenter';
  bar.setAttribute('aria-label', 'Presenter');
  bar.innerHTML = '<p class="muted" id="pr-status">Loading the presenter steps…</p>';
  document.querySelector('main').prepend(bar);
  document.body.classList.add('presenting');

  let steps;
  try {
    const res = await fetch('presenter/steps.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    steps = await res.json();
  } catch (err) {
    bar.innerHTML = `<p class="note">The presenter steps could not be loaded: ${esc(err.message)}</p>`;
    return;
  }
  const ids = new Set([...document.querySelectorAll('[id]')].map((e) => e.id));
  const scenarios = new Set([...document.querySelectorAll('#scenario option')].map((o) => o.value));
  const problems = validateSteps(steps, { ids, scenarios });
  if (problems.length) {
    bar.innerHTML = `<p class="note">The presenter steps have a problem: ${esc(problems[0])}</p>`;
    return;
  }

  bar.innerHTML = `
    <div class="presenter-head"><strong id="pr-count"></strong><h2 id="pr-title" tabindex="-1"></h2></div>
    <div id="pr-points"></div>
    <div class="presenter-buttons">
      <button type="button" id="pr-back">Back</button>
      <button type="button" id="pr-next" class="primary">Next</button>
      <button type="button" id="pr-play" aria-pressed="false">Play tour</button>
      <button type="button" id="pr-notes" aria-expanded="false" aria-controls="pr-notes-view">Notes</button>
      <label class="inject">Break the next run <select id="pr-inject">${injectionKeys().map((k) => `<option value="${k}">${esc(INJECTIONS[k].label)}</option>`).join('')}</select></label>
      <span class="muted">Arrow keys also work.</span>
    </div>
    <div id="pr-notes-view" class="presenter-notes" hidden></div>`;
  const q = (id) => bar.querySelector(`#${id}`);
  q('pr-notes-view').innerHTML = `<button type="button" id="pr-print">Print the notes</button>${notesHtml(steps)}`;
  let index = 0;
  let marked = null;

  function show() {
    const s = steps[index];
    q('pr-count').textContent = `Step ${index + 1} of ${steps.length}`;
    q('pr-title').textContent = s.title;
    q('pr-points').innerHTML = s.points.map((p) => `<p>${esc(p)}</p>`).join('');
    q('pr-back').disabled = index === 0;
    q('pr-next').disabled = index === steps.length - 1;
    marked?.classList.remove('present-target');
    const el = document.getElementById(s.target);
    // A step may point at something on the other tab: show that tab first.
    const view = el?.closest('[role=tabpanel]');
    if (view && view.hidden) document.getElementById(`tab-${view.id.replace('view-', '')}`)?.click();
    marked = el;
    if (marked && !marked.hidden) {
      marked.classList.add('present-target');
      marked.scrollIntoView({ block: 'nearest' });
    } else marked = null;
    const a = stepActions(s);
    if (a.scenario) { const sel = document.getElementById('scenario'); sel.value = a.scenario; sel.dispatchEvent(new Event('change')); }
    if (a.speed) document.getElementById('speed').value = a.speed;
    if (a.inject) document.dispatchEvent(new CustomEvent('factory:arm-failure', { detail: a.inject }));
    if (a.run) { const run = document.getElementById('run'); if (!run.disabled) run.click(); }
    announce(`Step ${index + 1} of ${steps.length}. ${s.title}.`);
  }
  const go = (delta) => { const next = move(steps, index, delta); if (next !== index) { index = next; show(); } };

  q('pr-next').addEventListener('click', () => go(1));
  q('pr-back').addEventListener('click', () => go(-1));
  q('pr-notes').addEventListener('click', () => {
    const open = q('pr-notes-view').hidden;
    q('pr-notes-view').hidden = !open;
    q('pr-notes').setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('notes-open', open);
  });
  q('pr-print').addEventListener('click', () => print());
  q('pr-inject').addEventListener('change', () => document.dispatchEvent(new CustomEvent('factory:arm-failure', { detail: q('pr-inject').value })));
  document.addEventListener('factory:failure-set', (ev) => { q('pr-inject').value = ev.detail; }); // the page clears it once the run starts
  addEventListener('keydown', (ev) => {
    if (typing(ev.target) || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (ev.key === 'ArrowRight') { ev.preventDefault(); go(1); }
    if (ev.key === 'ArrowLeft') { ev.preventDefault(); go(-1); }
  });

  // Hands-free tour: each step stays up for its time, steps marked "approve" approve what is waiting,
  // and at the end the page resets and starts again. Any touch of the page pauses it.
  let timer = 0;
  const playing = () => q('pr-play').getAttribute('aria-pressed') === 'true';
  function setPlaying(on, note) {
    clearTimeout(timer);
    q('pr-play').setAttribute('aria-pressed', String(on));
    q('pr-play').textContent = on ? 'Pause tour' : 'Play tour';
    if (note) announce(note);
    if (on) schedule();
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!playing()) return;
      if (steps[index].approve) {
        document.querySelectorAll('#queue-list button[data-act=approve]:not([disabled])').forEach((b) => b.click());
      }
      const nxt = nextAuto(steps.length, index);
      if (nxt.restart) document.getElementById('reset')?.click();
      index = nxt.index;
      show();
      schedule();
    }, dwellMs(steps[index]));
  }
  q('pr-play').addEventListener('click', () => setPlaying(!playing(), playing() ? 'Tour paused.' : 'Tour playing.'));
  for (const type of ['pointerdown', 'keydown']) {
    addEventListener(type, (ev) => { if (playing() && !bar.contains(ev.target)) setPlaying(false, 'Tour paused.'); }, true);
  }
  q('pr-next').addEventListener('click', () => { if (playing()) schedule(); });
  q('pr-back').addEventListener('click', () => { if (playing()) schedule(); });

  show();
  if (new URLSearchParams(location.search).get('auto') === '1') setPlaying(true, 'Tour playing. Touch the page to pause.');
}
