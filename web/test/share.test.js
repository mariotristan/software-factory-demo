import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeRun, decodeRun, shareUrl, runFromHash, MAX_LINK_CHARS } from '../share.js';

const bundle = {
  format: 'software-factory-run', version: 1, savedAt: '2026-01-01T00:00:00.000Z', conflicts: [], warnings: [],
  lanes: [{ title: 'Item', events: [{ at: 0, type: 'stage', stage: 'planner', status: 'running' }, { at: 5, type: 'end', outcome: 'deployed' }] }],
};

test('a run survives encode then decode, and the text is safe in a URL', async () => {
  const text = await encodeRun(bundle);
  assert.match(text, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(await decodeRun(text), bundle);
});

test('a long repetitive run compresses well below its JSON size', async () => {
  const big = { ...bundle, lanes: [{ title: 'Big', events: Array.from({ length: 400 }, (_, i) => ({ at: i, type: 'log', stage: 'coder', text: 'Changed 2 file(s): src/orders.js' })) }] };
  const text = await encodeRun(big);
  assert.ok(text.length < JSON.stringify(big).length / 5);
});

test('decodeRun rejects text that is not a run', async () => {
  await assert.rejects(() => decodeRun('not*base64'), /link/i);
  await assert.rejects(() => decodeRun('AAAA'), /link/i);
  await assert.rejects(() => decodeRun(''), /link/i);
});

test('shareUrl puts the run in the fragment of the page address, dropping any old query and fragment', async () => {
  const url = await shareUrl(bundle, 'https://example.com/demo/index.html?x=1#old');
  assert.match(url, /^https:\/\/example\.com\/demo\/index\.html#run=[A-Za-z0-9_-]+$/);
});

test('shareUrl refuses a run that would make an unwieldy link', async () => {
  const huge = { ...bundle, lanes: [{ title: 'Huge', events: Array.from({ length: 6000 }, (_, i) => ({ at: i, type: 'log', stage: 'coder', text: `random ${Math.random()} ${i}` })) }] };
  await assert.rejects(() => shareUrl(huge, 'https://example.com/'), /too large/i);
  assert.ok(MAX_LINK_CHARS >= 20000);
});

test('runFromHash finds the encoded run or returns null', () => {
  assert.equal(runFromHash('#run=abc_-9'), 'abc_-9');
  assert.equal(runFromHash('#other'), null);
  assert.equal(runFromHash(''), null);
});

test('a small link that unpacks to something huge is refused', async () => {
  const { gzipSync } = await import('node:zlib');
  const bomb = gzipSync(Buffer.alloc(5_000_000, 97)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.ok(bomb.length < 20000);
  await assert.rejects(() => decodeRun(bomb), /link/i);
});
