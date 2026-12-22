import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPullRequest, branchName, pullRequestBody } from '../github.js';

// A stand-in for the GitHub API that records every request.
function fakeGithub({ existing = {}, failAt } = {}) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: u.pathname + u.search, body, headers: init.headers });
    const ok = (json, status = 200) => ({ ok: true, status, json: async () => json });
    if (failAt && `${method} ${u.pathname}`.includes(failAt)) return { ok: false, status: 403, json: async () => ({ message: 'nope' }) };
    if (method === 'GET' && u.pathname.endsWith('/git/ref/heads/main')) return ok({ object: { sha: 'base-sha' } });
    if (method === 'POST' && u.pathname.endsWith('/git/refs')) return ok({}, 201);
    if (method === 'GET' && u.pathname.includes('/contents/')) {
      const p = decodeURIComponent(u.pathname.split('/contents/')[1]);
      return existing[p] ? ok({ sha: existing[p] }) : { ok: false, status: 404, json: async () => ({}) };
    }
    if (method === 'PUT' && u.pathname.includes('/contents/')) return ok({}, 201);
    if (method === 'POST' && u.pathname.endsWith('/pulls')) return ok({ number: 7, html_url: 'https://github.com/acme/sandbox/pull/7' }, 201);
    if (method === 'POST' && u.pathname.endsWith('/issues/7/comments')) return ok({}, 201);
    return { ok: false, status: 500, json: async () => ({}) };
  };
  return { calls, fetchFn };
}

const input = {
  repo: 'acme/sandbox', base: 'main', token: 'ghp_secret_token_value',
  requirement: 'Add a discount code endpoint',
  plan: '1. add route\n2. add tests',
  changes: { 'src/orders.js': 'export const a = 1;\n', 'test/d.test.js': 'test' },
  findings: [{ severity: 'low', note: 'code is hard-coded' }],
  tests: { passed: 6, failed: 0 },
};

test('opens a branch, commits the changed files, opens a pull request and comments the findings', async () => {
  const { calls, fetchFn } = fakeGithub({ existing: { 'src/orders.js': 'old-file-sha' } });
  const result = await openPullRequest({ ...input, fetchFn, now: () => 1700000000000 });
  assert.deepEqual(result, { number: 7, url: 'https://github.com/acme/sandbox/pull/7', branch: result.branch });
  assert.match(result.branch, /^factory\/add-a-discount-code-endpoint-[a-z0-9]+$/);
  const seq = calls.map((c) => `${c.method} ${c.path.replace(/\?.*/, '')}`);
  assert.deepEqual(seq, [
    'GET /repos/acme/sandbox/git/ref/heads/main',
    'POST /repos/acme/sandbox/git/refs',
    'GET /repos/acme/sandbox/contents/src/orders.js',
    'PUT /repos/acme/sandbox/contents/src/orders.js',
    'GET /repos/acme/sandbox/contents/test/d.test.js',
    'PUT /repos/acme/sandbox/contents/test/d.test.js',
    'POST /repos/acme/sandbox/pulls',
    'POST /repos/acme/sandbox/issues/7/comments',
  ]);
  const ref = calls[1].body;
  assert.equal(ref.sha, 'base-sha');
  assert.equal(ref.ref, `refs/heads/${result.branch}`);
  const put = calls[3].body;
  assert.equal(put.sha, 'old-file-sha', 'an existing file is updated, not recreated');
  assert.equal(put.branch, result.branch);
  assert.equal(Buffer.from(put.content, 'base64').toString(), 'export const a = 1;\n');
  assert.equal(calls[5].body.sha, undefined, 'a new file has no sha');
  const pr = calls[6].body;
  assert.equal(pr.base, 'main');
  assert.equal(pr.head, result.branch);
  assert.match(pr.title, /Add a discount code endpoint/);
  assert.match(pr.body, /not merged automatically/i);
  assert.match(calls[7].body.body, /low: code is hard-coded/);
});

