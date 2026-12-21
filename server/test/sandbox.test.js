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

// ---------- runaway tests are killed with their whole process group ----------

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 50)); } return true; };

// A test file that records its own pid and then never finishes.
const hangingTest = (pidFile) => `import { test } from 'node:test'; import { writeFileSync } from 'node:fs';
test('hangs', () => { writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); for (;;) {} });`;
const pidFileIn = () => path.join(mkdtempSync(path.join(tmpdir(), 'factory-pid-')), 'pid');
const readPid = (f) => Number(readFileSync(f, 'utf8'));
import { existsSync as exists } from 'node:fs';

test('the timeout kills the test subprocess too, and reports a failure', () =>
  withSandbox(async (sb) => {
    const pidFile = pidFileIn();
    await sb.applyFiles([{ path: 'test/hang.test.js', content: hangingTest(pidFile) }]);
    const r = await sb.runTests({ timeoutMs: 1500 });
    assert.ok(r.failed >= 1);
    assert.ok(exists(pidFile), 'the hanging test started');
    assert.ok(await until(() => !alive(readPid(pidFile))), 'the hanging test process is gone');
  }));

test('aborting stops the tests quickly and kills their processes', () =>
  withSandbox(async (sb) => {
    const pidFile = pidFileIn();
    await sb.applyFiles([{ path: 'test/hang.test.js', content: hangingTest(pidFile) }]);
    const ac = new AbortController();
    const pending = sb.runTests({ signal: ac.signal });
    assert.ok(await until(() => exists(pidFile)), 'the hanging test started');
    const t0 = Date.now();
    ac.abort();
    const r = await pending;
    assert.ok(Date.now() - t0 < 3000, 'returned well before the 30s timeout');
    assert.ok(r.failed >= 1);
    assert.ok(await until(() => !alive(readPid(pidFile))), 'the hanging test process is gone');
  }));

test('an already-aborted signal never starts the tests', () =>
  withSandbox(async (sb) => {
    const ac = new AbortController();
    ac.abort();
    const r = await sb.runTests({ signal: ac.signal });
    assert.equal(r.passed, 0);
    assert.ok(r.failed >= 1);
  }));

import { assertSafePath } from '../sandbox.js';

test('assertSafePath is exported so callers can validate before touching the disk', () => {
  assert.equal(assertSafePath('src/a.js'), 'src/a.js');
  assert.equal(assertSafePath('test/x/y.test.js'), 'test/x/y.test.js');
  for (const bad of ['../etc/x', 'src/../../x', '/etc/passwd', 'package.json', 'src/', 'src\\a.js', '', null]) {
    assert.throws(() => assertSafePath(bad), /^Error: Unsafe path/, String(bad));
  }
});
