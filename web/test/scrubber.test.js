import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { stateAt, eventLabel, valueText, stageMarks, TEXT } from '../scrubber.js';
import { initialState, reduce } from '../state.js';
import { replay } from '../player.js';

const dir = new URL('../recordings/', import.meta.url);
const recordings = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ f, data: JSON.parse(readFileSync(new URL(f, dir), 'utf8')) }))
  .filter(({ data }) => Array.isArray(data) && data.length && data.every((e) => typeof e?.type === 'string'));

test('there are single-lane recordings to check', () => {
  assert.ok(recordings.length >= 5);
});

for (const { f, data } of recordings) {
  test(`${f}: scrubbed state equals the state a replay had after the same events, for every prefix`, async () => {
    const replayed = [initialState()];
    let state = initialState();
    await replay(data, (e) => { state = reduce(state, e); replayed.push(state); }, { sleep: async () => {} });
    assert.equal(replayed.length, data.length + 1);
    for (let n = 0; n <= data.length; n += 1) assert.deepEqual(stateAt(data, n), replayed[n], `prefix ${n}`);
  });
}

test('stateAt clamps, and does not change the events', () => {
  const events = recordings[0].data;
  const copy = structuredClone(events);
  assert.deepEqual(stateAt(events, -3), initialState());
  assert.deepEqual(stateAt(events, 99999), stateAt(events, events.length));
  assert.deepEqual(stateAt(events, 'x'), initialState());
  assert.deepEqual(events, copy);
});

test('labels name the event in plain words', () => {
  assert.equal(eventLabel({ type: 'stage', stage: 'tester', status: 'failed' }), 'Tester failed');
  assert.equal(eventLabel({ type: 'gate', status: 'waiting' }), 'Approval needed');
  assert.equal(eventLabel({ type: 'end', outcome: 'deployed' }), 'Shipped');
  assert.equal(eventLabel({ type: 'mystery' }), 'Event: mystery');
  assert.equal(eventLabel(undefined), 'Event: unknown');
});

test('value text names the position and the event', () => {
  const events = [{ type: 'stage', stage: 'coder', status: 'running' }, { type: 'end', outcome: 'failed' }];
  assert.equal(valueText(events, 0), TEXT.start);
  assert.equal(valueText(events, 1), 'Event 1 of 2: Coder started');
  assert.equal(valueText(events, 2), 'Event 2 of 2: Stopped before deploy');
});

test('stage marks sit along the slider', () => {
  const marks = stageMarks([{ type: 'log', stage: 'coder', text: 'x' }, { type: 'stage', stage: 'coder', status: 'done' }]);
  assert.deepEqual(marks.map((m) => [m.index, m.fraction]), [[2, 1]]);
  assert.deepEqual(stageMarks([]), []);
});
