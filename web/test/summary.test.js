import test from 'node:test';
import assert from 'node:assert/strict';
import { initialBatch, reduceBatch } from '../state.js';
import { changedFiles, shippedSummary } from '../summary.js';

const diff = (...paths) => paths.map((p) => `+++ ${p}\n+line`).join('\n\n');
const lane = (run, events) => events.map((e) => ({ ...e, run }));
const build = (...groups) => groups.flat().reduce(reduceBatch, initialBatch(['A', 'B', 'C']));

test('changedFiles reads the +++ headers of a diff, once each', () => {
  assert.deepEqual(changedFiles(diff('src/a.js', 'test/a.test.js', 'src/a.js')), ['src/a.js', 'test/a.test.js']);
  assert.deepEqual(changedFiles(''), []);
  assert.deepEqual(changedFiles(undefined), []);
  assert.deepEqual(changedFiles('no headers here'), []);
});

test('shippedSummary groups shipped items by file and explains the rest', () => {
  const b = build(
    lane(0, [{ at: 1, type: 'output', stage: 'coder', kind: 'diff', content: diff('src/orders.js', 'test/a.test.js') }, { at: 2, type: 'end', outcome: 'deployed' }]),
    lane(1, [{ at: 1, type: 'output', stage: 'coder', kind: 'diff', content: diff('src/orders.js') }, { at: 2, type: 'end', outcome: 'merged' }]),
    lane(2, [
      { at: 1, type: 'output', stage: 'coder', kind: 'diff', content: diff('src/secret.js') },
      { at: 2, type: 'output', stage: 'security', kind: 'findings', content: '- high: negative quantity\n- low: wording' },
      { at: 3, type: 'stage', stage: 'security', status: 'failed' },
      { at: 4, type: 'end', outcome: 'failed' }]),
  );
  const s = shippedSummary(b);
  assert.equal(s.total, 3);
  assert.equal(s.shipped, 2);
  assert.deepEqual(s.files.map((f) => [f.path, f.items]), [['src/orders.js', ['A', 'B']], ['test/a.test.js', ['A']]]);
  assert.equal(s.files[0].shared, true, 'two shipped items touched the same file');
  assert.equal(s.files[1].shared, false);
  assert.ok(!s.files.some((f) => f.path === 'src/secret.js'), 'files from items that did not ship are not listed');
  const c = s.items[2];
  assert.equal(c.outcome, 'failed');
  assert.match(c.reason, /security/);
  assert.match(c.reason, /negative quantity/);
  assert.match(s.headline, /2 of 3/);
});

test('shippedSummary copes with unfinished items and an empty batch', () => {
  assert.equal(shippedSummary(initialBatch([])).headline, 'Nothing has run yet.');
  const s = shippedSummary(build(lane(0, [{ at: 1, type: 'stage', stage: 'planner', status: 'running' }])));
  assert.equal(s.shipped, 0);
  assert.equal(s.finished, 0);
  assert.match(s.headline, /still running|not finished/i);
});

test('a rejected item says it was rejected at approval', () => {
  const s = shippedSummary(build(lane(0, [{ at: 1, type: 'end', outcome: 'rejected' }])));
  assert.match(s.items[0].reason, /rejected/i);
});

test('an item the tester gave up on says what the tester reported last', () => {
  const s = shippedSummary(build(lane(0, [
    { at: 1, type: 'log', stage: 'tester', text: 'FAIL third order gets 5% off' },
    { at: 2, type: 'log', stage: 'tester', text: 'Still failing after 2 fix attempts. A person needs to look at this.' },
    { at: 3, type: 'stage', stage: 'tester', status: 'failed' },
    { at: 4, type: 'end', outcome: 'failed' }])));
  assert.equal(s.items[0].reason, 'Stopped at tester: Still failing after 2 fix attempts. A person needs to look at this.');
});

test('a shipped item that opened a pull request links to it, and only to a GitHub pull request', () => {
  const deploy = (content) => lane(0, [{ at: 1, type: 'output', stage: 'deployer', kind: 'deploy', content }, { at: 2, type: 'end', outcome: 'deployed' }]);
  const good = shippedSummary(build(deploy('Opened pull request #7: https://github.com/acme/sandbox/pull/7. It is not merged: a person reviews and merges it on GitHub.')));
  assert.equal(good.items[0].link, 'https://github.com/acme/sandbox/pull/7');
  for (const bad of ['Opened pull request #7: https://evil.example/pull/7.', 'Opened pull request #7: javascript:alert(1)', 'Opened pull request #7: https://github.com.evil.example/a/b/pull/7', 'Deployed to staging (simulated).']) {
    assert.equal(shippedSummary(build(deploy(bad))).items[0].link, null, bad);
  }
});
