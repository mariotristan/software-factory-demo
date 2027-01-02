import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeBack, availableTargets, branchName, WriteBackError } from '../writeback.js';
import { loadProject, parseCliArgs, projectOptions } from '../project.js';
import { createServer } from '../server.js';

const gitIn = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
const WEB = new URL('../../web', import.meta.url).pathname;

// A throwaway repository with one commit, some uncommitted work and an untracked file.
function makeRepo({ commit = true } = {}) {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'factory-wb-')), 'app');
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  mkdirSync(path.join(dir, 'tests'));
  writeFileSync(path.join(dir, 'lib/greet.mjs'), 'export const greet = (n) => `hi ${n}`;\n');
  writeFileSync(path.join(dir, 'README.md'), 'readme\n');
  gitIn(dir, 'init', '-q', '-b', 'main');
  if (commit) {
    gitIn(dir, 'add', '-A');
    gitIn(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'first');
  }
  return dir;
}
const load = (dir, extra = {}) => loadProject({ dir, testCommand: 'node tests/run.mjs', writable: ['lib/', 'tests/'], ...extra });
const CHANGES = {
  'lib/greet.mjs': 'export const greet = (n) => `hello ${n}`;\n',
  'lib/shout.mjs': 'export const shout = (s) => s.toUpperCase();\n',
};

test('a patch applies cleanly with git apply to the original folder, and nothing is written to it', async () => {
  const dir = makeRepo();
  const before = gitIn(dir, 'status', '--porcelain');
  const project = await load(dir);
  const r = await writeBack({ project, target: 'patch', changes: CHANGES, title: 'Add shout' });
  assert.equal(r.target, 'patch');
  assert.match(r.patch, /^diff --git a\/lib\/greet\.mjs b\/lib\/greet\.mjs/m);
  assert.match(r.patch, /new file mode/);
  assert.equal(gitIn(dir, 'status', '--porcelain'), before, 'the project is untouched');
  // Apply it to a fresh copy of the original folder (a folder that is not a git repository also works).
  const copy = path.join(mkdtempSync(path.join(tmpdir(), 'factory-wb-copy-')), 'c');
  mkdirSync(path.join(copy, 'lib'), { recursive: true });
  writeFileSync(path.join(copy, 'lib/greet.mjs'), readFileSync(path.join(dir, 'lib/greet.mjs')));
  writeFileSync(path.join(copy, 'p.patch'), r.patch);
  execFileSync('git', ['apply', '--check', 'p.patch'], { cwd: copy });
  execFileSync('git', ['apply', 'p.patch'], { cwd: copy });
  assert.equal(readFileSync(path.join(copy, 'lib/greet.mjs'), 'utf8'), CHANGES['lib/greet.mjs']);
  assert.equal(readFileSync(path.join(copy, 'lib/shout.mjs'), 'utf8'), CHANGES['lib/shout.mjs']);
});

test('a patch is made against the files as they are now, even with uncommitted edits, and needs no git repository', async () => {
  const dir = makeRepo({ commit: false });
  writeFileSync(path.join(dir, 'lib/greet.mjs'), 'export const greet = (n) => `yo ${n}`;\n'); // an edit git has never seen
  const r = await writeBack({ project: await load(dir), target: 'patch', changes: CHANGES, title: 't' });
  execFileSync('git', ['apply', '--check', '-'], { cwd: dir, input: r.patch }); // applies to the working folder as it is
});

