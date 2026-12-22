import test from 'node:test';
import assert from 'node:assert/strict';
import { initialBatch, reduceBatch } from '../state.js';
import { laneRecording, scenarioBundle, findSecrets, parseBundle, saveRun, listRuns, MAX_SAVED } from '../export.js';
import { validateEvents } from '../validate.js';

const play = (events) => events.reduce(reduceBatch, initialBatch(['One', 'Two']));
const lane0 = [
  { at: 0, type: 'stage', stage: 'requirement', status: 'running', run: 0 },
  { at: 100, type: 'stage', stage: 'requirement', status: 'done', run: 0 },
  { at: 200, type: 'end', outcome: 'failed', run: 0 },
];
const lane1 = [{ at: 0, type: 'stage', stage: 'requirement', status: 'running', run: 1 }, { at: 50, type: 'end', outcome: 'deployed', run: 1 }];
const conflict = { at: 120, type: 'conflict', status: 'found', runs: [0, 1], files: ['src/a.js'], details: [{ run: 0, snippet: 'a' }, { run: 1, snippet: 'b' }] };
const batch = play([...lane0, ...lane1, conflict]);

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };

test('laneRecording drops the lane tag and passes the shared schema check', () => {
  const rec = laneRecording(batch, 0);
  assert.equal(rec.length, 3);
  assert.ok(rec.every((e) => !('run' in e)));
  assert.deepEqual(validateEvents(rec), []);
});

test('scenarioBundle holds every lane and the conflicts, and round-trips through parseBundle', () => {
  const bundle = scenarioBundle(batch, new Date('2026-01-01T00:00:00Z'));
  assert.equal(bundle.lanes.length, 2);
  assert.equal(bundle.conflicts.length, 1);
  assert.equal(bundle.savedAt, '2026-01-01T00:00:00.000Z');
  const back = parseBundle(JSON.parse(JSON.stringify(bundle)));
  assert.equal(back.lanes[1].title, 'Two');
  assert.deepEqual(back.conflicts[0].runs, [0, 1]);
});

test('parseBundle accepts a single recording and refuses anything else', () => {
  const single = parseBundle(laneRecording(batch, 1));
  assert.equal(single.lanes.length, 1);
  assert.deepEqual(single.conflicts, []);
  for (const bad of [null, 5, 'x', {}, { lanes: [] }, { lanes: [{ title: 'A', events: [{ type: 'nope', at: 0 }] }] }, [{ type: 'stage' }]]) {
    assert.throws(() => parseBundle(bad), /Saved run|Recording/, JSON.stringify(bad));
  }
});

test('findSecrets spots API keys, home folders and key variables, and nothing else', () => {
  assert.ok(findSecrets('key sk-ant-api03-abcDEF123').length);
  assert.ok(findSecrets('/Users/someone/code/app').length);
  assert.ok(findSecrets('/home/runner/work').length);
  assert.ok(findSecrets('ANTHROPIC_API_KEY=abc').length);
  assert.deepEqual(findSecrets('+++ src/orders.js\n+const total = items.length;'), []);
});

test('scenarioBundle of the shipped recordings contains no secrets', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../recordings/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    assert.deepEqual(findSecrets(readFileSync(new URL(f, dir), 'utf8')), [], f);
  }
});

test('saved runs keep only the newest MAX_SAVED, newest first, and survive a broken store', () => {
  const store = memory();
  for (let i = 0; i < MAX_SAVED + 2; i++) assert.equal(saveRun(store, scenarioBundle(batch, new Date(2026, 0, 1, 0, 0, i))), true);
  const runs = listRuns(store);
  assert.equal(runs.length, MAX_SAVED);
  assert.ok(runs[0].savedAt > runs[1].savedAt);
  store.setItem('sf-runs', '{not json');
  assert.deepEqual(listRuns(store), []);
  assert.deepEqual(listRuns(null), []);
});

test('a run that is too large to store is skipped instead of breaking the page', () => {
  const big = { ...scenarioBundle(batch), lanes: [{ title: 'x', events: [{ at: 0, type: 'log', stage: 'coder', text: 'y'.repeat(600_000) }] }] };
  assert.equal(saveRun(memory(), big), false);
  const full = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  assert.equal(saveRun(full, scenarioBundle(batch)), false);
});

test('overlap warnings are saved with the run and read back, and bad ones are rejected', async () => {
  const { scenarioBundle, parseBundle } = await import('../export.js');
  const ev = [{ at: 0, type: 'end', outcome: 'deployed' }];
  const batch = { lanes: [{ title: 'A', events: ev }, { title: 'B', events: ev }], conflicts: [], warnings: [{ runs: [0, 1], reason: 'same code' }] };
  const bundle = scenarioBundle(batch);
  assert.deepEqual(bundle.warnings, [{ runs: [0, 1], reason: 'same code' }]);
  assert.deepEqual(parseBundle(bundle).warnings, [{ runs: [0, 1], reason: 'same code' }]);
  assert.deepEqual(parseBundle({ ...bundle, warnings: undefined }).warnings, []);
  assert.throws(() => parseBundle({ ...bundle, warnings: [{ runs: [0, 9], reason: 'x' }] }), /warning/);
});

test('findSecrets also catches GitHub tokens', async () => {
  const { findSecrets } = await import('../export.js');
  assert.deepEqual(findSecrets('token ghp_abcdefghijklmnopqrstuvwxyz0123456789'), ['a GitHub token']);
  assert.deepEqual(findSecrets('github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz'), ['a GitHub token']);
  assert.deepEqual(findSecrets('a normal sentence about ghp and github'), []);
});
