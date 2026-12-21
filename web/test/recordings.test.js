import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { loadRecording } from '../player.js';

const DIR = new URL('../recordings/', import.meta.url);
const TYPES = new Set(['stage', 'log', 'output', 'gate', 'metrics', 'error', 'end']);
const STAGES = new Set(['requirement', 'planner', 'coder', 'tester', 'security', 'deployer']);
const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));

test('at least one recording ships with the demo', () => assert.ok(files.length > 0));

for (const file of files) {
  test(`${file} loads, follows the event schema and ends deployed`, async () => {
    const events = await loadRecording(file, async () => ({
      ok: true, status: 200, json: async () => JSON.parse(readFileSync(new URL(file, DIR), 'utf8')),
    }));
    for (const e of events) {
      assert.ok(TYPES.has(e.type), `unknown type ${e.type}`);
      if (e.stage) assert.ok(STAGES.has(e.stage), `unknown stage ${e.stage}`);
    }
    assert.deepEqual(events.map((e) => e.at), [...events.map((e) => e.at)].sort((a, b) => a - b), 'at is non-decreasing');
    assert.equal(events.at(-1).type, 'end');
    assert.equal(events.at(-1).outcome, 'deployed');
  });
}