test('the branch leaves the current branch, the index and uncommitted work untouched', async () => {
  const dir = makeRepo();
  writeFileSync(path.join(dir, 'lib/greet.mjs'), 'export const greet = (n) => `WIP ${n}`;\n'); // uncommitted edit
  writeFileSync(path.join(dir, 'lib/extra.mjs'), 'x\n'); // untracked
  writeFileSync(path.join(dir, 'README.md'), 'staged\n');
  gitIn(dir, 'add', 'README.md'); // staged
  const snap = () => ({ status: gitIn(dir, 'status', '--porcelain=v2', '--branch'), head: gitIn(dir, 'rev-parse', 'HEAD'), index: gitIn(dir, 'ls-files', '-s'), greet: readFileSync(path.join(dir, 'lib/greet.mjs'), 'utf8'), branches: gitIn(dir, 'branch', '--list') });
  const before = snap();
  const project = await load(dir, { writeBack: 'branch' });
  const r = await writeBack({ project, target: 'branch', changes: CHANGES, title: 'Add shout', confirmed: true });
  const after = snap();
  assert.equal(after.status, before.status);
  assert.equal(after.head, before.head);
  assert.equal(after.index, before.index);
  assert.equal(after.greet, before.greet);
  assert.match(r.branch, /^factory\/add-shout-/);
  assert.equal(gitIn(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(gitIn(dir, 'branch', '--list', r.branch).includes(r.branch), true);
  assert.equal(gitIn(dir, 'rev-parse', `${r.branch}~1`).trim(), before.head.trim(), 'one commit on top of HEAD');
  assert.equal(gitIn(dir, 'show', `${r.branch}:lib/greet.mjs`), CHANGES['lib/greet.mjs']);
  assert.equal(gitIn(dir, 'show', `${r.branch}:lib/shout.mjs`), CHANGES['lib/shout.mjs']);
  assert.equal(gitIn(dir, 'show', `${r.branch}:README.md`), 'readme\n', 'uncommitted edits are not in the branch');
  assert.equal(gitIn(dir, 'diff', '--name-only', 'HEAD', r.branch).trim().split('\n').sort().join(), 'lib/greet.mjs,lib/shout.mjs');
});

test('a project inside a larger repository gets the right paths in the branch', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'factory-wb-top-'));
  const dir = path.join(top, 'sub', 'app');
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  writeFileSync(path.join(dir, 'lib/greet.mjs'), 'a\n');
  gitIn(top, 'init', '-q');
  gitIn(top, 'add', '-A');
  gitIn(top, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x');
  const r = await writeBack({ project: await load(dir, { writeBack: 'branch' }), target: 'branch', changes: { 'lib/new.mjs': 'n\n' }, title: 'n', confirmed: true });
  assert.equal(gitIn(top, 'show', `${r.branch}:sub/app/lib/new.mjs`), 'n\n');
});

test('the branch is refused unless the operator allowed it and the person confirmed; no repository or commit is a plain error', async () => {
  const dir = makeRepo();
  await assert.rejects(writeBack({ project: await load(dir), target: 'branch', changes: CHANGES, title: 't', confirmed: true }), /not switched on/);
  const project = await load(dir, { writeBack: 'branch' });
  await assert.rejects(writeBack({ project, target: 'branch', changes: CHANGES, title: 't' }), /Confirm first/);
  await assert.rejects(writeBack({ project, target: 'branch', changes: CHANGES, title: 't', confirmed: 'yes' }), /Confirm first/);
  assert.equal(gitIn(dir, 'branch', '--list').trim(), '* main');
  const empty = makeRepo({ commit: false });
  await assert.rejects(writeBack({ project: await load(empty, { writeBack: 'branch' }), target: 'branch', changes: CHANGES, title: 't', confirmed: true }), /no commit yet/);
  const plain = mkdtempSync(path.join(tmpdir(), 'factory-wb-plain-'));
  mkdirSync(path.join(plain, 'lib'));
  writeFileSync(path.join(plain, 'lib/a.mjs'), 'a');
  await assert.rejects(writeBack({ project: await load(plain, { writeBack: 'branch' }), target: 'branch', changes: CHANGES, title: 't', confirmed: true }), WriteBackError);
  await assert.rejects(writeBack({ project, target: 'push', changes: CHANGES, title: 't' }), /Unknown target/);
  await assert.rejects(writeBack({ project, target: 'constructor', changes: CHANGES, title: 't' }), /Unknown target/);
});

test('paths outside the writable list, credentials and keys are refused for every target', async () => {
  const dir = makeRepo();
  const project = await load(dir, { writeBack: 'branch' });
  const tryBoth = (changes, re) => Promise.all(['patch', 'branch'].map((target) => assert.rejects(writeBack({ project, target, changes, title: 't', confirmed: true }), re)));
  await tryBoth({ 'README.md': 'x' }, /not allowed/);
  await tryBoth({ '../evil.mjs': 'x' }, /not allowed/);
  await tryBoth({ '/etc/passwd': 'x' }, /not allowed/);
  await tryBoth({ 'lib/.env': 'A=1' }, /not allowed/);
  await tryBoth({ '.git/config': 'x' }, /not allowed/);
  await tryBoth({ 'lib/ok.mjs': 'const k = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";' }, /key or token/);
  await tryBoth({}, /changed no files/);
  await tryBoth({ 'lib/greet.mjs': readFileSync(path.join(dir, 'lib/greet.mjs'), 'utf8') }, /Nothing to write back/);
  assert.equal(gitIn(dir, 'branch', '--list').trim(), '* main');
});

