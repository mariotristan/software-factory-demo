import { t } from './i18n.js';

// Keyboard shortcuts for presenters. Pure functions (tested); app.js does the acting.
// Single keys, so they never fire while typing, with a modifier held, or when held down (key repeat).

const shortcut = (keys, what) => ({ get keys() { return keys.startsWith('shortcut.') ? t(keys) : keys; }, get what() { return t(what); } });
export const SHORTCUTS = [
  shortcut('A', 'shortcut.approve'),
  shortcut('X', 'shortcut.reject'),
  shortcut('S', 'shortcut.start'),
  shortcut('shortcut.tabs.keys', 'shortcut.tabs'),
  shortcut('M', 'shortcut.mute'),
  shortcut('← →', 'shortcut.presenter'),
  shortcut('?', 'shortcut.help'),
];

export const TAB_ORDER = ['intro', 'setup', 'run', 'results', 'audit', 'settings'];

const typingIn = (t = {}) => t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(t.tagName).toUpperCase());

// What a key press asks for: {do: 'approve'|'reject'|'start'|'help'} or {do: 'tab', tab}, or null to leave the key alone.
export function shortcutFor(ev) {
  if (!ev || ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat || ev.defaultPrevented || typingIn(ev.target)) return null;
  const key = String(ev.key);
  if (key === '?') return { do: 'help' };
  if (ev.shiftKey) return null;
  switch (key.toLowerCase()) {
    case 'a': return { do: 'approve' };
    case 'x': return { do: 'reject' };
    case 's': return { do: 'start' };
    default: {
      const i = Number(key) - 1;
      return Number.isInteger(i) && i >= 0 && i < TAB_ORDER.length ? { do: 'tab', tab: TAB_ORDER[i] } : null;
    }
  }
}

// The first item that is waiting at the approval gate: its index, or -1.
export const firstWaiting = (lanes) => (lanes || []).findIndex((l) => l?.state?.gate === 'waiting' && !l.state.outcome);
