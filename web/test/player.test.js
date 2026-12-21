import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRecording, replay, loadBatch, replayAll } from '../player.js';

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

// ---------- batch ----------

const json = (data, ok = true, status = 200) => async () => ({ ok, status, json: async () => data });
const routeFetch = (routes) => async (url) => (routes[url] ? routes[url]() : { ok: false, status: 404, json: async () => ({}) });
const tick = () => new Promise((r) => setImmediate(r));

// A virtual clock: sleeps resolve in time order when run() is called.
function fakeClock() {
  let now = 0;
  const timers = [];
  return {
    sleep: (ms) => new Promise((resolve) => timers.push({ at: now + ms, resolve })),
    async run() {
      for (;;) {
        await tick();
        if (!timers.length) return;
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        now = next.at;
        next.resolve();
      }
    },
  };
}

test('loadBatch loads each recording named in the manifest', async () => {
  const fetchFn = routeFetch({
    'recordings/batch.json': json([{ title: 'A', url: 'a.json' }, { title: 'B', url: 'b.json' }]),
    'recordings/a.json': json([ev(0, { text: 'a' })]),
    'recordings/b.json': json([ev(0, { text: 'b' })]),
  });
  const lanes = await loadBatch('recordings/batch.json', fetchFn);
  assert.deepEqual(lanes.map((l) => l.title), ['A', 'B']);
  assert.equal(lanes[1].events[0].text, 'b');
});

test('loadBatch resolves urls relative to the manifest', async () => {
  const seen = [];
  const fetchFn = async (url) => { seen.push(url); return url.endsWith('batch.json')
    ? { ok: true, status: 200, json: async () => [{ title: 'A', url: 'a.json' }] }
    : { ok: true, status: 200, json: async () => [ev(0)] }; };
  await loadBatch('some/dir/batch.json', fetchFn);
  assert.deepEqual(seen, ['some/dir/batch.json', 'some/dir/a.json']);
});

test('loadBatch rejects with a "Recording" error for a bad manifest', async () => {
  const five = Array.from({ length: 5 }, (_, i) => ({ title: `t${i}`, url: `u${i}.json` }));
  const bad = {
    '404': async () => ({ ok: false, status: 404, json: async () => ({}) }),
    'not an array': json({ a: 1 }),
    'empty array': json([]),
    'more than 4': json(five),
    'entry without title': json([{ url: 'a.json' }]),
    'entry without url': json([{ title: 'A' }]),
    'blank title': json([{ title: '  ', url: 'a.json' }]),
  };
  for (const [name, route] of Object.entries(bad)) {
    await assert.rejects(loadBatch('m.json', routeFetch({ 'm.json': route })), /^Error: Recording/, name);
  }
});

test('loadBatch rejects with a "Recording" error when a listed recording is bad', async () => {
  const fetchFn = routeFetch({ 'm.json': json([{ title: 'A', url: 'a.json' }]) });
  await assert.rejects(loadBatch('m.json', fetchFn), /^Error: Recording/);
});

test('replayAll tags events with their lane index', async () => {
  const got = [];
  await replayAll([[ev(0, { text: 'a' })], [ev(0, { text: 'b' })]], (e) => got.push([e.run, e.text]), { sleep: async () => {} });
  assert.deepEqual(got.sort(), [[0, 'a'], [1, 'b']]);
});

test('replayAll does not mutate the recorded events', async () => {
  const lane = [ev(0)];
  await replayAll([lane], () => {}, { sleep: async () => {} });
  assert.equal('run' in lane[0], false);
});

test('replayAll runs lanes concurrently', async () => {
  const clock = fakeClock();
  const got = [];
  const done = replayAll(
    [[ev(0), ev(100)], [ev(0), ev(50)]],
    (e) => got.push(`${e.run}@${e.at}`),
    { sleep: clock.sleep },
  );
  await clock.run();
  await done;
  assert.deepEqual(got, ['0@0', '1@0', '1@50', '0@100'], 'lane 1 event at 50 comes before lane 0 event at 100');
});

test('replayAll does not let a held lane block the others', async () => {
  const clock = fakeClock();
  const got = [];
  let release;
  const held = new Promise((r) => { release = r; });
  let finished = false;
  const done = replayAll(
    [[ev(0), ev(10)], [ev(0), ev(5), ev(9)]],
    (e) => { got.push(`${e.run}@${e.at}`); if (e.run === 0 && e.at === 0) return held; },
    { sleep: clock.sleep },
  ).then(() => { finished = true; });
  await clock.run();
  assert.deepEqual(got.filter((g) => g.startsWith('1')), ['1@0', '1@5', '1@9'], 'lane 1 completed');
  assert.equal(finished, false, 'replayAll waits for the held lane');
  release();
  await clock.run();
  await done;
  assert.ok(got.includes('0@10'));
});

test('replayAll stops all lanes when aborted, even a held one', async () => {
  const clock = fakeClock();
  const ac = new AbortController();
  const got = [];
  const done = replayAll(
    [[ev(0), ev(10)], [ev(0), ev(5), ev(9)]],
    (e) => { got.push(`${e.run}@${e.at}`); if (e.run === 0) return new Promise(() => {}); }, // lane 0 is held forever
    { sleep: clock.sleep, signal: ac.signal },
  );
  await tick();
  ac.abort();
  await clock.run();
  await done; // must resolve
  assert.equal(got.includes('1@9'), false, 'lane 1 did not continue after abort');
});

import { loadScenario } from '../player.js';

test('loadScenario reads lanes and declared conflicts; a plain list has none', async () => {
  const j = (v) => ({ ok: true, json: async () => v });
  const fetchFn = async (url) => (url.endsWith('s.json')
    ? j({ lanes: [{ title: 'A', url: 'a.json' }, { title: 'B', url: 'b.json' }], conflicts: [{ runs: [0, 1], files: ['src/x.js'], details: [] }] })
    : url.endsWith('plain.json') ? j([{ title: 'A', url: 'a.json' }])
    : j([{ at: 0, type: 'end', outcome: 'deployed' }]));
  const s = await loadScenario('r/s.json', fetchFn);
  assert.equal(s.lanes.length, 2);
  assert.equal(s.conflicts[0].runs.join(), '0,1');
  assert.deepEqual((await loadScenario('r/plain.json', fetchFn)).conflicts, []);
});

test('loadScenario rejects a conflict that names a lane that does not exist', async () => {
  const j = (v) => ({ ok: true, json: async () => v });
  const fetchFn = async (url) => (url.endsWith('s.json')
    ? j({ lanes: [{ title: 'A', url: 'a.json' }], conflicts: [{ runs: [0, 3], files: [], details: [] }] })
    : j([{ at: 0, type: 'end', outcome: 'deployed' }]));
  await assert.rejects(loadScenario('r/s.json', fetchFn), /Recording/);
});

test('loadScenario returns declared warnings and rejects ones that name a missing lane', async () => {
  const j = (v) => ({ ok: true, json: async () => v });
  const mk = (warnings) => async (url) => (url.endsWith('s.json')
    ? j({ lanes: [{ title: 'A', url: 'a.json' }, { title: 'B', url: 'b.json' }], warnings })
    : j([{ at: 0, type: 'end', outcome: 'deployed' }]));
  const ok = await loadScenario('r/s.json', mk([{ runs: [0, 1], reason: 'same code' }]));
  assert.equal(ok.warnings[0].reason, 'same code');
  assert.deepEqual((await loadScenario('r/s.json', mk(undefined))).warnings, []);
  await assert.rejects(loadScenario('r/s.json', mk([{ runs: [0, 5], reason: 'x' }])), /Recording/);
});
