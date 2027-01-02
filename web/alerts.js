import { t } from './i18n.js';
import { gateKindOf, gateText } from './gates.js';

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
    const kind = gateKindOf(e);
    return { title: gateText(kind, 'notifyTitle'), body: gateText(kind, 'notifyBody', { title }) };
  }
  if (e.type === 'clarify' && e.status === 'asking') return { title: t('alerts.question.title'), body: t('alerts.question.body', { title }) };
  if (e.type === 'conflict' && e.status === 'found') {
    return { title: t('alerts.conflict.title'), body: t('alerts.conflict.body') };
  }
  if (e.type === 'end') {
    if (e.outcome === 'deployed') return { title: t('alerts.shipped.title'), body: t('alerts.shipped.body', { title }) };
    if (e.outcome === 'rejected') return { title: t('alerts.rejected.title'), body: t('alerts.rejected.body', { title }) };
    if (e.outcome === 'failed') return { title: t('alerts.failed.title'), body: t('alerts.failed.body', { title }) };
  }
  return null;
}

// Short sentences for the page's live region (screen readers). Only the moments that need attention.
export function announcementFor(e, title) {
  if (!e || typeof e !== 'object') return null;
  if (e.type === 'gate' && e.status === 'waiting') return gateText(gateKindOf(e), 'say', { title });
  if (e.type === 'clarify' && e.status === 'asking') return t('say.hasQuestion', { title });
  if (e.type === 'end') {
    const key = {
      deployed: 'say.shipped', merged: 'say.merged', failed: 'say.stoppedBeforeDeploy', rejected: 'say.stoppedByYou',
    }[e.outcome];
    return key ? t(key, { title }) : null;
  }
  if (e.type === 'stage' && e.status === 'failed') {
    if (e.stage === 'tester') return t('say.testsFailed', { title });
    if (e.stage === 'security') return t('say.securityProblem', { title });
  }
  if (e.type === 'conflict') {
    if (e.status === 'warning') return t('say.conflictWarning');
    if (e.status === 'found') return t('say.conflictFound');
    if (e.status === 'resolved') return t(e.keep === 'merged' ? 'say.conflictMerged' : 'say.conflictResolved');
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

const names = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${t('alerts.and')} ${xs.at(-1)}`);

// A burst of notifications becomes one per kind: "3 items need your approval".
export function groupNotifications(list) {
  const out = [];
  for (const kind of [...new Set(list.map((n) => n.kind))]) {
    const same = list.filter((n) => n.kind === kind);
    if (same.length === 1 || !['approval', 'end'].includes(kind)) { out.push(...same); continue; }
    const items = same.map((n) => n.item);
    out.push(kind === 'approval'
      ? { title: t('alerts.group.approval.title', { count: same.length }), body: t('alerts.group.approval.body', { names: names(items) }), kind }
      : { title: t('alerts.group.end.title', { count: same.length }), body: t('alerts.group.end.body', { names: names(items) }), kind });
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
  return waiting > 0 ? t('alerts.waitingTitle', { count: waiting, base }) : base;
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
