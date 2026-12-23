import { test } from 'node:test';
import assert from 'node:assert/strict';
import { code, fix, fixSecurity, merge, review, intake, compare, clarify } from '../agents.js';

const good = JSON.stringify({ files: [{ path: 'src/a.js', content: 'x' }] });

// A fake model that answers from a queue, records every call, and reports token usage like the real one.
function fake(...replies) {
  const queue = [...replies];
  const calls = [];
  const retries = [];
  const usage = [];
  return {
    calls, retries, usage,
    onRetry: (r) => retries.push(r),
    async complete(system, user, opts) {
      calls.push({ system, user });
      opts?.onUsage?.({ inputTokens: 1, outputTokens: 1 });
      if (!queue.length) throw new Error('fake llm exhausted');
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

test('a good first reply makes exactly one call and no retry', async () => {
  const llm = fake(good);
  const out = await code(llm, 'plan', 'src', {}, undefined);
  assert.equal(out.files.length, 1);
  assert.equal(llm.calls.length, 1);
  assert.equal(llm.retries.length, 0);
});

test('bad then good: one retry, the error text is shown to the model, the retry is reported', async () => {
  const llm = fake('{"files": [ {"path": "a", "content": "unterminated', good);
  const out = await code(llm, 'plan', 'src', {}, undefined);
  assert.equal(out.files[0].path, 'src/a.js');
  assert.equal(llm.calls.length, 2);
  assert.equal(llm.calls[0].user.includes('could not be used'), false);
  assert.match(llm.calls[1].user, /^Plan:\nplan/, 'the original request is kept');
  assert.match(llm.calls[1].user, /Your previous reply could not be used: .*JSON/);
  assert.match(llm.calls[1].user, /"files":\[\{"path"/, 'says what shape to reply with');
  assert.equal(llm.retries.length, 1);
  assert.equal(llm.retries[0].what, 'Coder');
});

test('bad then bad: fails with the same message as before, after exactly two calls', async () => {
  const llm = fake('not json', 'still not json', good);
  await assert.rejects(() => code(llm, 'plan', 'src', {}, undefined), /Coder returned invalid JSON/);
  assert.equal(llm.calls.length, 2, 'never a third call');
  assert.equal(llm.retries.length, 1);
});

test('a reply that parses but has the wrong shape is retried too', async () => {
  const llm = fake('{"files": [{"path": "a"}]}', good);
  await code(llm, 'plan', 'src', {}, undefined);
  assert.equal(llm.calls.length, 2);
  assert.match(llm.calls[1].user, /did not have the expected shape/);
});

test('the retry counts toward token usage: each call reports its own', async () => {
  const llm = fake('nope', good);
  const wrapped = { ...llm, complete: (s, u, o) => llm.complete(s, u, { ...o, onUsage: (x) => llm.usage.push(x) }), onRetry: llm.onRetry };
  await code(wrapped, 'plan', 'src', {}, undefined);
  assert.equal(llm.usage.length, 2);
});

test('a failed or cancelled model call is not retried', async () => {
  const llm = fake(new Error('Model API error (HTTP 500)'), good);
  await assert.rejects(() => code(llm, 'plan', 'src', {}, undefined), /HTTP 500/);
  assert.equal(llm.calls.length, 1);
});

test('the fixer, the security fixer, the merger, the reviewer and intake retry once as well', async () => {
  const files = [{ path: 'a.js', content: 'x' }];
  assert.ok((await fix(fake('bad', good), 'p', files, 'out', {}, undefined)).files);
  assert.ok((await fixSecurity(fake('bad', good), 'p', files, 'f', {}, undefined)).files);
  const m = { requirements: ['a', 'b'], originals: { 'a.js': 'o' }, changesA: { 'a.js': 'x' }, changesB: { 'a.js': 'y' } };
  assert.ok((await merge(fake('bad', good), m, {}, undefined)).files);
  const finding = JSON.stringify({ findings: [{ severity: 'low', note: 'n' }] });
  const r = fake('bad', finding);
  assert.equal((await review(r, 'diff', {}, undefined)).findings.length, 1);
  assert.match(r.calls[1].user, /"findings"/);
  const ticket = JSON.stringify({ title: 't', requirement: 'r', criteria: ['c'] });
  assert.equal((await intake(fake('bad', ticket), 'a ticket', {}, undefined)).title, 't');
  for (const bad of [fix, fixSecurity]) assert.ok(bad);
});

test('each of them still fails after a second bad reply', async () => {
  const files = [{ path: 'a.js', content: 'x' }];
  await assert.rejects(() => fix(fake('x', 'y'), 'p', files, 'o', {}, undefined), /Coder returned invalid JSON/);
  await assert.rejects(() => review(fake('x', 'y'), 'd', {}, undefined), /Reviewer returned invalid JSON/);
  await assert.rejects(() => intake(fake('x', 'y'), 't', {}, undefined), /Intake returned invalid JSON/);
});

test('the advisory agents (comparer, clarifier) are not retried and still ignore bad replies', async () => {
  const c = fake('not json', '{"overlap": true, "reason": "same code"}');
  assert.deepEqual(await compare(c, { requirements: ['a', 'b'], plans: ['p', 'q'] }, {}, undefined), { overlap: false, reason: '' });
  assert.equal(c.calls.length, 1);
  const q = fake('not json', '{"questions": ["why?"]}');
  assert.deepEqual(await clarify(q, 'req', {}, undefined), { questions: [] });
  assert.equal(q.calls.length, 1);
});
