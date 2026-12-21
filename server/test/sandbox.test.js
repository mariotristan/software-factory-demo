import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createSandbox } from '../sandbox.js';

const SRC = new URL('../../sample-app', import.meta.url).pathname;

async function withSandbox(fn) {
  const sb = await createSandbox(SRC);
  try { await fn(sb); } finally { await sb.cleanup(); }
}

test('copies sample app and runs baseline tests passing (4 passed)', () =>
  withSandbox(async (sb) => {
    const r = await sb.runTests();
    assert.equal(r.passed, 4);
    assert.equal(r.failed, 0);
  }));

test('applyFiles writes new file then runTests counts it', () =>
  withSandbox(async (sb) => {
    await sb.applyFiles([{
      path: 'test/extra.test.js',
      content: "import { test } from 'node:test'; test('extra', () => {});",
    }]);
    assert.equal((await sb.runTests()).passed, 5);
  }));

test('rejects ../escape', () =>
  withSandbox(async (sb) => {
    await assert.rejects(sb.applyFiles([{ path: 'src/../../escape.js', content: 'x' }]), /^Error: Unsafe path/);
  }));

test('rejects absolute path', () =>
  withSandbox(async (sb) => {
    await assert.rejects(sb.applyFiles([{ path: '/etc/passwd', content: 'x' }]), /^Error: Unsafe path/);
  }));

test('rejects path outside src/ and test/', () =>
  withSandbox(async (sb) => {
    await assert.rejects(sb.applyFiles([{ path: 'package.json', content: '{}' }]), /^Error: Unsafe path/);
  }));

test('rejects the whole batch if any path is unsafe', () =>
  withSandbox(async (sb) => {
    await assert.rejects(sb.applyFiles([
      { path: 'src/ok.js', content: 'x' },
      { path: '../bad.js', content: 'x' },
    ]), /^Error: Unsafe path/);
    assert.equal(existsSync(`${sb.dir}/src/ok.js`), false);
  }));

test('reports failed count when a test fails', () =>
  withSandbox(async (sb) => {
    await sb.applyFiles([{
      path: 'test/bad.test.js',
      content: "import { test } from 'node:test'; import assert from 'node:assert'; test('bad', () => assert.equal(1, 2));",
    }]);
    const r = await sb.runTests();
    assert.equal(r.failed, 1);
    assert.equal(r.passed, 4);
  }));

test('cleanup removes dir', async () => {
  const sb = await createSandbox(SRC);
  assert.equal(existsSync(sb.dir), true);
  await sb.cleanup();
  assert.equal(existsSync(sb.dir), false);
});

test('model-written tests run without the API key in their environment', () =>
  withSandbox(async (sb) => {
    const prev = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'secret-for-test';
    try {
      await sb.applyFiles([{
        path: 'test/env.test.js',
        content: "import { test } from 'node:test'; import assert from 'node:assert'; test('no key', () => assert.equal(process.env.ANTHROPIC_API_KEY, undefined));",
      }]);
      const r = await sb.runTests();
      assert.equal(r.failed, 0);
      assert.equal(r.passed, 5);
    } finally {
      if (prev === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prev;
    }
  }));
