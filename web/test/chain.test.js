import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sealAudit, verifyAudit, signBundle } from '../chain.js';

const rows = [
  { item: 'A', seconds: 0, actor: 'Planner agent', action: 'started' },
  { item: 'A', seconds: 1.5, actor: 'A person', action: 'approved' },
  { type: 'budget', limit: 5 }, // a different entry shape is chained the same way
  { item: 'B', seconds: 2, actor: 'Factory', action: 'item ended as deployed' },
];
const seal = () => sealAudit({ format: 'software-factory-audit', version: 1, entries: rows });
const clone = (x) => JSON.parse(JSON.stringify(x));

test('an untouched trail verifies, and each entry names the one before', async () => {
  const b = await seal();
  assert.equal(b.entries[1].prev, b.entries[0].hash);
  assert.equal(b.finalHash, b.entries.at(-1).hash);
  assert.equal((await verifyAudit(b)).ok, true);
});

test('an edited entry is reported at its position', async () => {
  const b = clone(await seal());
  b.entries[1].action = 'rejected';
  const r = await verifyAudit(b);
  assert.deepEqual([r.ok, r.index], [false, 2]);
});

test('a removed entry is reported where it was', async () => {
  const b = clone(await seal());
  b.entries.splice(1, 1);
  const r = await verifyAudit(b);
  assert.deepEqual([r.ok, r.index], [false, 2]);
});

test('an added entry is reported', async () => {
  const b = clone(await seal());
  b.entries.splice(2, 0, { item: 'X', seconds: 0, actor: 'A person', action: 'approved' });
  const r = await verifyAudit(b);
  assert.deepEqual([r.ok, r.index], [false, 3]);
});

test('reordered entries are reported', async () => {
  const b = clone(await seal());
  [b.entries[1], b.entries[2]] = [b.entries[2], b.entries[1]];
  const r = await verifyAudit(b);
  assert.deepEqual([r.ok, r.index], [false, 2]);
});

test('a truncated trail is reported, even with the last entries cut cleanly', async () => {
  const b = clone(await seal());
  b.entries.length = 2;
  const r = await verifyAudit(b);
  assert.equal(r.ok, false);
  assert.match(r.message, /removed from the end/);
});

test('signing needs the key, and a wrong key or a replaced final hash fails', async () => {
  const signed = await signBundle(await seal(), 'secret');
  assert.equal((await verifyAudit(signed, 'secret')).signed, true);
  assert.equal((await verifyAudit(signed, 'other')).ok, false);
  assert.equal((await verifyAudit(await seal(), 'secret')).ok, false); // unsigned but a key is expected
  assert.match((await verifyAudit(signed)).message, /signed/);
  await assert.rejects(() => signBundle(signed, ''));
});

test('the verify-audit command exits 0 for ok and 1 for a changed file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'audit-'));
  const good = join(dir, 'good.json'); const bad = join(dir, 'bad.json');
  const b = await seal();
  await writeFile(good, JSON.stringify(b));
  const t = clone(b); t.entries[0].action = 'x';
  await writeFile(bad, JSON.stringify(t));
  const run = (f) => promisify(execFile)(process.execPath, ['scripts/verify-audit.js', f], { env: { PATH: process.env.PATH } });
  assert.match((await run(good)).stdout, /^ok/);
  await assert.rejects(() => run(bad), (e) => e.code === 1 && /Entry 1 was changed/.test(e.stderr));
});
