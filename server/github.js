import { assertSafePath } from './sandbox.js';

// Opens a pull request on a sandbox repository. This is the only thing it does: it never merges, never turns on
// auto-merge, and never deletes anything. A person reviews and merges on GitHub.
//
// The token comes from the caller (FACTORY_GITHUB_TOKEN in the environment) and goes only in the Authorization header.

const API = 'https://api.github.com';
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const MAX_BODY = 20000;

export function branchName(title, now = Date.now()) {
  const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/g, '') || 'change';
  return `factory/${slug}-${Number(now).toString(36)}`;
}

const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

export function pullRequestBody({ requirement, plan, changes, findings, tests }) {
  const files = Object.keys(changes).map((p) => `- \`${p}\``).join('\n');
  const found = findings.length ? findings.map((f) => `- ${f.severity}: ${f.note}`).join('\n') : 'No findings.';
  const body = [
    '## Request',
    clip(String(requirement), 2000).split('\n').map((l) => `> ${l}`).join('\n'),
    '## Plan',
    clip(String(plan ?? ''), 3000),
    '## Files changed',
    files,
    '## Tests',
    `${tests.passed} passed, ${tests.failed} failed (run in the factory's sandbox before this pull request was opened).`,
    '## Security review',
    found,
    '---',
    'Opened by the software factory demo after a person approved it. It is not merged automatically: review it, then merge it yourself or close it.',
  ].join('\n\n');
  return clip(body, MAX_BODY);
}

export async function openPullRequest({ repo, base, token, requirement, plan, changes, findings = [], tests = { passed: 0, failed: 0 }, allow, fetchFn = fetch, now = Date.now, signal }) {
  if (!token) throw new Error('FACTORY_GITHUB_TOKEN is not set, so no pull request can be opened.');
  if (typeof repo !== 'string' || !REPO.test(repo) || repo.split('/').some((p) => p === '.' || p === '..')) throw new Error('The sandbox repo must look like owner/name.');
  if (typeof base !== 'string' || !BRANCH.test(base) || base.includes('..')) throw new Error('The base branch name is not valid.');
  const entries = Object.entries(changes ?? {});
  if (!entries.length) throw new Error('There are no files to put in a pull request.');
  const paths = entries.map(([p]) => assertSafePath(p, allow)); // the project's writable paths (src/ and test/ by default), so nothing like a workflow file can be sent

  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'software-factory-demo',
    'content-type': 'application/json',
  };
  const call = async (step, method, route, body, { allow404 = false } = {}) => {
    const res = await fetchFn(`${API}/repos/${repo}${route}`, { method, headers, signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub ${res.status === 401 || res.status === 403 ? 'refused' : 'API error'} while ${step} (HTTP ${res.status}).`);
    return res.json();
  };

  const branch = branchName(requirement, now());
  const baseRef = await call('reading the base branch', 'GET', `/git/ref/heads/${base}`);
  await call('creating the branch', 'POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: baseRef.object.sha });
  for (const [i, [, content]] of entries.entries()) {
    const p = paths[i];
    const existing = await call(`reading ${p}`, 'GET', `/contents/${p}?ref=${encodeURIComponent(branch)}`, undefined, { allow404: true });
    await call(`saving ${p}`, 'PUT', `/contents/${p}`, {
      message: `Software factory: ${clip(String(requirement), 60)}`,
      content: Buffer.from(String(content), 'utf8').toString('base64'),
      branch,
      ...(existing?.sha ? { sha: existing.sha } : {}),
    });
  }
  const pr = await call('opening the pull request', 'POST', '/pulls', {
    title: clip(`Software factory: ${String(requirement).replace(/\s+/g, ' ')}`, 120),
    head: branch,
    base,
    body: pullRequestBody({ requirement, plan, changes: Object.fromEntries(entries), findings, tests }),
  });
  const found = findings.length ? findings.map((f) => `- ${f.severity}: ${f.note}`).join('\n') : 'No findings.';
  try {
    await call('adding the review comment', 'POST', `/issues/${pr.number}/comments`, { body: clip(`**Review results**\n\nTests: ${tests.passed} passed, ${tests.failed} failed.\n\nSecurity review:\n${found}`, MAX_BODY) });
  } catch (err) {
    throw new Error(`The pull request was opened (${pr.html_url}) but the review comment could not be added: ${err.message}`);
  }
  return { number: pr.number, url: pr.html_url, branch };
}
