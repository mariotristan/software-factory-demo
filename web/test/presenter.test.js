import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { move, validateSteps, notesHtml, stepActions } from '../presenter.js';

const steps = [
  { title: 'One', points: ['a'], target: 'what-title' },
  { title: 'Two', points: ['b', 'c'], target: 'run', scenario: 'conflict', speed: '2', run: true },
  { title: 'Three', points: ['d'], target: 'metrics' },
];

test('move stays inside the first and last step', () => {
  assert.equal(move(steps, 0, -1), 0);
  assert.equal(move(steps, 0, 1), 1);
  assert.equal(move(steps, 2, 1), 2);
  assert.equal(move(steps, 1, -1), 0);
  assert.equal(move([], 0, 1), 0);
  assert.equal(move(steps, 'x', 1), 1, 'a bad index starts from the first step');
});

test('stepActions lists only what the step asks for', () => {
  assert.deepEqual(stepActions(steps[0]), {});
  assert.deepEqual(stepActions(steps[1]), { scenario: 'conflict', speed: '2', run: true });
});

test('validateSteps accepts good steps and explains each problem', () => {
  const ids = new Set(['what-title', 'run', 'metrics']);
  const scenarios = new Set(['three', 'conflict']);
  assert.deepEqual(validateSteps(steps, { ids, scenarios }), []);
  const bad = (s) => validateSteps([s], { ids, scenarios })[0];
  assert.match(bad({ title: '', points: ['a'], target: 'run' }), /title/);
  assert.match(bad({ title: 'x', points: [], target: 'run' }), /talking point/);
  assert.match(bad({ title: 'x', points: ['a', 'b', 'c'], target: 'run' }), /talking point/);
  assert.match(bad({ title: 'x', points: ['a'], target: 'nope' }), /nope/);
  assert.match(bad({ title: 'x', points: ['a'], target: 'run', scenario: 'zzz' }), /scenario/);
  assert.match(bad({ title: 'x', points: ['a'], target: 'run', speed: '9' }), /speed/);
  assert.match(validateSteps([], { ids, scenarios })[0], /at least one/);
});

test('notesHtml prints every step, escaped', () => {
  const html = notesHtml([{ title: 'A <b>', points: ['x & y'], target: 'run' }]);
  assert.match(html, /A &lt;b&gt;/);
  assert.match(html, /x &amp; y/);
  assert.match(html, /<ol/);
});

test('the shipped steps.json is valid and only points at elements that exist in index.html', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const scenarios = new Set([...html.matchAll(/<option value="([^"]+)"[^>]*>/g)].map((m) => m[1]));
  const data = JSON.parse(readFileSync(new URL('../presenter/steps.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateSteps(data, { ids, scenarios }), []);
});

import { dwellMs, nextAuto, DEFAULT_DWELL_SECONDS } from '../presenter.js';

test('dwellMs uses the step time, within sensible limits, else the default', () => {
  assert.equal(dwellMs({ seconds: 20 }), 20000);
  assert.equal(dwellMs({}), DEFAULT_DWELL_SECONDS * 1000);
  assert.equal(dwellMs({ seconds: 1 }), DEFAULT_DWELL_SECONDS * 1000, 'too short to read');
  assert.equal(dwellMs({ seconds: 500 }), DEFAULT_DWELL_SECONDS * 1000);
  assert.equal(dwellMs({ seconds: 'x' }), DEFAULT_DWELL_SECONDS * 1000);
  assert.equal(dwellMs(undefined), DEFAULT_DWELL_SECONDS * 1000);
});

test('nextAuto moves on, and at the end either loops back to the start or stops', () => {
  assert.deepEqual(nextAuto(3, 0), { index: 1, restart: false });
  assert.deepEqual(nextAuto(3, 2), { index: 0, restart: true });
  assert.deepEqual(nextAuto(3, 2, false), null);
  assert.deepEqual(nextAuto(0, 0), null);
  assert.deepEqual(nextAuto(3, 'x'), { index: 1, restart: false }, 'a bad index counts as the first step');
});

test('validateSteps checks the timing and approve fields', () => {
  const ctx = { ids: new Set(['a']), scenarios: new Set() };
  const ok = { title: 't', target: 'a', points: ['p'] };
  assert.deepEqual(validateSteps([{ ...ok, seconds: 10, approve: true }], ctx), []);
  assert.match(validateSteps([{ ...ok, seconds: 1 }], ctx)[0], /seconds/);
  assert.match(validateSteps([{ ...ok, approve: 'yes' }], ctx)[0], /approve/);
});
