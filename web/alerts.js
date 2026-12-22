// Sounds and notifications. The mapping functions are pure (tested); the player and notifier touch the browser.

const STAGE_CUES = { running: 'start', done: 'done', failed: 'fail' };

export function cueFor(e) {
  if (!e || typeof e !== 'object') return null;
  switch (e.type) {
    case 'stage': return STAGE_CUES[e.status] ?? null;
    case 'gate': return e.status === 'waiting' ? 'attention' : null;
    case 'end': return e.outcome === 'deployed' ? 'success' : e.outcome ? 'stop' : null;
    case 'conflict': return e.status === 'found' ? 'attention' : null;
    case 'clarify': return e.status === 'asking' ? 'attention' : null;
    case 'error': return 'fail';
    default: return null;
  }
}

export function notificationFor(e, title) {
  if (!e || typeof e !== 'object') return null;
  if (e.type === 'gate' && e.status === 'waiting') {
    return { title: 'Your approval is needed', body: `${title} passed its checks and is waiting for you.` };
  }
  if (e.type === 'clarify' && e.status === 'asking') return { title: 'A question for you', body: `${title} needs a short answer before planning can start.` };
  if (e.type === 'conflict' && e.status === 'found') {
    return { title: 'Two changes conflict', body: 'Two work items changed the same code. Choose which one to keep.' };
  }
  if (e.type === 'end') {
    if (e.outcome === 'deployed') return { title: 'Shipped', body: `${title} was approved and deployed.` };
    if (e.outcome === 'rejected') return { title: 'Deploy rejected', body: `${title} was stopped before deploy.` };
    if (e.outcome === 'failed') return { title: 'Stopped before deploy', body: `${title} did not pass its checks.` };
  }
  return null;
}

// Short sentences for the page's live region (screen readers). Only the moments that need attention.
export function announcementFor(e, title) {
  if (!e || typeof e !== 'object') return null;
  if (e.type === 'gate' && e.status === 'waiting') return `${title} needs your approval.`;
  if (e.type === 'clarify' && e.status === 'asking') return `${title} has a question for you.`;
  if (e.type === 'end') {
    return {
      deployed: `${title} shipped.`,
      merged: `${title} was merged into the other item.`,
      failed: `${title} stopped before deploy.`,
      rejected: `${title} was stopped by you.`,
    }[e.outcome] ?? null;
  }
  if (e.type === 'stage' && e.status === 'failed') {
    if (e.stage === 'tester') return `${title}: the tests failed. The coding agent will fix it.`;
    if (e.stage === 'security') return `${title}: security found a problem.`;
  }
  if (e.type === 'conflict') {
    if (e.status === 'warning') return 'Heads up: two items may change the same code.';
    if (e.status === 'found') return 'Two items conflict. Choose which to keep, or ask an agent to merge them.';
    if (e.status === 'resolved') return e.keep === 'merged' ? 'The conflict was resolved by merging both items.' : 'The conflict was resolved.';
  }
  return null;
}

// Sounds are on by default, except for people who asked their system for reduced motion. A saved choice wins.
export const soundDefault = ({ saved, reducedMotion }) => (saved === 'on' ? true : saved === 'off' ? false : !reducedMotion);

export const clampVolume = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? 0.6 : Math.min(1, Math.max(0, Number(v))));

// "M" toggles sound, unless the person is typing or using a shortcut.
export function isMuteKey(ev) {
  if (!ev || String(ev.key).toLowerCase() !== 'm' || ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  const t = ev.target ?? {};
  return !(t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(t.tagName).toUpperCase()));
}

const names = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// A burst of notifications becomes one per kind: "3 items need your approval".
export function groupNotifications(list) {
  const out = [];
  for (const kind of [...new Set(list.map((n) => n.kind))]) {
    const same = list.filter((n) => n.kind === kind);
    if (same.length === 1 || !['approval', 'end'].includes(kind)) { out.push(...same); continue; }
    const items = same.map((n) => n.item);
    out.push(kind === 'approval'
      ? { title: `${same.length} items need your approval`, body: `${names(items)} are waiting for you.`, kind }
      : { title: `${same.length} items finished`, body: `${names(items)} finished.`, kind });
  }
  return out;
}

// Sends the first notification at once; anything arriving within the window is held and sent together.
export function createNotifier({ send, windowMs = 5000, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let last = -Infinity;
  let pending = [];
  let timer = null;
  const flush = () => {
    timer = null;
    const batch = groupNotifications(pending);
    pending = [];
    batch.forEach(send);
    last = now();
  };
  return {
    push(n) {
      if (!timer && now() - last >= windowMs) { send(n); last = now(); return; }
      pending.push(n);
      if (!timer) timer = setTimer(flush, Math.max(0, windowMs - (now() - last)));
    },
    cancel() { if (timer) clearTimer(timer); timer = null; pending = []; },
  };
}

export function titleFor(base, waiting) {
  return waiting > 0 ? `(${waiting}) Waiting for you · ${base}` : base;
}

// Short synthesized tones: [frequency Hz, start s, length s, wave type, volume]
const TONES = {
  start: [[520, 0, 0.06, 'sine', 0.04]],
  done: [[660, 0, 0.08, 'sine', 0.08], [880, 0.08, 0.1, 'sine', 0.08]],
  fail: [[220, 0, 0.14, 'sawtooth', 0.07], [165, 0.14, 0.2, 'sawtooth', 0.07]],
  attention: [[784, 0, 0.12, 'triangle', 0.12], [784, 0.2, 0.12, 'triangle', 0.12], [1047, 0.4, 0.2, 'triangle', 0.12]],
  success: [[523, 0, 0.1, 'sine', 0.1], [659, 0.1, 0.1, 'sine', 0.1], [784, 0.2, 0.1, 'sine', 0.1], [1047, 0.3, 0.3, 'sine', 0.1]],
  stop: [[392, 0, 0.15, 'triangle', 0.09], [294, 0.15, 0.3, 'triangle', 0.09]],
};

export function createSound() {
  let ctx = null;
  let volume = 0.6;
  const last = new Map();
  return {
    // Call from a click so the browser allows audio.
    unlock() {
      try {
        ctx ??= new (globalThis.AudioContext || globalThis.webkitAudioContext)();
        if (ctx.state === 'suspended') ctx.resume();
      } catch { ctx = null; }
    },
    setVolume(v) { volume = clampVolume(v); },
    play(cue) {
      const tones = TONES[cue];
      if (!ctx || !tones) return;
      const now = ctx.currentTime;
      if (now - (last.get(cue) ?? -1) < 0.12) return; // parallel lanes should not machine-gun
      last.set(cue, now);
      for (const [freq, at, len, type, vol] of tones) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + at);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol * volume * 1.6), now + at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + at + len);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + at);
        osc.stop(now + at + len + 0.02);
      }
    },
  };
}

export const canNotify = () => typeof Notification !== 'undefined';

export function showNotification(n) {
  try { new Notification(n.title, { body: n.body, tag: n.body }); } catch { /* unsupported context */ }
}
