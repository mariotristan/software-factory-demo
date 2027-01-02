import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  parseCommand, parseCounts, parseIgnore, validateWritable, assertWritable, isSecretPath, scanProject, buildContext,
  loadProject, parseCliArgs, projectOptions, sampleProject, ProjectError, LIMITS,
} from '../project.js';

function makeDir(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-project-test-'));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

test('parseCommand splits words and keeps quoted text together, with no shell involved', () => {
  assert.deepEqual(parseCommand('pytest -q tests/'), ['pytest', '-q', 'tests/']);
  assert.deepEqual(parseCommand('python3 -m unittest discover -s "my tests"'), ['python3', '-m', 'unittest', 'discover', '-s', 'my tests']);
  assert.deepEqual(parseCommand("sh -c 'echo hi'"), ['sh', '-c', 'echo hi']);
  assert.deepEqual(parseCommand('echo ""'), ['echo', '']);
  assert.deepEqual(parseCommand('a && b'), ['a', '&&', 'b']); // plain words: nothing interprets them
});

test('parseCommand rejects empty, multi-line, oversized and unclosed commands', () => {
  for (const bad of ['', '   ', 'a\nb', 'x'.repeat(501), 'echo "oops', undefined, 5]) assert.throws(() => parseCommand(bad), ProjectError, String(bad));
});

test('parseCounts reads TAP, pytest, unittest and falls back to the exit code', () => {
  assert.deepEqual(parseCounts('# tests 5\n# pass 4\n# fail 1\n', 1), { passed: 4, failed: 1 });
  assert.deepEqual(parseCounts('===== 3 passed, 2 failed in 0.1s =====', 1), { passed: 3, failed: 2 });
  assert.deepEqual(parseCounts('===== 7 passed in 0.1s =====', 0), { passed: 7, failed: 0 });
  assert.deepEqual(parseCounts('collected 2 items\n1 passed, 1 error in 0.2s', 1), { passed: 1, failed: 1 });
  assert.deepEqual(parseCounts('Ran 4 tests in 0.001s\n\nOK\n', 0), { passed: 4, failed: 0 });
  assert.deepEqual(parseCounts('Ran 4 tests in 0.001s\n\nFAILED (failures=1, errors=1)\n', 1), { passed: 2, failed: 2 });
  assert.deepEqual(parseCounts('all good', 0), { passed: 1, failed: 0 });
  assert.deepEqual(parseCounts('boom', 2), { passed: 0, failed: 1 });
});

test('parseIgnore handles names, folders, anchors, wildcards and negation', () => {
  const ig = parseIgnore('# comment\n*.log\nbuild/\n/dist\ndocs/**/*.tmp\n!keep.log\n');
  assert.equal(ig('a.log', false), true);
  assert.equal(ig('sub/a.log', false), true);
  assert.equal(ig('keep.log', false), false);
  assert.equal(ig('build', true), true);
  assert.equal(ig('build', false), false); // "build/" only matches folders
  assert.equal(ig('dist', true), true);
  assert.equal(ig('sub/dist', true), false); // anchored to the root
  assert.equal(ig('docs/a/b/x.tmp', false), true);
  assert.equal(ig('src/a.js', false), false);
});

test('validateWritable keeps folders and files and refuses the root, parents, absolute and odd paths', () => {
  assert.deepEqual(validateWritable(['lib/', 'tests', 'setup.cfg']), ['lib/', 'tests', 'setup.cfg']);
  assert.deepEqual(validateWritable(['./lib']), ['lib']);
  for (const bad of [[], ['.'], ['./'], ['/'], ['/etc/'], ['../x/'], ['a/../../b'], ['a\\b'], ['.git/hooks/'], ['node_modules/x/'], [''], 'src/', [5]]) {
    assert.throws(() => validateWritable(bad), ProjectError, JSON.stringify(bad));
  }
});

test('assertWritable follows the allow-list and refuses traversal, absolute paths and protected folders', () => {
  const allow = ['lib/', 'tests/', 'setup.cfg'];
  assert.equal(assertWritable('lib/a/b.py', allow), 'lib/a/b.py');
  assert.equal(assertWritable('setup.cfg', allow), 'setup.cfg');
  for (const bad of ['lib/../secrets.py', '../lib/a.py', '/lib/a.py', 'lib\\a.py', 'src/a.js', 'setup.cfg/x', 'lib/', '', 'lib/a\0.py', '.git/config', 'node_modules/x.js', 'library/a.py']) {
    assert.throws(() => assertWritable(bad, allow), /Unsafe path/, JSON.stringify(bad));
  }
  assert.equal(assertWritable('src/x.js'), 'src/x.js'); // default: src/ and test/
  assert.throws(() => assertWritable('lib/x.js'), /Unsafe path/);
});

test('credential-looking files are recognised', () => {
  for (const p of ['.env', '.env.local', 'config/server.pem', 'id_rsa', '.npmrc', 'a/.aws/config', 'secrets.json', 'credentials']) assert.equal(isSecretPath(p), true, p);
  for (const p of ['src/env.js', 'README.md', 'environment.py', 'keys.js']) assert.equal(isSecretPath(p), false, p);
});

test('scanProject skips .git, node_modules, ignored files, symlinks and credentials', async () => {
  const dir = makeDir({ 'a.py': '1', 'src/b.py': '2', '.git/HEAD': 'x', 'node_modules/m/i.js': 'x', 'build/o.bin': 'x', 'notes.log': 'x', '.env': 'KEY=1', 'cfg/server.pem': 'x', '.gitignore': 'build/\n*.log\n' });
  symlinkSync('/etc/hosts', path.join(dir, 'hosts-link'));
  const scan = await scanProject(dir);
  assert.deepEqual(scan.files.map((f) => f.path), ['.gitignore', 'a.py', 'src/b.py']);
  assert.ok(scan.skipped >= 6);
});

test('scanProject refuses a missing folder, a file, and the file system root', async () => {
  await assert.rejects(scanProject('/definitely/not/here'), /does not exist/);
  const dir = makeDir({ 'f.txt': 'x' });
  await assert.rejects(scanProject(path.join(dir, 'f.txt')), /not a folder/);
  await assert.rejects(scanProject('/'), /root of the file system/);
});

test('scanProject rejects a project with too many files or too many bytes', async () => {
  const many = makeDir(Object.fromEntries([...Array(12)].map((_, i) => [`f${i}.txt`, 'x'])));
  await assert.rejects(scanProject(many, { ...LIMITS, maxFiles: 10 }), /too large \(more than 10 files\)/);
  const big = makeDir({ 'a.txt': 'x'.repeat(3000), 'b.txt': 'y'.repeat(3000) });
  await assert.rejects(scanProject(big, { ...LIMITS, maxBytes: 5000 }), /too large/);
  assert.equal((await scanProject(big)).files.length, 2); // fine under the real limits
});

test('big folders that are ignored do not count toward the limits', async () => {
  const dir = makeDir({ '.gitignore': 'vendor/\n', 'vendor/a.txt': 'x'.repeat(5000), 'ok.txt': 'x' });
  assert.equal((await scanProject(dir, { ...LIMITS, maxBytes: 1000 })).files.length, 2);
});

test('buildContext lists files and shows key files first, within the size budget, without secrets', async () => {
  const dir = makeDir({
    'README.md': '# Calc', 'calc.py': 'def add(a, b):\n    return a + b\n', 'tests/test_calc.py': 'import calc\n', 'data/blob.bin': 'x'.repeat(100),
    'lib/leaky.py': `TOKEN = "ghp_${'a'.repeat(36)}"\n`, 'lib/huge.py': 'y = 1\n'.repeat(5000), 'lib/bin.dat': 'a\0b',
  });
  const scan = await scanProject(dir);
  const ctx = await buildContext(scan, { keyFiles: ['calc.py'], writable: ['lib/', 'tests/'], limits: { ...LIMITS, maxContextChars: 7000 } });
  assert.match(ctx, /^Files in the project \(7\):/);
  assert.match(ctx, /calc\.py \(\d+ bytes\)/);
  assert.ok(ctx.indexOf('--- calc.py') < ctx.indexOf('--- README.md'), 'configured key files come first');
  assert.match(ctx, /--- tests\/test_calc\.py/);
  assert.doesNotMatch(ctx, /ghp_/); // a file with a key in it is not sent
  assert.doesNotMatch(ctx, /--- lib\/bin\.dat/); // binary
  assert.doesNotMatch(ctx, /--- data\/blob\.bin/); // not a key file and not writable
  assert.ok(ctx.length < 9000, `context is bounded (${ctx.length})`);
  assert.match(ctx, /\.\.\. \(file continues\)/); // a long file is clipped, not dropped... when it fits the budget
});

test('buildContext caps the file list and shows files an earlier item already approved', async () => {
  const dir = makeDir(Object.fromEntries([...Array(30)].map((_, i) => [`f${String(i).padStart(2, '0')}.txt`, 'x'])));
  const scan = await scanProject(dir);
  const ctx = await buildContext(scan, { writable: ['f00.txt'], baseline: { 'f00.txt': 'CHANGED', 'new.txt': 'NEW' }, limits: { ...LIMITS, maxTreeLines: 5 } });
  assert.match(ctx, /\.\.\. and 26 more/);
  assert.match(ctx, /--- f00\.txt\nCHANGED/);
  const all = await buildContext(scan, { baseline: { 'new.txt': 'NEW' } });
  assert.match(all, /new\.txt \(3 bytes\) \(new, from an item already approved\)/);
});

test('loadProject validates the command, the allow-list and the key files, and describes itself', async () => {
  const dir = makeDir({ 'calc.py': 'x', 'tests/t.py': 'y' });
  const p = await loadProject({ dir, testCommand: 'python3 -m unittest discover -s tests', writable: ['calc.py', 'tests/'], keyFiles: ['calc.py'] });
  assert.equal(p.custom, true);
  assert.deepEqual(p.argv, ['python3', '-m', 'unittest', 'discover', '-s', 'tests']);
  assert.deepEqual(p.summary(), { name: path.basename(p.dir), custom: true, testCommand: 'python3 -m unittest discover -s tests', writable: ['calc.py', 'tests/'], writeBack: 'patch', files: 2 });
  assert.match(await p.context({ 'calc.py': 'NEWER' }), /--- calc\.py\nNEWER/);
  await assert.rejects(loadProject({ dir, testCommand: '' }), ProjectError);
  await assert.rejects(loadProject({ dir, testCommand: 'x', writable: ['../x/'] }), ProjectError);
  await assert.rejects(loadProject({ dir, testCommand: 'x', keyFiles: ['../../etc/passwd'] }), ProjectError);
  await assert.rejects(loadProject({ dir, testCommand: 'x', keyFiles: Array(9).fill('a') }), ProjectError);
  await assert.rejects(loadProject({ dir: '', testCommand: 'x' }), ProjectError);
});

test('the sample project keeps the original behaviour: one file, the original wording', async () => {
  const SRC = new URL('../../sample-app', import.meta.url).pathname;
  const p = sampleProject(SRC);
  assert.equal(p.custom, false);
  assert.match(await p.context(), /export function createStore/);
  assert.equal(await p.context({ 'src/orders.js': 'SHIPPED' }), 'SHIPPED');
  assert.deepEqual(p.writable, ['src/', 'test/']);
});

test('parseCliArgs reads --flag value and --flag=value, and refuses unknown or valueless flags', () => {
  assert.deepEqual(parseCliArgs(['--app', 'x', '--test-command=pytest -q', '--writable', 'lib/, tests/', '--key-files', 'a.py']), { app: 'x', testCommand: 'pytest -q', writable: ['lib/', 'tests/'], keyFiles: ['a.py'] });
  assert.throws(() => parseCliArgs(['--nope', '1']), /Unknown option/);
  assert.throws(() => parseCliArgs(['--app']), /needs a value/);
  assert.throws(() => parseCliArgs(['--app', '--test-command', 'x']), /needs a value/);
});

test('projectOptions: nothing given means the sample app; flags win over the file; the command is required', () => {
  assert.equal(projectOptions({ argv: [] }), null);
  assert.throws(() => projectOptions({ argv: ['--test-command', 'x'] }), /only apply together with --app/);
  assert.throws(() => projectOptions({ argv: ['--app', '/p'] }), /needs --test-command/);
  const dir = makeDir({ 'factory.project.json': JSON.stringify({ app: 'proj', testCommand: 'from-file', writable: ['lib/'] }) });
  const file = path.join(dir, 'factory.project.json');
  assert.deepEqual(projectOptions({ argv: [], file }), { dir: path.join(dir, 'proj'), testCommand: 'from-file', writable: ['lib/'] });
  assert.equal(projectOptions({ argv: ['--test-command', 'from-flag'], file }).testCommand, 'from-flag');
  assert.equal(projectOptions({ argv: ['--app', '/tmp/x', '--test-command', 'c'], file, cwd: '/' }).dir, '/tmp/x');
  const bad = makeDir({ 'p.json': '{"app":"x","testCommand":"c","shell":"yes"}' });
  assert.throws(() => projectOptions({ file: path.join(bad, 'p.json') }), /not a known project setting/);
  const broken = makeDir({ 'p.json': '{nope' });
  assert.throws(() => projectOptions({ file: path.join(broken, 'p.json') }), /not valid JSON/);
});

test('scanProject leaves out a folder it cannot read instead of crashing', { skip: process.getuid?.() === 0 && 'root can read everything' }, async () => {
  const dir = makeDir({ 'ok.txt': 'x', 'private/secret.txt': 'x' });
  chmodSync(path.join(dir, 'private'), 0o000);
  try {
    const scan = await scanProject(dir);
    assert.deepEqual(scan.files.map((f) => f.path), ['ok.txt']);
    assert.ok(scan.skipped >= 1);
  } finally { chmodSync(path.join(dir, 'private'), 0o755); }
});
