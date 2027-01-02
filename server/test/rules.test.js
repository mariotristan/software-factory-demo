import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadRules, checkRules, globMatch } from '../rules.js';
import { validateRules } from '../../web/rules.js';

const rulesOf = (...r) => validateRules({ rules: r });
const run = (rules, files, originals = {}) => checkRules(rules, { written: new Map(Object.entries(files)), originals: new Map(Object.entries(originals)) });

test('a passing change has no violations', () => {
  const rules = rulesOf({ id: 'net', check: 'noNetwork' }, { id: 'tests', check: 'testsRequired' }, { id: 'p', check: 'forbiddenPaths', paths: ['.env'] }, { id: 't', check: 'forbiddenText', text: ['eval('] }, { id: 'm', check: 'maxChangedFiles', max: 3 });
  const v = run(rules, { 'src/a.js': 'export function add(a, b) { return a + b; }\n', 'test/a.test.js': "import { add } from '../src/a.js';\ntest('add', () => add(1, 2));\n" });
  assert.deepEqual(v, []);
});

test('noNetwork names the file and line of each call, and only looks at new lines', () => {
  const rules = rulesOf({ id: 'net', check: 'noNetwork', onViolation: 'block' });
  const v = run(rules, { 'src/a.js': "const x = 1;\nconst r = await fetch('http://x');\nimport https from 'node:https';\n" });
  assert.deepEqual(v.map((x) => [x.rule, x.onViolation, x.file, x.line]), [['net', 'block', 'src/a.js', 2], ['net', 'block', 'src/a.js', 3]]);
  assert.match(v[0].detail, /fetch/);
  assert.deepEqual(run(rules, { 'src/a.js': "const r = await fetch('x');\n" }, { 'src/a.js': "const r = await fetch('x');\n" }), [], 'an old line is not new');
  assert.deepEqual(run(rules, { 'notes.md': 'call fetch(x)' }), [], 'only code files');
});

test('testsRequired flags a new function no changed test mentions, and code with no test change', () => {
  const rules = rulesOf({ id: 'tests', check: 'testsRequired' });
  const src = 'export function add(a, b) { return a + b; }\nexport const total = (xs) => xs.length;\n';
  const v = run(rules, { 'src/a.js': src, 'test/x.test.js': "test('add', () => add(1,2));" });
  assert.deepEqual(v.map((x) => [x.file, x.line]), [['src/a.js', 2]]);
  assert.match(v[0].detail, /total/);
  const none = run(rules, { 'src/a.js': 'let x = 1;\n' }, { 'src/a.js': 'let x = 0;\n' });
  assert.equal(none.length, 1);
  assert.equal(none[0].line, undefined);
  assert.deepEqual(run(rules, { 'src/a.js': src }, { 'src/a.js': src }), [], 'unchanged functions are not new');
});

test('forbiddenPaths, forbiddenText and maxChangedFiles', () => {
  const rules = rulesOf({ id: 'p', check: 'forbiddenPaths', paths: ['**/.env*', 'config/*.json'] }, { id: 't', check: 'forbiddenText', text: ['eval(', 'child_process'] }, { id: 'm', check: 'maxChangedFiles', max: 2 });
  const v = run(rules, { 'a/.env.local': 'X=1', 'config/app.json': '{}', 'config/deep/app.json': '{}', 'src/b.js': 'const c = require("child_process");\n' });
  assert.deepEqual(v.filter((x) => x.rule === 'p').map((x) => x.file), ['a/.env.local', 'config/app.json']);
  assert.deepEqual(v.filter((x) => x.rule === 't').map((x) => [x.file, x.line]), [['src/b.js', 1]]);
  assert.match(v.find((x) => x.rule === 'm').detail, /4 files changed, and the most allowed is 2/);
});

test('the same change always gives the same list, in a fixed order', () => {
  const rules = rulesOf({ id: 'net', check: 'noNetwork' });
  const files = { 'z.js': 'fetch(1)', 'a.js': 'fetch(2)' };
  assert.deepEqual(run(rules, files), run(rules, files));
  assert.deepEqual(run(rules, files).map((x) => x.file), ['a.js', 'z.js']);
});

test('globs: * stays in a folder, ** spans folders, a bare name matches at any depth', () => {
  assert.equal(globMatch('src/*.js', 'src/a.js'), true);
  assert.equal(globMatch('src/*.js', 'src/x/a.js'), false);
  assert.equal(globMatch('src/**/*.js', 'src/x/y/a.js'), true);
  assert.equal(globMatch('.env', 'deep/er/.env'), true);
  assert.equal(globMatch('a?c', 'abc'), true);
});

test('hostile rules and inputs stay fast and bounded', () => {
  const started = Date.now();
  const glob = `${'*a'.repeat(50)}b`;
  assert.equal(globMatch(glob, 'a'.repeat(290)), false);
  assert.equal(globMatch(`${'**/'.repeat(30)}x`, `${'d/'.repeat(100)}y`), false);
  const rules = rulesOf({ id: 'net', check: 'noNetwork' }, { id: 't', check: 'forbiddenText', text: ['(a+)+$'] });
  const huge = `${'a'.repeat(400_000)}\n${'fetch('.repeat(100_000)}\n`;
  const v = run(rules, { 'a.js': huge });
  assert.ok(v.length <= 100);
  assert.ok(Date.now() - started < 3000, 'finished quickly');
  const text = validateRules({ rules: [{ id: 't', check: 'forbiddenText', text: ['(a+)+$'] }] })[0].text[0];
  assert.equal(text, '(a+)+$', 'text is a plain string, never a pattern');
});

test('loadRules: a missing file is no rules, a good file loads, a bad file names the problem', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rules-'));
  assert.deepEqual(loadRules(path.join(dir, 'nope.json')), []);
  const file = path.join(dir, 'factory.rules.json');
  writeFileSync(file, JSON.stringify({ rules: [{ id: 'net', check: 'noNetwork' }] }));
  assert.equal(loadRules(file)[0].onViolation, 'fix');
  writeFileSync(file, JSON.stringify({ rules: [{ id: 'net', check: 'noNetwrk' }] }));
  assert.throws(() => loadRules(file), /factory\.rules\.json: Rule 1 \("net"\) uses an unknown check "noNetwrk"/);
  writeFileSync(file, '{ nope');
  assert.throws(() => loadRules(file), /not valid JSON/);
  writeFileSync(file, 'x'.repeat(200_000));
  assert.throws(() => loadRules(file), /too large/);
});
