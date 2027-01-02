import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, lstatSync, existsSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSandbox, checkBaseline, testEnv } from '../sandbox.js';
import { loadProject, validatePassEnv, parseCliArgs, projectOptions, ProjectError } from '../project.js';

process.env.SANDBOX_TMP = mkdtempSync(path.join(tmpdir(), 'factory-sandbox-deps-'));
const FIX = new URL('./fixtures/projects/deps-app', import.meta.url).pathname;

// node_modules is git-ignored, so the small project that needs a package is assembled here.
function makeApp(deps = 'node_modules') {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'factory-deps-app-')), 'app');
  cpSync(FIX, dir, { recursive: true });
  if (deps) {
    mkdirSync(path.join(dir, deps, 'tinydep'), { recursive: true });
    writeFileSync(path.join(dir, deps, 'tinydep', 'package.json'), '{"name":"tinydep","main":"index.js"}');
    writeFileSync(path.join(dir, deps, 'tinydep', 'index.js'), 'module.exports = { shout: (s) => s.toUpperCase() };');
  }
  return dir;
}
const load = (dir, extra = {}) => loadProject({ dir, testCommand: `${process.execPath} tests/run.js`, writable: ['lib/', 'tests/'], ...extra });

test('without a dependency folder the project cannot find its package', async () => {
  const dir = makeApp();
  const sb = await createSandbox(dir, await load(dir));
  try { assert.equal((await sb.runTests()).failed, 1); } finally { await sb.cleanup(); }
});

for (const mode of ['link', 'copy']) {
  test(`a project with installed dependencies passes its baseline (${mode})`, async () => {
    const dir = makeApp();
    const project = await load(dir, { deps: 'node_modules', depsMode: mode });
    const b = await checkBaseline(dir, project);
    assert.equal(b.ok, true, b.output);
    const sb = await createSandbox(dir, project);
    try {
      assert.equal(lstatSync(path.join(sb.dir, 'node_modules')).isSymbolicLink(), mode === 'link');
      await assert.rejects(sb.applyFiles([{ path: 'node_modules/tinydep/index.js', content: 'x' }]), /Unsafe path/);
    } finally { await sb.cleanup(); }
    assert.ok(existsSync(path.join(dir, 'node_modules', 'tinydep', 'index.js')), 'cleanup leaves the original dependencies alone');
  });
}

test('a dependency folder with another name, such as .venv, is linked and not scanned as source', async () => {
  const dir = makeApp('.venv');
  const project = await load(dir, { deps: '.venv' });
  assert.equal(project.summary().files, 2); // lib/loud.js, tests/run.js: no .venv files
  assert.doesNotMatch(await project.context(), /\.venv/);
});

test('a baseline that already fails is reported, before any change', async () => {
  const dir = makeApp();
  writeFileSync(path.join(dir, 'lib', 'loud.js'), 'exports.loud = () => "broken";');
  const b = await checkBaseline(dir, await load(dir, { deps: 'node_modules' }));
  assert.equal(b.ok, false);
  assert.ok(b.failed >= 1);
});

test('only listed variables are passed, and secrets never are', async () => {
  const dir = makeApp();
  const project = await load(dir, { deps: 'node_modules', passEnv: ['TZ'] });
  const source = { PATH: '/bin', HOME: '/h', TZ: 'UTC', ANTHROPIC_API_KEY: 'sk-ant-fake', FACTORY_GITHUB_TOKEN: 'ghp_fake', OTHER: '1' };
  assert.deepEqual(testEnv(project, source), { PATH: '/bin', HOME: '/h', PYTHONDONTWRITEBYTECODE: '1', TZ: 'UTC' });
  assert.deepEqual(Object.keys(testEnv({}, source)).sort(), ['HOME', 'PATH', 'PYTHONDONTWRITEBYTECODE']);
  for (const bad of ['ANTHROPIC_API_KEY', 'FACTORY_GITHUB_TOKEN', 'GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_REGION', 'DB_PASSWORD', 'NPM_TOKEN', 'OPENAI_API_KEY', 'my secret', '1X', '']) {
    assert.throws(() => validatePassEnv([bad]), ProjectError, bad);
  }
  assert.deepEqual(validatePassEnv(['LANG', 'TZ', 'NODE_ENV']), ['LANG', 'TZ', 'NODE_ENV']);
});

test('a test process sees a passed variable but not the API key', async () => {
  const dir = makeApp();
  writeFileSync(path.join(dir, 'tests', 'env.js'), "if (process.env.ANTHROPIC_API_KEY || process.env.FACTORY_GITHUB_TOKEN) throw new Error('leak'); if (process.env.TZ !== 'UTC') throw new Error('TZ missing');");
  const project = await loadProject({ dir, testCommand: `${process.execPath} tests/env.js`, writable: ['lib/'], passEnv: ['TZ'] });
  const saved = { ...process.env };
  process.env.ANTHROPIC_API_KEY = 'sk-ant-fake'; process.env.FACTORY_GITHUB_TOKEN = 'ghp_fake'; process.env.TZ = 'UTC';
  const sb = await createSandbox(dir, project);
  try { const r = await sb.runTests(); assert.equal(r.failed, 0, r.output); } finally {
    await sb.cleanup();
    for (const k of ['ANTHROPIC_API_KEY', 'FACTORY_GITHUB_TOKEN', 'TZ']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('bad dependency folders and modes are refused', async () => {
  const dir = makeApp();
  for (const bad of ['../x', '/etc', 'a\\b', '.env', '.git', 'missing']) await assert.rejects(load(dir, { deps: bad }), ProjectError, bad);
  await assert.rejects(load(dir, { deps: 'node_modules', depsMode: 'mount' }), /mode/);
  await assert.rejects(load(dir, { deps: 'lib', writable: ['lib/'] }), /writable/);
});

test('flags and factory.project.json carry the new options', () => {
  assert.deepEqual(parseCliArgs(['--deps', 'node_modules', '--deps-mode=copy', '--pass-env', 'LANG,TZ']), { deps: 'node_modules', depsMode: 'copy', passEnv: ['LANG', 'TZ'] });
  const o = projectOptions({ argv: ['--app', '/p', '--test-command', 'x', '--deps', '.venv', '--pass-env', 'TZ'] });
  assert.equal(o.deps, '.venv');
  assert.deepEqual(o.passEnv, ['TZ']);
  assert.throws(() => projectOptions({ argv: ['--deps', 'node_modules'] }), /only apply/);
});
