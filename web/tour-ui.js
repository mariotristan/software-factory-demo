import { onLangChange } from './i18n.js';
import { TOUR, validateTour, move, shouldAutoShow, isSeen, markSeen, canStore } from './tour.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Adds a "Tour" button to the header and a dialog that walks through the main areas.
// It opens by itself on the first visit only. Self-contained: needs nothing from app.js.
export function initTour({ announce = () => {} } = {}) {
  const steps = () => TOUR.steps; // read each time, so the wording follows the language
  const ids = new Set([...document.querySelectorAll('[id]')].map((e) => e.id));
  if (validateTour(steps(), { ids }).length) return;
  let store = null;
  try { store = localStorage; } catch { /* storage blocked */ }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'tour-open';
  btn.className = 'linkish';
  btn.textContent = TOUR.button;
  btn.title = TOUR.buttonHint;
  document.getElementById('shortcuts-open')?.after(btn);
  if (!btn.isConnected) document.querySelector('.prefs .control-group:last-child')?.append(btn);

  const dlg = document.createElement('dialog');
  dlg.id = 'tour';
  dlg.setAttribute('aria-labelledby', 'tour-title');
  dlg.innerHTML = `
    <p class="tour-count muted" id="tour-count"></p>
    <h2 id="tour-title"></h2>
    <div id="tour-live" role="status" aria-live="polite"><p id="tour-text"></p></div>
    <p class="actions">
      <button type="button" id="tour-skip"></button>
      <button type="button" id="tour-back"></button>
      <button type="button" id="tour-next" class="primary"></button>
    </p>`;
  document.body.append(dlg);
  const q = (id) => dlg.querySelector(`#${id}`);

  let index = 0;
  let marked = null;
  const unmark = () => { marked?.classList.remove('present-target'); marked = null; };
  function show() {
    const list = steps();
    const s = list[index];
    q('tour-skip').textContent = TOUR.skip;
    q('tour-back').textContent = TOUR.back;
    btn.textContent = TOUR.button;
    btn.title = TOUR.buttonHint;
    q('tour-count').textContent = TOUR.stepOf(index + 1, list.length);
    q('tour-title').textContent = s.title;
    q('tour-text').textContent = s.text;
    q('tour-back').disabled = index === 0;
    q('tour-next').textContent = index === list.length - 1 ? TOUR.done : TOUR.next;
    unmark();
    const el = document.getElementById(s.target);
    if (el && !el.hidden) { marked = el; el.classList.add('present-target'); el.scrollIntoView({ block: 'nearest' }); }
  }
  function open() {
    if (dlg.open) return;
    index = 0;
    show();
    dlg.showModal();
    q('tour-next').focus();
  }
  // Closing by any route (Skip, Done, Escape) counts as seen; the browser returns focus to what had it.
  dlg.addEventListener('close', () => { unmark(); markSeen(store); });
  // Skip and Done save "seen" right away: the close event fires a moment later, and a quick reload could beat it.
  const finish = () => { markSeen(store); dlg.close(); };
  q('tour-skip').addEventListener('click', finish);
  q('tour-back').addEventListener('click', () => { index = move(steps(), index, -1); show(); });
  q('tour-next').addEventListener('click', () => {
    if (index === steps().length - 1) { finish(); return; }
    index = move(steps(), index, 1);
    show();
  });
  btn.addEventListener('click', open);
  onLangChange(() => { if (dlg.open) show(); else { btn.textContent = TOUR.button; btn.title = TOUR.buttonHint; } });

  if (shouldAutoShow({ seen: isSeen(store), search: location.search, storageOk: canStore(store) })) open();
}
