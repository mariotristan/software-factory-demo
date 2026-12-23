import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, symlinkSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSandbox } from '../sandbox.js';
import { loadProject } from '../project.js';

process.env.SANDBOX_TMP = mkdtempSync(path.join(tmpdir(), 'factory-sandbox-project-'));
const FIX = new URL('./fixtures/projects/', import.meta.url).pathname;
const SCRIPT = path.join(FIX, 'script-app');
const PYTHON = path.join(FIX, 'python-app');
const hasPython = spawnSync('python3', ['--version']).status === 0;

const scriptProject = () => loadProject({ dir: SCRIPT, testCommand: 'node tests/run.mjs', writable: ['lib/', 'tests/'], keyFiles: ['lib/greet.mjs'] });

async function withSandbox(dir, project, fn) {
  const sb = await createSandbox(dir, project);
  try { await fn(sb); } finally { await sb.cleanup(); }
}

test('a plain-script project runs its own command; exit code decides pass or fail', async () => {
  const project = await scriptProject();
  await withSandbox(SCRIPT, project, async (sb) => {
    assert.deepEqual({ ...(await sb.runTests()), output: undefined }, { passed: 1, failed: 0, output: undefined });
    await sb.applyFiles([{ path: 'tests/bad.check.mjs', content: "throw new Error('nope');" }]);
    const r = await sb.runTests();
    assert.equal(r.failed, 1);
    assert.match(r.output, /nope/);
  });
});

test('a Python project runs with unittest and counts its tests', { skip: !hasPython && 'python3 is not installed' }, async () => {
  const project = await loadProject({ dir: PYTHON, testCommand: 'python3 -m unittest discover -s tests', writable: ['calc.py', 'tests/'], keyFiles: ['calc.py'] });
  await withSandbox(PYTHON, project, async (sb) => {
    assert.deepEqual({ passed: (await sb.runTests()).passed, failed: 0 }, { passed: 1, failed: 0 });
    await sb.applyFiles([{ path: 'calc.py', content: 'def add(a, b):\n    return a - b\n' }]);
    const r = await sb.runTests();
    assert.equal(r.failed, 1);
    assert.match(r.output, /AssertionError/);
  });
});

test('only the allow-list can be written: other project files, traversal and absolute paths are refused', async () => {
  const project = await scriptProject();
  await withSandbox(SCRIPT, project, async (sb) => {
    await sb.applyFiles([{ path: 'lib/new.mjs', content: 'export const x = 1;' }]);
    for (const bad of ['README.md', 'package.json', 'lib/../README.md', '../escape.mjs', '/etc/passwd', 'src/orders.js', '.git/hooks/pre-commit', 'node_modules/x.js']) {
      await assert.rejects(sb.applyFiles([{ path: bad, content: 'x' }]), /Unsafe path/, bad);
    }
    assert.equal(readFileSync(path.join(sb.dir, 'README.md'), 'utf8').startsWith('# Greeter'), true);
  });
});

test('a custom project does not get the sample app package.json shim', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-own-'));
  cpSync(SCRIPT, dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), '{"name":"mine","type":"commonjs"}\n');
  const project = await loadProject({ dir, testCommand: 'node tests/run.mjs', writable: ['lib/', 'tests/'] });
  await withSandbox(dir, project, async (sb) => {
    assert.equal(JSON.parse(readFileSync(path.join(sb.dir, 'package.json'), 'utf8')).name, 'mine');
  });
});

test('the sandbox copy leaves out .git, node_modules, credentials, ignored files and symlinks', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-own-'));
  cpSync(SCRIPT, dir, { recursive: true });
  for (const [rel, text] of Object.entries({ '.git/config': 'x', 'node_modules/a/i.js': 'x', '.env': 'SECRET=1', 'keys/server.pem': 'x', 'out/big.js': 'x', '.gitignore': 'out/\n' })) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  symlinkSync('/etc/hosts', path.join(dir, 'link'));
  const project = await loadProject({ dir, testCommand: 'node tests/run.mjs', writable: ['lib/'] });
  await withSandbox(dir, project, async (sb) => {
    for (const gone of ['.git', 'node_modules', '.env', 'keys/server.pem', 'out', 'link']) assert.equal(existsSync(path.join(sb.dir, gone)), false, gone);
    assert.equal(existsSync(path.join(sb.dir, 'lib/greet.mjs')), true);
  });
});

test('a runaway custom command is killed at the timeout and counts as a failure', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-own-'));
  writeFileSync(path.join(dir, 'hang.mjs'), 'console.log("# pass 5"); setInterval(() => {}, 1000);');
  const project = await loadProject({ dir, testCommand: 'node hang.mjs', writable: ['x/'] });
  await withSandbox(dir, project, async (sb) => {
    const r = await sb.runTests({ timeoutMs: 400 });
    assert.equal(r.failed >= 1, true); // partial output never turns a timeout into a pass
  });
});

test('the command sees a minimal environment: no API key, no token', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-own-'));
  writeFileSync(path.join(dir, 'env.mjs'), 'const bad = Object.keys(process.env).filter((k) => /KEY|TOKEN|SECRET/.test(k)); if (bad.length) { console.log("LEAK " + bad); process.exit(1); } console.log("clean");');
  process.env.ANTHROPIC_API_KEY = 'test-value-not-a-key';
  process.env.FACTORY_GITHUB_TOKEN = 'test-value-not-a-token';
  try {
    const project = await loadProject({ dir, testCommand: 'node env.mjs', writable: ['x/'] });
    await withSandbox(dir, project, async (sb) => {
      const r = await sb.runTests();
      assert.equal(r.failed, 0, r.output);
      assert.match(r.output, /clean/);
    });
  } finally { delete process.env.ANTHROPIC_API_KEY; delete process.env.FACTORY_GITHUB_TOKEN; }
});

test('a command that is not installed fails the run with a readable message, not a crash', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-own-'));
  writeFileSync(path.join(dir, 'a.txt'), 'x');
  const project = await loadProject({ dir, testCommand: 'definitely-not-a-real-test-runner --go', writable: ['x/'] });
  await withSandbox(dir, project, async (sb) => {
    const r = await sb.runTests();
    assert.equal(r.failed, 1);
  });
});

test('an oversized project is refused before anything is copied, and no sandbox folder is left behind', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-own-'));
  for (let i = 0; i < 6; i++) writeFileSync(path.join(dir, `f${i}.txt`), 'x');
  const project = await loadProject({ dir, testCommand: 'node -v', writable: ['x/'] });
  project.limits = { maxFiles: 3, maxBytes: 1e6, maxTreeLines: 10, maxContextChars: 1000, maxFileChars: 1000 };
  const { readdirSync } = await import('node:fs');
  const before = readdirSync(process.env.SANDBOX_TMP).length;
  await assert.rejects(createSandbox(dir, project), /too large/);
  assert.equal(readdirSync(process.env.SANDBOX_TMP).length, before);
});