test('a symbolic link in the project is never followed', async () => {
  const dir = makeRepo();
  const outside = path.join(mkdtempSync(path.join(tmpdir(), 'factory-wb-out-')), 'secret.txt');
  writeFileSync(outside, 'top secret\n');
  execFileSync('ln', ['-s', outside, path.join(dir, 'lib/link.mjs')]);
  await assert.rejects(writeBack({ project: await load(dir), target: 'patch', changes: { 'lib/link.mjs': 'x\n' }, title: 't' }), /not a regular file/);
});

test('branch names are plain, prefixed and valid', () => {
  assert.match(branchName('Add  a "Shout"; rm -rf /'), /^factory\/add-a-shout-rm-rf-[0-9a-z]+$/);
  assert.match(branchName(''), /^factory\/change-/);
  assert.notEqual(branchName('main', 1), 'main');
});

test('--write-back is validated, read from flags and only applies with --app', async () => {
  assert.deepEqual(parseCliArgs(['--write-back', 'branch']), { writeBack: 'branch' });
  assert.equal(projectOptions({ argv: ['--app', '.', '--test-command', 'x', '--write-back', 'branch'] }).writeBack, 'branch');
  assert.throws(() => projectOptions({ argv: ['--write-back', 'branch'] }), /only apply together with --app/);
  await assert.rejects(load(makeRepo(), { writeBack: 'push' }), /--write-back must be one of/);
  assert.deepEqual(availableTargets(await load(makeRepo())), ['patch']);
  assert.deepEqual(availableTargets(await load(makeRepo(), { writeBack: 'branch' })).sort(), ['branch', 'patch']);
});

test('the server hands an approved item back, and nothing that was not approved', async () => {
  const dir = makeRepo();
  const project = await load(dir, { writeBack: 'branch' });
  const replies = ['1. add shout', JSON.stringify({ files: [{ path: 'lib/shout.mjs', content: CHANGES['lib/shout.mjs'] }, { path: 'tests/run.mjs', content: '' }] }), JSON.stringify({ findings: [] })];
  const server = createServer({ llmFactory: () => ({ complete: async () => replies.shift() }), srcDir: dir, project, webDir: WEB });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/api/ship', { target: 'patch' })).status, 409, 'nothing approved yet');
    const status = await (await fetch(`${base}/api/status`)).json();
    assert.deepEqual(status.project.targets.sort(), ['branch', 'patch']);
    const res = await post('/api/run', { requirement: 'Add shout' });
    const reader = res.body.getReader();
    let seen = '';
    const until = async (re) => { while (!re.test(seen)) { const { value, done } = await reader.read(); if (done) break; seen += Buffer.from(value).toString(); } };
    await until(/"type":"gate"[^}]*"status":"waiting"/);
    assert.equal((await post('/api/ship', { target: 'patch' })).status, 409, 'waiting for approval is not approved');
    assert.equal((await post('/api/approve', { approved: true })).status, 200);
    await until(/"outcome":"deployed"/);
    const bad = await post('/api/ship', { target: 'branch' });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /Confirm first/);
    const ok = await (await post('/api/ship', { target: 'patch' })).json();
    assert.match(ok.patch, /lib\/shout\.mjs/);
    assert.equal((await post('/api/ship', { target: 'patch', run: 7 })).status, 409);
    assert.equal((await post('/api/ship', { target: 1 })).status, 400);
    const branch = await (await post('/api/ship', { target: 'branch', confirm: true })).json();
    assert.match(branch.branch, /^factory\/add-shout-/);
    assert.equal(gitIn(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
    assert.equal(existsSync(path.join(dir, 'lib/shout.mjs')), false, 'the working tree never got the file');
    await reader.cancel();
  } finally { await new Promise((r) => { server.closeAllConnections?.(); server.close(r); }); }
});
