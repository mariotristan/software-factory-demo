// Draws the Board: one labelled list per column, a card per work item. It only draws what board.js worked
// out from the items' state, and it hands every action back (approve, reject, open) so app.js runs the same
// handlers the lanes and the approval queue use.
import { boardOf, durationText, moves } from './board.js';
import { costText } from './metrics.js';
import { t, localeTag } from './i18n.js';
import { gateText } from './gates.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Moves into these columns are already announced by the alerts (needs approval, shipped, stopped).
const ANNOUNCED_ELSEWHERE = new Set(['approval', 'shipped', 'stopped', 'request']);

function cardHtml(c, blocked) {
  const meta = [t('board.time', { time: durationText(c.ms) })];
  if (c.tokens > 0) meta.push(t('board.tokens', { tokens: c.tokens.toLocaleString(localeTag()), cost: costText(c.costUsd, c.priceUnknown, c.local) }));
  // An approval has Approve and Reject; any other kind of gate names its own two buttons (gates.js).
  const kind = c.gateKind && c.gateKind !== 'approval' ? c.gateKind : null;
  const approve = c.canDecide
    ? `<button type="button" class="primary" data-act="approve" data-lane="${c.index}" ${blocked ? 'disabled' : ''} aria-label="${esc(kind ? gateText(kind, 'yesLabel', { title: c.title }) : t('board.approveLabel', { title: c.title }))}">${esc(kind ? gateText(kind, 'yes') : t('queue.approve'))}</button>
       <button type="button" data-act="reject" data-lane="${c.index}" aria-label="${esc(kind ? gateText(kind, 'noLabel', { title: c.title }) : t('board.rejectLabel', { title: c.title }))}">${esc(kind ? gateText(kind, 'no') : t('queue.reject'))}</button>` : '';
  return `<li class="board-card${c.needsYou ? ' needs-you' : ''}" data-lane="${c.index}" data-column="${c.column}">
    <h4 class="board-title">${esc(c.title)}</h4>
    <span class="board-status" data-tone="${c.status.tone}">${esc(c.status.label)}</span>
    <p class="board-meta muted">${meta.map(esc).join(' · ')}</p>
    <p class="board-actions">${approve}<button type="button" data-act="open" data-lane="${c.index}" aria-label="${esc(t('board.openLabel', { title: c.title }))}">${esc(t('board.open'))}</button></p>
  </li>`;
}

export function boardHtml(columns, blocked = new Set()) {
  return columns.map((col) => {
    const name = t(`board.col.${col.id}`);
    const label = col.cards.length === 1 ? t('board.colLabel.one', { column: name }) : t('board.colLabel', { column: name, count: col.cards.length });
    return `<div class="board-col${col.cards.length ? '' : ' is-empty'}" data-col="${col.id}">
      <h3 class="board-col-title">${esc(name)} <span class="board-count" aria-hidden="true">${col.cards.length}</span></h3>
      <ul class="board-list" aria-label="${esc(label)}">${col.cards.map((c) => cardHtml(c, blocked.has(c.index))).join('')}</ul>
      ${col.cards.length ? '' : `<p class="board-empty muted" aria-hidden="true">${esc(t('board.empty'))}</p>`}
    </div>`;
  }).join('');
}

// root: the #board element. It holds .board-cols, the scroll container. Options:
//   announce(text)         the page's live announcer
//   onDecide(lane, bool)   approve or reject, the same handler as the queue
//   onOpen(lane)           show the lane's detail
export function mountBoard(root, { announce, onDecide, onOpen }) {
  const cols = root.querySelector('.board-cols');
  let last = '';
  let previous = new Map();
  let pending = [];
  let timer = 0;
  let wasVisible = false;
  let userScrolled = false; // once the person scrolls the board themselves, it stops following the work

  for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown']) cols.addEventListener(ev, () => { userScrolled = true; }, { passive: true });

  // Empty columns are slim, so the busy ones have room. If the busy ones still do not fit (a narrow screen), bring the
  // first column that has cards into view, so the board never opens on a row of empty columns.
  function follow() {
    if (userScrolled) return;
    const target = cols.querySelector('.board-col:not(.is-empty)');
    if (!target) { cols.scrollLeft = 0; return; }
    cols.scrollLeft += target.getBoundingClientRect().left - cols.getBoundingClientRect().left - 2;
  }

  cols.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-act]');
    if (!b) return;
    const lane = Number(b.dataset.lane);
    if (b.dataset.act === 'open') onOpen(lane);
    else onDecide(lane, b.dataset.act === 'approve');
  });

  function flush() {
    timer = 0;
    const list = pending;
    pending = [];
    if (!list.length) return;
    announce(list.length === 1 ? t('board.moved', { title: list[0].title, column: t(`board.col.${list[0].column}`) }) : t('board.movedMany', { count: list.length }));
  }

  return {
    // views: [{ title, state, events }] as the items look now (scrubbed or not). visible: the board is on screen.
    render(views, { blocked = new Set(), visible = true, scrubbing = false } = {}) {
      const columns = boardOf(views);
      const moved = moves(previous, columns);
      previous = new Map(columns.flatMap((c) => c.cards.map((card) => [card.index, c.id])));
      if (visible && !scrubbing) {
        pending.push(...moved.filter((m) => !ANNOUNCED_ELSEWHERE.has(m.column)));
        if (pending.length && !timer) timer = setTimeout(flush, 700); // one sentence for a burst of moves
      }
      const html = boardHtml(columns, blocked);
      const shown = visible && !wasVisible; // the board just came on screen: it was measured as hidden before
      wasVisible = visible;
      if (html === last) { if (shown) follow(); return; }
      last = html;
      const had = cols.contains(document.activeElement) && document.activeElement !== cols;
      const label = had ? document.activeElement.getAttribute('aria-label') : null;
      const lane = had ? document.activeElement.dataset.lane : null;
      const scroll = cols.scrollLeft;
      cols.innerHTML = html;
      cols.scrollLeft = scroll;
      if (visible && !had) follow(); // do not move the board under someone who is using it by keyboard
      if (had) { // keep keyboard focus: the same button, else the same card's Open button, else the board
        const again = [...cols.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label && !b.disabled)
          || cols.querySelector(`button[data-act=open][data-lane="${lane}"]`);
        (again || cols).focus();
      }
    },
    // Forget what was shown (a new run, or another language): no announcements for the change.
    reset() { last = ''; previous = new Map(); pending = []; clearTimeout(timer); timer = 0; userScrolled = false; },
  };
}