test('it can never merge: no request goes to a merge endpoint and nothing is merged or auto-merged', async () => {
  const { calls, fetchFn } = fakeGithub();
  await openPullRequest({ ...input, fetchFn });
  assert.ok(calls.every((c) => !/merge/i.test(c.path)));
  assert.ok(calls.every((c) => c.method !== 'DELETE' && c.method !== 'PATCH'));
  assert.ok(!JSON.stringify(calls.map((c) => c.body)).includes('auto_merge'));
});

test('the token goes only in the Authorization header, never in a URL or a body', async () => {
  const { calls, fetchFn } = fakeGithub();
  await openPullRequest({ ...input, fetchFn });
  for (const c of calls) {
    assert.equal(c.headers.authorization ?? c.headers.Authorization, 'Bearer ghp_secret_token_value');
    assert.ok(!c.path.includes('ghp_secret'));
    assert.ok(!JSON.stringify(c.body ?? '').includes('ghp_secret'));
  }
});

test('requests carry no personal details: a generic user agent and the API version header', async () => {
  const { calls, fetchFn } = fakeGithub();
  await openPullRequest({ ...input, fetchFn });
  assert.equal(calls[0].headers['user-agent'], 'software-factory-demo');
  assert.equal(calls[0].headers['x-github-api-version'], '2022-11-28');
});

test('an API failure names the step and the status, and never repeats the token', async () => {
  for (const failAt of ['git/refs', 'contents/src/orders.js', '/pulls']) {
    const { fetchFn } = fakeGithub({ failAt });
    await assert.rejects(() => openPullRequest({ ...input, fetchFn }), (err) => {
      assert.match(err.message, /GitHub (refused|API error).*HTTP 403/);
      assert.ok(!err.message.includes('ghp_secret'));
      return true;
    });
  }
  const { fetchFn } = fakeGithub({ failAt: 'issues/7/comments' });
  await assert.rejects(() => openPullRequest({ ...input, fetchFn }), /comment/i);
});

test('unsafe paths, bad repo names and a missing token are refused before any request', async () => {
  const { calls, fetchFn } = fakeGithub();
  await assert.rejects(() => openPullRequest({ ...input, fetchFn, changes: { '../evil.js': 'x' } }), /path/i);
  await assert.rejects(() => openPullRequest({ ...input, fetchFn, changes: { '.github/workflows/x.yml': 'x' } }), /path/i);
  await assert.rejects(() => openPullRequest({ ...input, fetchFn, repo: 'not a repo' }), /repo/i);
  await assert.rejects(() => openPullRequest({ ...input, fetchFn, repo: '../../x' }), /repo/i);
  await assert.rejects(() => openPullRequest({ ...input, fetchFn, base: 'main; rm -rf' }), /branch/i);
  await assert.rejects(() => openPullRequest({ ...input, fetchFn, token: '' }), /FACTORY_GITHUB_TOKEN/);
  await assert.rejects(() => openPullRequest({ ...input, fetchFn, changes: {} }), /no files/i);
  assert.equal(calls.length, 0);
});

test('branchName is a safe, short, readable slug', () => {
  assert.match(branchName('Reject EMPTY orders!! (with a fix)', 1), /^factory\/reject-empty-orders-with-a-fix-[a-z0-9]+$/);
  assert.match(branchName('???', 1), /^factory\/change-[a-z0-9]+$/);
  assert.ok(branchName('x'.repeat(200), 1).length <= 60);
});

test('the pull request body has the requirement, plan, files, tests and findings, and is length-limited', () => {
  const body = pullRequestBody({ ...input, requirement: 'R'.repeat(50000) });
  assert.match(body, /## Files changed/);
  assert.match(body, /`src\/orders\.js`/);
  assert.match(body, /6 passed, 0 failed/);
  assert.match(body, /## Security review/);
  assert.match(body, /not merged automatically/i);
  assert.ok(body.length <= 20000);
});
