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
  const scenarios = new Set([...html.matchAll(/<option value="([^"]+)">/g)].map((m) => m[1]));
  const data = JSON.parse(readFileSync(new URL('../presenter/steps.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateSteps(data, { ids, scenarios }), []);
});
