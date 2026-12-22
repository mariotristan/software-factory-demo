import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { narrationFor, narratorKey } from '../narrator.js';
import { initialState, reduce } from '../state.js';

const lines = JSON.parse(readFileSync(new URL('../narrator.json', import.meta.url), 'utf8'));
const say = (e, state = initialState(), title = 'Discount') => narrationFor(e, { lines, state, title });

test('every line is one plain sentence, short, and free of jargon the audience may not know', () => {
  const keys = Object.keys(lines);
  assert.ok(keys.length >= 15, 'covers the whole story');
  for (const [k, v] of Object.entries(lines)) {
    assert.equal(typeof v, 'string', k);
    assert.ok(v.length > 20 && v.length <= 170, `${k} is ${v.length} characters`);
    assert.match(v, /[.!?]$/, `${k} ends like a sentence`);
    assert.doesNotMatch(v, /\b(JSON|API|SSE|stdout|regex|endpoint)\b/i, `${k} avoids jargon`);
  }
});

test('each moment in the story has a line, and the item name leads', () => {
  const moments = [
    { type: 'stage', stage: 'requirement', status: 'running' },
    { type: 'stage', stage: 'planner', status: 'running' },
    { type: 'stage', stage: 'coder', status: 'running' },
    { type: 'stage', stage: 'tester', status: 'running' },
    { type: 'stage', stage: 'tester', status: 'failed' },
    { type: 'stage', stage: 'security', status: 'running' },
    { type: 'stage', stage: 'security', status: 'failed' },
    { type: 'gate', stage: 'deployer', status: 'waiting' },
    { type: 'gate', stage: 'deployer', status: 'approved' },
    { type: 'gate', stage: 'deployer', status: 'rejected' },
    { type: 'clarify', status: 'asking', questions: ['q?'] },
    { type: 'conflict', status: 'found', runs: [0, 1] },
    { type: 'end', outcome: 'deployed' },
    { type: 'end', outcome: 'failed' },
    { type: 'end', outcome: 'rejected' },
    { type: 'end', outcome: 'merged' },
    { type: 'end', outcome: 'stopped' },
  ];
  for (const m of moments) {
    const text = say(m);
    assert.ok(text && text.length > 10, JSON.stringify(m));
    assert.ok(text.startsWith('Discount: ') || m.type === 'conflict', `${JSON.stringify(m)} -> ${text}`);
  }
});

test('the coder is described differently when it is fixing its own mistake', () => {
  const first = say({ type: 'stage', stage: 'coder', status: 'running' });
  let failed = initialState();
  failed = reduce(failed, { type: 'stage', stage: 'tester', status: 'failed' });
  const fixing = say({ type: 'stage', stage: 'coder', status: 'running' }, failed);
  assert.notEqual(first, fixing);
  assert.match(fixing, /fix/i);
});

test('quiet events say nothing, so the strip does not flicker', () => {
  for (const e of [{ type: 'log', stage: 'coder', text: 'x' }, { type: 'usage', stage: 'coder', inputTokens: 1, outputTokens: 1 }, { type: 'output', stage: 'coder', kind: 'diff', content: '' }, { type: 'stage', stage: 'coder', status: 'done' }, { type: 'metrics' }, null, 'nope', { type: 'clarify', status: 'answered' }]) {
    assert.equal(say(e), null, JSON.stringify(e));
  }
});

test('narratorKey is stable, and an unknown line falls back to nothing', () => {
  assert.equal(narratorKey({ type: 'stage', stage: 'planner', status: 'running' }), 'planner:running');
  assert.equal(narratorKey({ type: 'end', outcome: 'deployed' }), 'end:deployed');
  assert.equal(narrationFor({ type: 'end', outcome: 'deployed' }, { lines: {}, state: initialState(), title: 'X' }), null);
});
