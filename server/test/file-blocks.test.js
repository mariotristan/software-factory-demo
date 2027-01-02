import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFileBlocks } from '../file-blocks.js';
import { code, fix, fixSecurity, merge } from '../agents.js';
import { systemPrompt, BASE_PROMPTS, REMINDER } from '../prompts.js';
import { assertSafePath } from '../sandbox.js';

const block = (p, body) => `=== FILE: ${p} ===\n${body}\n=== END FILE ===`;

test('parses several blocks and ignores chatter around them', () => {
  const text = `Sure, here you go.\n\n${block('src/a.js', 'export const a = 1;')}\n\nAnd the test:\n${block('test/a.test.js', 'import test from "node:test";\n\ntest("x", () => {});')}\nDone.`;
  assert.deepEqual(parseFileBlocks(text), [
    { path: 'src/a.js', content: 'export const a = 1;\n' },
    { path: 'test/a.test.js', content: 'import test from "node:test";\n\ntest("x", () => {});\n' },
  ]);
});

test('backslashes are kept exactly as written', () => {
  const re = 'const ID = /^\\/orders\\/([^/]+)$/;\nconst s = "a\\nb\\\\c";';
  assert.equal(parseFileBlocks(block('src/r.js', re))[0].content, `${re}\n`);
});

test('backticks inside code are kept, and one fence around the whole file is removed', () => {
  const body = 'const t = `hello ${name}`;\n// ```js\nconst md = "```";';
  assert.equal(parseFileBlocks(block('src/b.js', body))[0].content, `${body}\n`);
  assert.equal(parseFileBlocks(block('src/b.js', `\`\`\`js\n${body}\n\`\`\``))[0].content, `${body}\n`);
  assert.equal(parseFileBlocks(`\`\`\`\n${block('src/b.js', 'x')}\n\`\`\``)[0].content, 'x\n', 'a fence around the block itself');
});

test('the end marker inside code does not cut the file short', () => {
  const body = 'const m = `\n=== END FILE ===\n`;\nexport const z = 1;';
  const files = parseFileBlocks(`${block('src/m.js', body)}\n${block('src/n.js', 'y')}`);
  assert.equal(files.length, 2);
  assert.equal(files[0].content, `${body}\n`);
  assert.equal(files[1].content, 'y\n');
});

test('the marker text inside a line is not a marker', () => {
  const body = 'const s = "=== END FILE ===";\nconst h = "=== FILE: x ===";';
  assert.equal(parseFileBlocks(block('src/s.js', body))[0].content, `${body}\n`);
});

test('windows line endings are normalised', () => {
  assert.equal(parseFileBlocks('=== FILE: src/a.js ===\r\nx\r\n=== END FILE ===\r\n')[0].content, 'x\n');
});

