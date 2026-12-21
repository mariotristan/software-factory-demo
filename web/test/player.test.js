import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRecording, replay } from '../player.js';

const ev = (at, extra = {}) => ({ at, type: 'log', stage: 'planner', text: 'x', ...extra });
const recordSleep = () => {
  const calls = [];
  return { calls, sleep: async (ms) => { calls.push(ms); } };
};

test('replay emits events in order', async () => {
  const got = [];
  await replay([ev(0, { text: 'a' }), ev(10, { text: 'b' })], (e) => got.push(e.text), { sleep: async () => {} });
  assert.deepEqual(got, ['a', 'b']);
});

test('replay waits delta/speed using injected sleep', async () => {
  const events = [ev(0), ev(100), ev(150)];
  let r = recordSleep();
  await replay(events, () => {}, { sleep: r.sleep });
  assert.deepEqual(r.calls, [100, 50]);
  r = recordSleep();
  await replay(events, () => {}, { sleep: r.sleep, speed: 2 });
  assert.deepEqual(r.calls, [50, 25]);
});

test('replay stops when aborted', async () => {
  const ac = new AbortController();
  const got = [];
  await replay([ev(0), ev(10), ev(20)], (e) => { got.push(e.at); if (e.at === 0) ac.abort(); }, { sleep: async () => {}, signal: ac.signal });
  assert.deepEqual(got, [0]);
});

test('loadRecording rejects with "Recording" error on 404', async () => {
  const fetchFn = async () => ({ ok: false, status: 404, json: async () => ({}) });
  await assert.rejects(loadRecording('x.json', fetchFn), /^Error: Recording/);
});

test('loadRecording rejects on non-array JSON', async () => {
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => ({ a: 1 }) });
  await assert.rejects(loadRecording('x.json', fetchFn), /^Error: Recording/);
});

test('loadRecording rejects on non-JSON body', async () => {
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } });
  await assert.rejects(loadRecording('x.json', fetchFn), /^Error: Recording/);
});

test('loadRecording rejects on event missing numeric at', async () => {
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => [{ type: 'log' }] });
  await assert.rejects(loadRecording('x.json', fetchFn), /^Error: Recording/);
});

test('loadRecording returns events when valid', async () => {
  const events = [ev(0)];
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => events });
  assert.deepEqual(await loadRecording('x.json', fetchFn), events);
});
