import { t } from './i18n.js';
// A small tab strip: "Set up" and "Run". The key and badge logic is pure and tested.

// The tab to move to for an arrow, Home or End key, or null when the key does nothing here.
export function nextTab(ids, current, key) {
  const i = ids.indexOf(current);
  if (i < 0) return null;
  if (key === 'ArrowRight') return ids[(i + 1) % ids.length];
  if (key === 'ArrowLeft') return ids[(i - 1 + ids.length) % ids.length];
  if (key === 'Home') return ids[0];
  if (key === 'End') return ids[ids.length - 1];
  return null;
}

export const badgeText = (waiting) => (Number.isInteger(waiting) && waiting > 0 ? t('tabs.badge', { count: waiting }) : '');

// Wires up the tab buttons and panels already in the page. Returns { show, current }.
export function initTabs(root = document) {
  const tabs = [...root.querySelectorAll('[role=tab]')];
  const ids = tabs.map((t) => t.dataset.tab);
  const panel = (id) => root.getElementById(`view-${id}`);
  let current = ids[0];
  function show(id, { focus = false } = {}) {
    if (!ids.includes(id)) return;
    current = id;
    for (const t of tabs) {
      const on = t.dataset.tab === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      panel(t.dataset.tab).hidden = !on;
      if (on && focus) t.focus();
    }
  }
  for (const t of tabs) {
    t.addEventListener('click', () => show(t.dataset.tab));
    t.addEventListener('keydown', (ev) => {
      const next = nextTab(ids, t.dataset.tab, ev.key);
      if (next) { ev.preventDefault(); show(next, { focus: true }); }
    });
  }
  show(current);
  return { show, current: () => current };
}
