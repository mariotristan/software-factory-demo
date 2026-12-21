import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');

test('package.json declares the Node version the code needs, and the README says the same', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.engines?.node, '>=22');
  assert.match(read('README.md'), /Node 22 or newer/);
  assert.doesNotMatch(read('README.md'), /Node 20/);
});
