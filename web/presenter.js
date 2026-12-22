// Presenter mode: the steps come from presenter/steps.json. The logic here is pure and tested.

import { injectionKeys } from './inject.js';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SPEEDS = new Set(['1', '2', '4']);

export const DEFAULT_DWELL_SECONDS = 12;

// How long a step stays up when the tour plays itself.
export const dwellMs = (step) => {
  const n = step?.seconds;
  return (Number.isFinite(n) && n >= 3 && n <= 120 ? n : DEFAULT_DWELL_SECONDS) * 1000;
};

// The step after `index` when the tour plays itself. At the end it loops (restart: true) or, with loop off, stops (null).
export function nextAuto(count, index, loop = true) {
  if (!count) return null;
  const from = Number.isInteger(index) ? index : 0;
  if (from + 1 < count) return { index: from + 1, restart: false };
  return loop ? { index: 0, restart: true } : null;
}

// The step index after moving by `delta`, never outside the first and last step.
export function move(steps, index, delta) {
  if (!steps.length) return 0;
  const from = Number.isInteger(index) ? index : 0; // a bad index counts as the first step
  return Math.min(steps.length - 1, Math.max(0, from + delta));
}

// What a step asks the page to do, beyond showing its text.
export function stepActions(step) {
  const out = {};
  if (step.scenario) out.scenario = step.scenario;
  if (step.speed) out.speed = step.speed;
  if (step.run) out.run = true;
  if (step.inject) out.inject = step.inject;
  return out;
}

// Returns a list of plain-language problems; empty means the steps are fine.
export function validateSteps(steps, { ids, scenarios }) {
  if (!Array.isArray(steps) || steps.length < 1) return ['There must be at least one step.'];
  const problems = [];
  steps.forEach((s, i) => {
    const at = `Step ${i + 1}`;
    if (!s || typeof s.title !== 'string' || !s.title.trim()) { problems.push(`${at} needs a title.`); return; }
    if (!Array.isArray(s.points) || s.points.length < 1 || s.points.length > 2 || !s.points.every((p) => typeof p === 'string' && p.trim())) {
      problems.push(`${at} needs 1 or 2 talking points.`);
    }
    if (!ids.has(s.target)) problems.push(`${at} points at "${s.target}", which is not an element on the page.`);
    if (s.scenario !== undefined && !scenarios.has(s.scenario)) problems.push(`${at} uses an unknown scenario "${s.scenario}".`);
    if (s.speed !== undefined && !SPEEDS.has(s.speed)) problems.push(`${at} uses an unknown speed "${s.speed}".`);
    if (s.seconds !== undefined && !(Number.isFinite(s.seconds) && s.seconds >= 3 && s.seconds <= 120)) problems.push(`${at} needs "seconds" between 3 and 120.`);
    if (s.inject !== undefined && !injectionKeys().includes(s.inject)) problems.push(`${at} uses an unknown failure "${s.inject}".`);
    if (s.approve !== undefined && typeof s.approve !== 'boolean') problems.push(`${at} needs "approve" to be true or false.`);
  });
  return problems;
}

// The whole script as a printable list for the facilitator.
export function notesHtml(steps) {
  return `<ol class="notes-list">${steps.map((s) => `<li><h3>${esc(s.title)}</h3>${s.points.map((p) => `<p>${esc(p)}</p>`).join('')}</li>`).join('')}</ol>`;
}