test('bad replies say what was wrong', () => {
  assert.throws(() => parseFileBlocks('{"files":[]}'), (e) => /no "=== FILE/.test(e.detail));
  assert.throws(() => parseFileBlocks('=== FILE: src/a.js ===\nconst a = 1;'), (e) => /no "=== END FILE ===" line/.test(e.detail));
  assert.throws(() => parseFileBlocks(`${block('src/a.js', 'ok')}\n=== FILE: src/b.js ===\ncut off`), (e) => /src\/b\.js.*no "=== END/.test(e.detail));
  assert.throws(() => parseFileBlocks(block('src/a.js', '  \n')), (e) => /empty/.test(e.detail));
});

test('paths still go through the same safety check', () => {
  const [f] = parseFileBlocks(block('../etc/passwd', 'x'));
  assert.throws(() => assertSafePath(f.path));
  assert.throws(() => assertSafePath(parseFileBlocks(block('package.json', 'x'))[0].path));
  assert.doesNotThrow(() => assertSafePath(parseFileBlocks(block('src/ok.js', 'x'))[0].path));
});

// A fake model with a reply format, answering from a queue.
function fake(replyFormat, ...replies) {
  const queue = [...replies];
  const calls = [];
  const retries = [];
  return { replyFormat, calls, retries, onRetry: (r) => retries.push(r), async complete(system, user) { calls.push({ system, user }); if (!queue.length) throw new Error('exhausted'); return queue.shift(); } };
}

test('with replyFormat blocks, the four code-writing agents ask for blocks and parse them', async () => {
  const reply = block('src/a.js', 'const re = /\\d+/;');
  const want = [{ path: 'src/a.js', content: 'const re = /\\d+/;\n' }];
  const files = [{ path: 'src/a.js', content: 'x' }];
  const llm = fake('blocks', reply, reply, reply, reply);
  assert.deepEqual((await code(llm, 'plan', 'src', {})).files, want);
  assert.deepEqual((await fix(llm, 'plan', files, 'out', {})).files, want);
  assert.deepEqual((await fixSecurity(llm, 'plan', files, 'f', {})).files, want);
  assert.deepEqual((await merge(llm, { requirements: ['a', 'b'], originals: { 'src/a.js': 'o' }, changesA: { 'src/a.js': 'a' }, changesB: { 'src/a.js': 'b' } }, {})).files, want);
  for (const c of llm.calls) {
    assert.match(c.system, /=== FILE: /);
    assert.doesNotMatch(c.system, /JSON object/);
  }
});

test('blocks: a bad reply is retried once with the problem and the block shape, then fails', async () => {
  const llm = fake('blocks', 'I refuse', block('src/a.js', 'ok'));
  const out = await code(llm, 'plan', 'src', {});
  assert.equal(out.files[0].path, 'src/a.js');
  assert.equal(llm.calls.length, 2);
  assert.match(llm.calls[1].user, /^Plan:\nplan/);
  assert.match(llm.calls[1].user, /could not be used: no "=== FILE/);
  assert.match(llm.calls[1].user, /=== END FILE ===/);
  assert.equal(llm.retries.length, 1);
  const bad = fake('blocks', 'nope', 'still nope', block('src/a.js', 'ok'));
  await assert.rejects(() => code(bad, 'plan', 'src', {}), /Coder returned invalid file blocks/);
  assert.equal(bad.calls.length, 2, 'never a third call');
});

test('default and json formats are unchanged', async () => {
  const good = JSON.stringify({ files: [{ path: 'src/a.js', content: 'x' }] });
  for (const fmt of [undefined, 'json']) {
    const llm = fake(fmt, good);
    assert.equal((await code(llm, 'plan', 'src', {})).files[0].content, 'x');
    assert.match(llm.calls[0].system, /Reply with ONLY a JSON object/);
  }
});

test('block prompts: only the four code-writing agents change, node:test is firm, extra instructions and custom projects still work', () => {
  for (const a of ['planner', 'comparer', 'reviewer', 'intake', 'clarifier']) assert.equal(systemPrompt(a, undefined, undefined, 'blocks'), BASE_PROMPTS[a]);
  for (const a of ['coder', 'fixer', 'securityFixer', 'merger']) {
    const p = systemPrompt(a, undefined, undefined, 'blocks');
    assert.notEqual(p, BASE_PROMPTS[a]);
    assert.match(p, /=== FILE: <path> ===[\s\S]*=== END FILE ===/);
    assert.match(p, /do not reply with JSON/i);
    assert.match(p, /Paths must start with src\/ or test\//);
  }
  assert.match(systemPrompt('coder', undefined, undefined, 'blocks'), /import \{ test \} from 'node:test'.*never use describe/is);
  assert.match(systemPrompt('fixer', undefined, undefined, 'blocks'), /import \{ test \} from 'node:test'/);
  const project = { custom: true, name: 'p', writable: ['lib/', 'spec/'], testCommand: 'npm t' };
  assert.match(systemPrompt('coder', undefined, project, 'blocks'), /under these paths: lib\/ or spec\/[\s\S]*Paths must start with lib\/ or spec\//);
  const extra = systemPrompt('coder', { instructions: 'Use tabs.' }, undefined, 'blocks');
  assert.match(extra, /Use tabs\./);
  assert.ok(extra.endsWith(REMINDER));
});

test('pipeline: a provider with replyFormat blocks runs a whole item, with a fix round, through file blocks', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { runPipeline } = await import('../pipeline.js');
  process.env.SANDBOX_TMP ??= mkdtempSync(`${tmpdir()}/factory-blocks-test-`);
  const good = "import { test } from 'node:test'; test('ok', () => {});";
  const bad = "import { test } from 'node:test'; import assert from 'node:assert'; test('no', () => assert.equal(1, 2));";
  const queue = ['1. do it', block('test/x.test.js', bad), block('test/x.test.js', good), '{"findings":[]}'];
  const calls = [];
  const llm = { capabilities: { replyFormat: 'blocks', jsonMode: false, local: true }, complete: async (system) => { calls.push(system); return queue.shift(); } };
  const events = [];
  await runPipeline({ llm, requirement: 'x', srcDir: new URL('../../sample-app', import.meta.url).pathname, emit: (e) => events.push(e), waitForApproval: async () => true });
  assert.equal(events.at(-1).outcome, 'deployed');
  assert.match(calls[1], /=== FILE: /);
  assert.match(calls[2], /=== FILE: /, 'the fixer asks for blocks too');
  assert.match(calls[3], /Reply with ONLY a JSON object/, 'the reviewer still replies in JSON');
});
