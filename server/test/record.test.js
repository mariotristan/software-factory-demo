import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordRun, CANNED_REQUIREMENT } from '../../scripts/record.js';

const SRC = new URL('../../sample-app', import.meta.url).pathname;
const llm = () => {
  const replies = [
    '1. add tests',
    JSON.stringify({ files: [{ path: 'test/d.test.js', content: "import { test } from 'node:test'; test('d', () => {});" }] }),
    JSON.stringify({ findings: [] }),
  ];
  return { complete: async () => replies.shift() };
};

test('recordRun auto-approves the gate and ends deployed', async () => {
  const events = await recordRun({ llm: llm(), srcDir: SRC });
  assert.equal(events.at(-1).type, 'end');
  assert.equal(events.at(-1).outcome, 'deployed');
  assert.ok(events.some((e) => e.type === 'gate' && e.status === 'waiting'));
});

test('recordRun throws when the run does not end deployed', async () => {
  const bad = { complete: async () => 'not json' };
  await assert.rejects(recordRun({ llm: bad, srcDir: SRC }), /did not end deployed/);
});

test('canned requirement matches the spec', () => {
  assert.equal(
    CANNED_REQUIREMENT,
    'Add a discount code endpoint: POST /orders/:id/discount with {"code": "SAVE10"} applies 10% off; unknown codes return 400.',
  );
});
