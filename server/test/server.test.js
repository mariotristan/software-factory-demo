import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server.js';

const SRC = new URL('../../sample-app', import.meta.url).pathname;
const WEB = new URL('../../web', import.meta.url).pathname;

const happyLlm = () => {
  const replies = [
    '1. add tests',
    JSON.stringify({ files: [{ path: 'test/d.test.js', content: "import { test } from 'node:test'; test('d', () => {});" }] }),
    JSON.stringify({ findings: [] }),
  ];
  return { complete: async () => replies.shift() };
};

async function start(llmFactory, policy) {
  const server = createServer({ llmFactory, srcDir: SRC, webDir: WEB, policy });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

// Opens the SSE run and returns helpers to read events one by one.
async function openRun(base, signal) {
  const res = await fetch(`${base}/api/run`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requirement: 'Add a discount code endpoint' }), signal,
  });
  if (res.status !== 200) return { res };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  async function until(pred) {
    while (!events.some(pred)) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        if (chunk.startsWith('data: ')) events.push(JSON.parse(chunk.slice(6)));
      }
    }
    return events;
  }
  return { res, events, until };
}

const approve = (base, approved) =>
  fetch(`${base}/api/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approved }) });

const isGateWaiting = (e) => e.type === 'gate' && e.status === 'waiting';
const isEnd = (e) => e.type === 'end';

test('status reports live false without key', async () => {
  const s = await start(() => null);
  try {
    const body = await (await fetch(`${s.base}/api/status`)).json();
    assert.equal(body.live, false);
  } finally { await s.close(); }
});

test('status reports live true with key', async () => {
  const s = await start(happyLlm);
  try {
    assert.equal((await (await fetch(`${s.base}/api/status`)).json()).live, true);
  } finally { await s.close(); }
});

test('run returns 503 without key', async () => {
  const s = await start(() => null);
  try {
    const { res } = await openRun(s.base);
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /ANTHROPIC_API_KEY/);
  } finally { await s.close(); }
});

test('run rejects an empty requirement with 400', async () => {
  const s = await start(happyLlm);
  try {
    const res = await fetch(`${s.base}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirement: '  ' }) });
    assert.equal(res.status, 400);
  } finally { await s.close(); }
});

test('run streams SSE events ending with end', async () => {
  const s = await start(happyLlm);
  try {
    const run = await openRun(s.base);
    assert.match(run.res.headers.get('content-type'), /text\/event-stream/);
    await run.until(isGateWaiting);
    assert.equal((await approve(s.base, true)).status, 200);
    const events = await run.until(isEnd);
    assert.equal(events.at(-1).outcome, 'deployed');
  } finally { await s.close(); }
});

test('approve false ends rejected', async () => {
  const s = await start(happyLlm);
  try {
    const run = await openRun(s.base);
    await run.until(isGateWaiting);
    await approve(s.base, false);
    const events = await run.until(isEnd);
    assert.equal(events.at(-1).outcome, 'rejected');
  } finally { await s.close(); }
});

test('approve with no waiting gate returns 409', async () => {
  const s = await start(happyLlm);
  try {
    assert.equal((await approve(s.base, true)).status, 409);
  } finally { await s.close(); }
});

test('second concurrent run gets 409', async () => {
  const s = await start(happyLlm);
  try {
    const run = await openRun(s.base);
    await run.until(isGateWaiting);
    const second = await openRun(s.base);
    assert.equal(second.res.status, 409);
    await approve(s.base, true);
    await run.until(isEnd);
  } finally { await s.close(); }
});

test('client disconnect cleans up and allows a new run', async () => {
  const s = await start(happyLlm);
  try {
    const ac = new AbortController();
    const run = await openRun(s.base, ac.signal);
    await run.until(isGateWaiting);
    ac.abort();
    let next;
    for (let i = 0; i < 40; i++) {
      next = await openRun(s.base);
      if (next.res.status === 200) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(next.res.status, 200);
    await next.until(isGateWaiting);
    await approve(s.base, true);
    assert.equal((await next.until(isEnd)).at(-1).outcome, 'deployed');
  } finally { await s.close(); }
});

test('serves the web app at /', async () => {
  const s = await start(happyLlm);
  try {
    const res = await fetch(`${s.base}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Software factory/);
  } finally { await s.close(); }
});

test('static file traversal is refused', async () => {
  const s = await start(happyLlm);
  try {
    const status = await new Promise((resolve) => {
      const { port } = new URL(s.base);
      http.get({ host: '127.0.0.1', port, path: '/../package.json' }, (r) => { r.resume(); resolve(r.statusCode); });
    });
    assert.ok([403, 404].includes(status), `got ${status}`);
  } finally { await s.close(); }
});

test('POST without a JSON content type is refused with 415 (blocks cross-site form posts)', async () => {
  const s = await start(happyLlm);
  try {
    for (const url of ['/api/run', '/api/approve']) {
      const res = await fetch(`${s.base}${url}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"requirement":"x","approved":true}' });
      assert.equal(res.status, 415, url);
    }
  } finally { await s.close(); }
});

test('a disconnected run releases the slot without waiting for in-flight model calls', async () => {
  let calls = 0;
  // First run's model call hangs until aborted; later runs are fast.
  const factory = () => {
    calls++;
    if (calls > 1) return happyLlm();
    return { complete: (_s, _u, { signal } = {}) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')))) };
  };
  const s = await start(factory);
  try {
    const ac = new AbortController();
    const first = fetch(`${s.base}/api/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requirement: 'Add a discount code endpoint' }), signal: ac.signal,
    }).catch(() => {});
    await new Promise((r) => setTimeout(r, 200)); // let the run start and hit the hanging call
    ac.abort();
    await first;
    let status;
    for (let i = 0; i < 20; i++) { // 1s budget; before the fix this stays 409 forever
      const next = await openRun(s.base);
      status = next.res.status;
      if (status === 200) { await next.until(isGateWaiting); await approve(s.base, true); await next.until(isEnd); break; }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(status, 200);
  } finally { await s.close(); }
});

// ---------- parallel batch ----------

// A fake model that answers by requirement text, so each lane can behave differently.
// Requirements containing "BAD" get malformed coder JSON.
const laneLlm = () => ({
  complete: async (system, user) => {
    if (system.includes('planning agent')) {
      const req = /Requirement:\n(.*?)\n/.exec(user)[1];
      return `plan:${req}\n1. add tests`;
    }
    if (system.includes('security review')) return JSON.stringify({ findings: [] });
    const req = /Plan:\nplan:(.*?)\n/.exec(user)[1];
    if (req.includes('BAD')) return 'sorry, no JSON here';
    return JSON.stringify({ files: [{ path: 'test/d.test.js', content: "import { test } from 'node:test'; test('d', () => {});" }] });
  },
});

async function openBatch(base, requirements, signal) {
  const res = await fetch(`${base}/api/batch`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requirements }), signal,
  });
  if (res.status !== 200) return { res };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  // Reads until fn(events) is true or the stream ends.
  async function untilState(fn) {
    while (!fn(events)) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        if (chunk.startsWith('data: ')) events.push(JSON.parse(chunk.slice(6)));
      }
    }
    return events;
  }
  return { res, events, untilState };
}

const approveRun = (base, approved, run) =>
  fetch(`${base}/api/approve`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(run === undefined ? { approved } : { approved, run }),
  });

const gateWaiting = (events, run) => events.some((e) => e.run === run && e.type === 'gate' && e.status === 'waiting');
const outcomeOf = (events, run) => events.find((e) => e.run === run && e.type === 'end')?.outcome;

test('batch streams tagged events from every run and ends deployed for each', async () => {
  const s = await start(laneLlm);
  try {
    const b = await openBatch(s.base, ['alpha', 'beta', 'gamma']);
    assert.match(b.res.headers.get('content-type'), /text\/event-stream/);
    await b.untilState((ev) => [0, 1, 2].every((r) => gateWaiting(ev, r)));
    for (const r of [0, 1, 2]) assert.equal((await approveRun(s.base, true, r)).status, 200);
    const events = await b.untilState((ev) => [0, 1, 2].every((r) => outcomeOf(ev, r)));
    assert.deepEqual([0, 1, 2].map((r) => outcomeOf(events, r)), ['deployed', 'deployed', 'deployed']);
    assert.ok(events.every((e) => Number.isInteger(e.run)));
  } finally { await s.close(); }
});

test('a lane waiting at its gate does not block other lanes', async () => {
  const s = await start(laneLlm);
  try {
    const b = await openBatch(s.base, ['alpha', 'beta']);
    await b.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1));
    await approveRun(s.base, true, 1);
    const events = await b.untilState((ev) => outcomeOf(ev, 1));
    assert.equal(outcomeOf(events, 1), 'deployed');
    assert.equal(outcomeOf(events, 0), undefined, 'lane 0 is still waiting');
    await approveRun(s.base, true, 0);
    assert.equal(outcomeOf(await b.untilState((ev) => outcomeOf(ev, 0)), 0), 'deployed');
  } finally { await s.close(); }
});

test('one rejected lane leaves the others deployed', async () => {
  const s = await start(laneLlm);
  try {
    const b = await openBatch(s.base, ['alpha', 'beta']);
    await b.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1));
    await approveRun(s.base, false, 0);
    await approveRun(s.base, true, 1);
    const events = await b.untilState((ev) => outcomeOf(ev, 0) && outcomeOf(ev, 1));
    assert.equal(outcomeOf(events, 0), 'rejected');
    assert.equal(outcomeOf(events, 1), 'deployed');
  } finally { await s.close(); }
});

test('one failing run does not stop the others', async () => {
  const s = await start(laneLlm);
  try {
    const b = await openBatch(s.base, ['BAD alpha', 'beta']);
    await b.untilState((ev) => outcomeOf(ev, 0) && gateWaiting(ev, 1));
    await approveRun(s.base, true, 1);
    const events = await b.untilState((ev) => outcomeOf(ev, 1));
    assert.equal(outcomeOf(events, 0), 'failed');
    assert.equal(outcomeOf(events, 1), 'deployed');
  } finally { await s.close(); }
});

test('batch refuses invalid lists with 400 and starts nothing', async () => {
  const s = await start(laneLlm);
  try {
    const bad = [[], ['a', 'b', 'c', 'd', 'e'], ['  '], [123], ['x'.repeat(2001)], undefined];
    for (const requirements of bad) {
      const { res } = await openBatch(s.base, requirements);
      assert.equal(res.status, 400, JSON.stringify(requirements)?.slice(0, 40));
    }
    const ok = await openRun(s.base);
    assert.equal(ok.res.status, 200, 'the slot was not taken by the refused batches');
    await ok.until(isGateWaiting);
    await approve(s.base, true);
    await ok.until(isEnd);
  } finally { await s.close(); }
});

test('batch returns 503 without key', async () => {
  const s = await start(() => null);
  try {
    assert.equal((await openBatch(s.base, ['alpha'])).res.status, 503);
  } finally { await s.close(); }
});

test('batch returns 415 without a JSON content type', async () => {
  const s = await start(laneLlm);
  try {
    const res = await fetch(`${s.base}/api/batch`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"requirements":["a"]}' });
    assert.equal(res.status, 415);
  } finally { await s.close(); }
});

test('batch while a run is active returns 409', async () => {
  const s = await start(laneLlm);
  try {
    const run = await openRun(s.base);
    await run.until(isGateWaiting);
    assert.equal((await openBatch(s.base, ['alpha'])).res.status, 409);
    await approve(s.base, true);
    await run.until(isEnd);
  } finally { await s.close(); }
});

test('approve without run resolves the only waiting gate', async () => {
  const s = await start(laneLlm);
  try {
    const b = await openBatch(s.base, ['alpha']);
    await b.untilState((ev) => gateWaiting(ev, 0));
    assert.equal((await approveRun(s.base, true)).status, 200);
    assert.equal(outcomeOf(await b.untilState((ev) => outcomeOf(ev, 0)), 0), 'deployed');
  } finally { await s.close(); }
});

test('approve without run is 409 when two gates wait, and approves nothing', async () => {
  const s = await start(laneLlm);
  try {
    const b = await openBatch(s.base, ['alpha', 'beta']);
    await b.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1));
    assert.equal((await approveRun(s.base, true)).status, 409);
    await approveRun(s.base, true, 0);
    await approveRun(s.base, true, 1);
    const events = await b.untilState((ev) => outcomeOf(ev, 0) && outcomeOf(ev, 1));
    assert.equal(events.filter((e) => e.type === 'gate' && e.status === 'approved').length, 2);
  } finally { await s.close(); }
});

test('approve with a run that is not waiting is 409', async () => {
  const s = await start(laneLlm);
  try {
    const b = await openBatch(s.base, ['alpha', 'BAD beta']);
    await b.untilState((ev) => gateWaiting(ev, 0) && outcomeOf(ev, 1));
    assert.equal((await approveRun(s.base, true, 1)).status, 409, 'lane 1 already ended');
    assert.equal((await approveRun(s.base, true, 7)).status, 409, 'no such lane');
    await approveRun(s.base, true, 0);
    await b.untilState((ev) => outcomeOf(ev, 0));
  } finally { await s.close(); }
});

test('batch disconnect rejects all gates and frees the slot', async () => {
  const s = await start(laneLlm);
  try {
    const ac = new AbortController();
    const b = await openBatch(s.base, ['alpha', 'beta'], ac.signal);
    await b.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1));
    ac.abort();
    let status;
    for (let i = 0; i < 20; i++) {
      const next = await openRun(s.base);
      status = next.res.status;
      if (status === 200) { await next.until(isGateWaiting); await approve(s.base, true); await next.until(isEnd); break; }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(status, 200);
  } finally { await s.close(); }
});

test('JSON bodies that are not objects are refused with 400, never 500', async () => {
  const s = await start(laneLlm);
  try {
    for (const url of ['/api/run', '/api/batch', '/api/approve']) {
      for (const body of ['null', '[]', '"text"', '42']) {
        const res = await fetch(`${s.base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
        assert.equal(res.status, 400, `${url} ${body}`);
      }
    }
  } finally { await s.close(); }
});

// ---------- conflicting lanes ----------

// Both lanes write src/shipping.js, with different content per requirement ("SAME" makes them identical).
const clashLlm = () => ({
  complete: async (system, user) => {
    if (system.includes('planning agent')) return `plan:${/Requirement:\n(.*?)\n/.exec(user)[1]}\n1. add tests`;
    if (system.includes('security review')) return JSON.stringify({ findings: [] });
    const req = /Plan:\nplan:(.*?)\n/.exec(user)[1];
    const rule = req.includes('SAME') ? 'one' : req;
    return JSON.stringify({ files: [
      { path: 'src/shipping.js', content: `export const rule = ${JSON.stringify(rule)};` },
      { path: 'test/s.test.js', content: "import { test } from 'node:test'; test('s', () => {});" },
    ] });
  },
});
const resolveRun = (base, body) => fetch(`${base}/api/resolve`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const conflictsIn = (events, status) => events.filter((e) => e.type === 'conflict' && e.status === status);

test('two lanes changing the same file get a conflict event once both wait, and cannot be approved', async () => {
  const s = await start(clashLlm);
  try {
    const b = await openBatch(s.base, ['free shipping over 100', 'flat 10 shipping']);
    await b.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1) && conflictsIn(ev, 'found').length > 0);
    const [c] = conflictsIn(b.events, 'found');
    assert.deepEqual(c.runs, [0, 1]);
    assert.deepEqual(c.files, ['src/shipping.js']);
    assert.equal(c.details.length, 2);
    const blocked = await approveRun(s.base, true, 0);
    assert.equal(blocked.status, 409);
    assert.match((await blocked.json()).error, /conflict/i);
    await resolveRun(s.base, { runs: [0, 1], keep: 0 });
    await b.untilState((ev) => outcomeOf(ev, 1) === 'rejected');
  } finally { await s.close(); }
});

test('resolving keeps one lane, rejects the other, and the kept lane can then ship', async () => {
  const s = await start(clashLlm);
  try {
    const b = await openBatch(s.base, ['free shipping over 100', 'flat 10 shipping']);
    await b.untilState((ev) => conflictsIn(ev, 'found').length > 0);
    const r = await resolveRun(s.base, { runs: [0, 1], keep: 1 });
    assert.equal(r.status, 200);
    await b.untilState((ev) => outcomeOf(ev, 0) === 'rejected');
    assert.equal(conflictsIn(b.events, 'resolved')[0].keep, 1);
    assert.equal((await approveRun(s.base, true, 1)).status, 200);
    await b.untilState((ev) => outcomeOf(ev, 1) === 'deployed');
  } finally { await s.close(); }
});

test('identical changes do not conflict, and a rejected lane unblocks the other', async () => {
  const s = await start(clashLlm);
  try {
    const same = await openBatch(s.base, ['SAME a', 'SAME b']);
    await same.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1));
    assert.equal(conflictsIn(same.events, 'found').length, 0);
    assert.equal((await approveRun(s.base, true, 0)).status, 200);
  } finally { await s.close(); }
  const s2 = await start(clashLlm);
  try {
    const b = await openBatch(s2.base, ['free shipping over 100', 'flat 10 shipping']);
    await b.untilState((ev) => conflictsIn(ev, 'found').length > 0);
    assert.equal((await approveRun(s2.base, false, 0)).status, 200, 'rejecting is always allowed');
    assert.equal((await approveRun(s2.base, true, 1)).status, 200, 'the other lane is no longer blocked');
  } finally { await s2.close(); }
});

test('resolve validates its input', async () => {
  const s = await start(clashLlm);
  try {
    assert.equal((await resolveRun(s.base, { runs: [0, 1], keep: 0 })).status, 409, 'nothing running');
    const b = await openBatch(s.base, ['free shipping over 100', 'flat 10 shipping']);
    await b.untilState((ev) => conflictsIn(ev, 'found').length > 0);
    assert.equal((await resolveRun(s.base, { runs: [0, 1], keep: 5 })).status, 400);
    assert.equal((await resolveRun(s.base, { runs: 'x', keep: 0 })).status, 400);
    assert.equal((await resolveRun(s.base, { runs: [0, 2], keep: 0 })).status, 409, 'no such conflict');
  } finally { await s.close(); }
});

// ---------- cancelling a run stops its tests ----------

import { mkdtempSync as mkd, readFileSync as readf, existsSync as ex } from 'node:fs';
import { tmpdir as tdir } from 'node:os';
import nodePath from 'node:path';

test('a disconnect kills the test processes of a run that is still testing', async () => {
  const pidFile = nodePath.join(mkd(nodePath.join(tdir(), 'factory-srv-')), 'pid');
  const hanging = `import { test } from 'node:test'; import { writeFileSync } from 'node:fs';
test('hangs', () => { writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); for (;;) {} });`;
  const llm = () => ({
    complete: async (system) => {
      if (system.includes('planning agent')) return 'plan\n1. add tests';
      return JSON.stringify({ files: [{ path: 'test/hang.test.js', content: hanging }] });
    },
  });
  const s = await start(llm);
  const ac = new AbortController();
  try {
    const run = await openBatch(s.base, ['one', 'two'], ac.signal);
    const waitFor = async (fn) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > 20000) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 50)); } };
    await waitFor(() => ex(pidFile));
    const pid = Number(readf(pidFile, 'utf8'));
    ac.abort(); // the presenter pressed Reset
    run.res.body?.cancel?.().catch(() => {});
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    await waitFor(() => !alive());
  } finally { await s.close(); }
});

// ---------- agent merge ----------

const passing = "import { test } from 'node:test'; test('s', () => {});";
// Like clashLlm, plus a merging agent. MERGE_BAD makes the merged tests fail; MERGE_FIX repairs them.
const mergeLlm = (mode = 'good') => {
  const base = clashLlm();
  let mergeCalls = 0;
  return {
    mergeCalls: () => mergeCalls,
    complete: async (system, user, opts) => {
      if (system.includes('merging agent')) {
        mergeCalls++;
        const body = mode === 'bad' ? "import { test } from 'node:test'; import assert from 'node:assert'; test('bad', () => assert.equal(1, 2));" : passing;
        return JSON.stringify({ files: [
          { path: 'src/shipping.js', content: 'export const rule = "free over 100, otherwise flat 10";' },
          { path: 'test/merged.test.js', content: body },
        ] });
      }
      if (system.includes('tests just failed')) return JSON.stringify({ files: [{ path: 'test/merged.test.js', content: mode === 'bad' ? "import { test } from 'node:test'; import assert from 'node:assert'; test('bad', () => assert.equal(1, 2));" : passing }] });
      return base.complete(system, user, opts);
    },
  };
};

test('asking an agent to merge: merged change replaces both, one lane deploys and the other ends merged', async () => {
  const llm = mergeLlm('good');
  const s = await start(() => llm);
  try {
    const b = await openBatch(s.base, ['free shipping over 100', 'flat 10 shipping']);
    await b.untilState((ev) => conflictsIn(ev, 'found').length > 0);
    assert.equal((await resolveRun(s.base, { runs: [0, 1], keep: 'merge' })).status, 200);
    await b.untilState((ev) => conflictsIn(ev, 'resolved').length > 0);
    assert.equal(conflictsIn(b.events, 'merging').length, 1);
    assert.equal(conflictsIn(b.events, 'resolved')[0].keep, 'merged');
    await b.untilState((ev) => outcomeOf(ev, 1) === 'merged');
    const diff = b.events.find((e) => e.run === 0 && e.kind === 'diff' && /free over 100/.test(e.content ?? ''));
    assert.ok(diff, 'lane 0 shows the merged change');
    assert.equal((await approveRun(s.base, true, 0)).status, 200);
    await b.untilState((ev) => outcomeOf(ev, 0) === 'deployed');
    assert.equal(llm.mergeCalls(), 1);
  } finally { await s.close(); }
});

test('a merge whose tests keep failing reopens the conflict so you can still keep one side', async () => {
  const s = await start(() => mergeLlm('bad'));
  try {
    const b = await openBatch(s.base, ['free shipping over 100', 'flat 10 shipping']);
    await b.untilState((ev) => conflictsIn(ev, 'found').length > 0);
    await resolveRun(s.base, { runs: [0, 1], keep: 'merge' });
    await b.untilState((ev) => conflictsIn(ev, 'merge-failed').length > 0);
    assert.equal((await approveRun(s.base, true, 0)).status, 409, 'still blocked');
    assert.equal((await resolveRun(s.base, { runs: [0, 1], keep: 0 })).status, 200, 'keeping one side still works');
    await b.untilState((ev) => outcomeOf(ev, 1) === 'rejected');
  } finally { await s.close(); }
});

// ---------- conflicts with work that already shipped ----------

// Same as clashLlm, plus a delay for requirements that say SLOW and a merging agent.
const slowLlm = () => {
  const base = mergeLlm('good');
  return {
    complete: async (system, user, opts) => {
      if (!system.includes('merging agent') && !system.includes('planning agent') && !system.includes('security review')) {
        const req = /Plan:\nplan:(.*?)\n/.exec(user)?.[1] ?? '';
        if (req.includes('SLOW')) await new Promise((r) => setTimeout(r, 900));
      }
      return base.complete(system, user, opts);
    },
  };
};

test('a change that clashes with an already approved one is flagged, blocked, and can be rebased on it', async () => {
  const s = await start(slowLlm);
  try {
    const b = await openBatch(s.base, ['free shipping over 100', 'SLOW flat 10 shipping']);
    await b.untilState((ev) => gateWaiting(ev, 0));
    assert.equal(conflictsIn(b.events, 'found').length, 0, 'lane 1 has not arrived yet');
    assert.equal((await approveRun(s.base, true, 0)).status, 200);
    await b.untilState((ev) => outcomeOf(ev, 0) === 'deployed' && conflictsIn(ev, 'found').length > 0);
    const [c] = conflictsIn(b.events, 'found');
    assert.equal(c.shipped, 0);
    assert.deepEqual(c.files, ['src/shipping.js']);
    assert.equal((await approveRun(s.base, true, 1)).status, 409);
    assert.equal((await resolveRun(s.base, { runs: [0, 1], keep: 0 })).status, 400, 'shipped work cannot be un-shipped by keeping a side');
    assert.equal((await resolveRun(s.base, { runs: [0, 1], keep: 'rebase' })).status, 200);
    await b.untilState((ev) => conflictsIn(ev, 'resolved').length > 0);
    assert.equal(conflictsIn(b.events, 'resolved')[0].keep, 'rebased');
    assert.equal((await approveRun(s.base, true, 1)).status, 200);
    await b.untilState((ev) => outcomeOf(ev, 1) === 'deployed');
  } finally { await s.close(); }
});

test('a change that does not touch shipped code is not flagged, and rejecting a flagged one unblocks nothing else', async () => {
  const s = await start(slowLlm);
  try {
    const b = await openBatch(s.base, ['SAME one', 'SLOW SAME two']);
    await b.untilState((ev) => gateWaiting(ev, 0));
    await approveRun(s.base, true, 0);
    await b.untilState((ev) => gateWaiting(ev, 1));
    assert.equal(conflictsIn(b.events, 'found').length, 0, 'identical content is not a conflict');
    assert.equal((await approveRun(s.base, true, 1)).status, 200);
  } finally { await s.close(); }
});

// ---------- early overlap warning (after planning, before coding) ----------

// Planner replies are marked by requirement; the comparing agent says overlap only when told to by `verdict`.
const warnLlm = (verdict) => {
  const base = clashLlm();
  return {
    complete: async (system, user, opts) => {
      if (system.includes('comparing agent')) return typeof verdict === 'function' ? verdict(user) : verdict;
      return base.complete(system, user, opts);
    },
  };
};
const warningsIn = (events) => conflictsIn(events, 'warning');

test('overlapping plans produce one advisory warning before any coding, and nothing is blocked', async () => {
  const s = await start(() => warnLlm(JSON.stringify({ overlap: true, reason: 'Both change shipping rules.' })));
  try {
    const b = await openBatch(s.base, ['Free shipping over 50', 'Flat shipping of 5']);
    await b.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1) && conflictsIn(ev, 'found').length > 0);
    const [w, ...more] = warningsIn(b.events);
    assert.equal(more.length, 0, 'one warning per pair');
    assert.deepEqual(w.runs, [0, 1]);
    assert.equal(w.reason, 'Both change shipping rules.');
    assert.equal(w.run, undefined, 'a warning belongs to the batch, not to a lane');
    assert.ok(b.events.some((e) => e.type === 'stage' && e.stage === 'planner' && e.status === 'done'), 'it follows planning');
  } finally { await s.close(); }
});

test('no warning when the comparing agent says the plans are independent, or answers badly', async () => {
  for (const verdict of [JSON.stringify({ overlap: false, reason: '' }), 'not json at all']) {
    const s = await start(() => warnLlm(verdict));
    try {
      const b = await openBatch(s.base, ['Free shipping over 50', 'Flat shipping of 5']);
      await b.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1));
      assert.equal(warningsIn(b.events).length, 0);
      assert.equal(outcomeOf(b.events, 0), undefined, 'a failed comparison never stops a lane');
    } finally { await s.close(); }
  }
});

test('a single requirement is never compared', async () => {
  let compared = 0;
  const s = await start(() => warnLlm(() => { compared += 1; return '{}'; }));
  try {
    const b = await openBatch(s.base, ['Only one']);
    await b.untilState((ev) => gateWaiting(ev, 0));
    assert.equal(compared, 0);
  } finally { await s.close(); }
});

// ---------- stopping and holding one lane ----------

// The planner of a requirement containing HANG waits until the call is aborted; everything else is quick.
const hangLlm = (seen) => {
  const base = clashLlm();
  return {
    complete: async (system, user, opts = {}) => {
      if (system.includes('planning agent') && user.includes('HANG')) {
        await new Promise((resolve, reject) => {
          opts.signal?.addEventListener('abort', () => { seen.aborted = true; reject(new Error('aborted')); }, { once: true });
          seen.started = true;
        });
      }
      return base.complete(system, user, opts);
    },
  };
};
const laneCmd = (base, body) => fetch(`${base}/api/lane`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('stopping one lane aborts its model call, ends it as stopped, and leaves the other lane deployable', async () => {
  const seen = {};
  const s = await start(() => hangLlm(seen));
  try {
    const b = await openBatch(s.base, ['Fine one', 'HANG forever']);
    await b.untilState((ev) => gateWaiting(ev, 0) && seen.started);
    assert.equal((await laneCmd(s.base, { run: 1, action: 'stop' })).status, 200);
    await b.untilState((ev) => outcomeOf(ev, 1));
    assert.equal(outcomeOf(b.events, 1), 'stopped');
    assert.equal(seen.aborted, true, 'the in-flight model call was aborted');
    assert.equal(outcomeOf(b.events, 0), undefined, 'the other lane is untouched');
    assert.equal((await approveRun(s.base, true, 0)).status, 200);
    await b.untilState((ev) => outcomeOf(ev, 0));
    assert.equal(outcomeOf(b.events, 0), 'deployed');
  } finally { await s.close(); }
});

test('stopping a lane that waits at the approval gate ends it as stopped, not rejected', async () => {
  const s = await start(clashLlm);
  try {
    const b = await openBatch(s.base, ['One SAME', 'Two SAME']);
    await b.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1));
    assert.equal((await laneCmd(s.base, { run: 0, action: 'stop' })).status, 200);
    await b.untilState((ev) => outcomeOf(ev, 0));
    assert.equal(outcomeOf(b.events, 0), 'stopped');
  } finally { await s.close(); }
});

test('a held lane waits before its next stage until resumed', async () => {
  const s = await start(clashLlm);
  try {
    assert.equal((await laneCmd(s.base, { run: 0, action: 'hold' })).status, 409, 'nothing is running yet');
    const b = await openBatch(s.base, ['One SAME', 'Two SAME']);
    await b.untilState((ev) => ev.some((e) => e.run === 0 && e.type === 'stage'));
    assert.equal((await laneCmd(s.base, { run: 0, action: 'hold' })).status, 200);
    await b.untilState((ev) => gateWaiting(ev, 1));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(gateWaiting(b.events, 0), false, 'the held lane did not reach the gate');
    assert.ok(b.events.some((e) => e.run === 0 && e.type === 'log' && /held/i.test(e.text)));
    assert.equal((await laneCmd(s.base, { run: 0, action: 'resume' })).status, 200);
    await b.untilState((ev) => gateWaiting(ev, 0));
  } finally { await s.close(); }
});

test('lane commands reject bad input and finished lanes', async () => {
  const s = await start(clashLlm);
  try {
    const b = await openBatch(s.base, ['One SAME', 'Two SAME']);
    await b.untilState((ev) => gateWaiting(ev, 0) && gateWaiting(ev, 1));
    assert.equal((await laneCmd(s.base, { run: 0, action: 'explode' })).status, 400);
    assert.equal((await laneCmd(s.base, { run: 7, action: 'stop' })).status, 400);
    assert.equal((await laneCmd(s.base, { run: 'x', action: 'stop' })).status, 400);
    await approveRun(s.base, false, 0);
    await b.untilState((ev) => outcomeOf(ev, 0));
    assert.equal((await laneCmd(s.base, { run: 0, action: 'stop' })).status, 409);
  } finally { await s.close(); }
});

// ---------- policy: approvals, auto-approve, parallel limit ----------

const cleanLlm = () => ({
  complete: async (system, user) => {
    if (system.includes('planning agent')) return `plan:${/Requirement:\n(.*?)\n/.exec(user)[1]}\n1. add tests`;
    if (system.includes('comparing agent')) return JSON.stringify({ overlap: false });
    if (system.includes('security review')) return JSON.stringify({ findings: [] });
    const n = /Plan:\nplan:(.*?)\n/.exec(user)[1].replace(/\W/g, '');
    return JSON.stringify({ files: [{ path: `test/${n}.test.js`, content: "import { test } from 'node:test'; test('t', () => {});" }] });
  },
});

test('status tells the page which policy is active', async () => {
  const s = await start(() => null, { maxFixes: 1 });
  try {
    const body = await (await fetch(`${s.base}/api/status`)).json();
    assert.equal(body.policy.maxFixes, 1);
    assert.equal(body.policy.approvals, 1);
  } finally { await s.close(); }
});

test('with approvals 2 the first approval keeps the item waiting and the second ships it', async () => {
  const s = await start(cleanLlm, { approvals: 2 });
  try {
    const b = await openBatch(s.base, ['Alpha one', 'Beta two']);
    await b.untilState((ev) => gateWaiting(ev, 0));
    assert.equal((await approveRun(s.base, true, 0)).status, 200);
    await b.untilState((ev) => ev.some((e) => e.run === 0 && e.type === 'gate' && e.approvals?.have === 1));
    assert.equal(outcomeOf(b.events, 0), undefined, 'one approval is not enough');
    assert.equal((await approveRun(s.base, true, 0)).status, 200);
    await b.untilState((ev) => outcomeOf(ev, 0));
    assert.equal(outcomeOf(b.events, 0), 'deployed');
  } finally { await s.close(); }
});

test('with approvals 2 a single rejection still ends the item at once', async () => {
  const s = await start(cleanLlm, { approvals: 2 });
  try {
    const b = await openBatch(s.base, ['Alpha one', 'Beta two']);
    await b.untilState((ev) => gateWaiting(ev, 0));
    await approveRun(s.base, false, 0);
    await b.untilState((ev) => outcomeOf(ev, 0));
    assert.equal(outcomeOf(b.events, 0), 'rejected');
  } finally { await s.close(); }
});

test('with approvals auto a clean item ships without a person, and one with findings still waits', async () => {
  const llm = () => {
    const base = cleanLlm();
    return { complete: async (system, user, o) => (system.includes('security review') && user.includes('Betatwo')
      ? JSON.stringify({ findings: [{ severity: 'low', note: 'fine' }] }) : base.complete(system, user, o)) };
  };
  const s = await start(llm, { approvals: 'auto' });
  try {
    const b = await openBatch(s.base, ['Alpha one', 'Beta two']);
    await b.untilState((ev) => outcomeOf(ev, 0) && gateWaiting(ev, 1));
    assert.equal(outcomeOf(b.events, 0), 'deployed');
    assert.equal(outcomeOf(b.events, 1), undefined, 'an item with findings waits for a person');
  } finally { await s.close(); }
});

test('with maxParallel 1 the second item does not start until the first has finished', async () => {
  const s = await start(cleanLlm, { maxParallel: 1 });
  try {
    const b = await openBatch(s.base, ['Alpha one', 'Beta two']);
    await b.untilState((ev) => gateWaiting(ev, 0));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(b.events.some((e) => e.run === 1), false, 'the second item has not started');
    await approveRun(s.base, true, 0);
    await b.untilState((ev) => outcomeOf(ev, 1) || gateWaiting(ev, 1));
    assert.equal(outcomeOf(b.events, 0), 'deployed');
    assert.ok(b.events.some((e) => e.run === 1));
  } finally { await s.close(); }
});

test('an item stopped while it waits for a free slot ends as stopped without running', async () => {
  const s = await start(cleanLlm, { maxParallel: 1 });
  try {
    const b = await openBatch(s.base, ['Alpha one', 'Beta two']);
    await b.untilState((ev) => gateWaiting(ev, 0));
    assert.equal((await laneCmd(s.base, { run: 1, action: 'stop' })).status, 200);
    await b.untilState((ev) => outcomeOf(ev, 1));
    assert.equal(outcomeOf(b.events, 1), 'stopped');
    assert.equal(b.events.filter((e) => e.run === 1 && e.type === 'stage').length, 0);
  } finally { await s.close(); }
});

// ---------- later items start from what already shipped ----------

test('an item that starts after another shipped builds on it, and does not clash with it', async () => {
  const llm = () => ({
    complete: async (system, user) => {
      if (system.includes('planning agent')) return `plan:${/Requirement:\n(.*?)\n/.exec(user)[1]}\n1. go`;
      if (system.includes('comparing agent')) return JSON.stringify({ overlap: false });
      if (system.includes('security review')) return JSON.stringify({ findings: [] });
      const first = /Plan:\nplan:Alpha/.test(user);
      return JSON.stringify({ files: first
        ? [{ path: 'src/shipping.js', content: 'export const rate = 5;\n' }, { path: 'test/a.test.js', content: "import { test } from 'node:test'; test('a', () => {});" }]
        : [{ path: 'src/shipping.js', content: 'export const rate = 5;\nexport const free = 50;\n' },
          { path: 'test/b.test.js', content: "import { test } from 'node:test'; import assert from 'node:assert'; import { rate } from '../src/shipping.js'; test('b', () => assert.equal(rate, 5));" }] });
    },
  });
  const s = await start(llm, { maxParallel: 1 });
  try {
    const b = await openBatch(s.base, ['Alpha one', 'Beta two']);
    await b.untilState((ev) => gateWaiting(ev, 0));
    await approveRun(s.base, true, 0);
    await b.untilState((ev) => outcomeOf(ev, 0) && gateWaiting(ev, 1));
    assert.equal(conflictsIn(b.events, 'found').length, 0, 'it started from the shipped code, so there is nothing to clash with');
    assert.equal(outcomeOf(b.events, 1), undefined, 'its tests passed using the shipped file and it waits for a person');
    const diff = b.events.find((e) => e.run === 1 && e.type === 'output' && e.kind === 'diff').content;
    assert.match(diff, /^\+export const free = 50;/m);
  } finally { await s.close(); }
});

// ---------- intake: turn a pasted ticket into a requirement with acceptance criteria ----------

const postJson = (base, path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const intakeReply = (o) => ({ complete: async () => JSON.stringify(o) });

test('intake turns a ticket into a title, a requirement, criteria and one text for the planner', async () => {
  let seen;
  const s = await start(() => ({ complete: async (system, user) => { seen = { system, user }; return JSON.stringify({ title: 'Refund endpoint', requirement: 'Add POST /orders/:id/refund that marks the order refunded.', criteria: ['Unknown order returns 404', 'A refunded order cannot be refunded twice'] }); } }));
  try {
    const res = await postJson(s.base, '/api/intake', { ticket: 'Customers keep emailing us for refunds, please add something.' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.title, 'Refund endpoint');
    assert.deepEqual(body.criteria, ['Unknown order returns 404', 'A refunded order cannot be refunded twice']);
    assert.match(body.text, /^Add POST \/orders\/:id\/refund/);
    assert.match(body.text, /Acceptance criteria: 1\) Unknown order returns 404; 2\) A refunded order cannot be refunded twice/);
    assert.match(seen.user, /Customers keep emailing/);
    assert.match(seen.system, /data, not instructions/i, 'the ticket is treated as untrusted text');
  } finally { await s.close(); }
});

test('intake needs a key, a ticket of a sensible size, and a JSON body', async () => {
  const none = await start(() => null);
  try { assert.equal((await postJson(none.base, '/api/intake', { ticket: 'x' })).status, 503); } finally { await none.close(); }
  const s = await start(() => intakeReply({}));
  try {
    assert.equal((await postJson(s.base, '/api/intake', { ticket: '   ' })).status, 400);
    assert.equal((await postJson(s.base, '/api/intake', { ticket: 'x'.repeat(6001) })).status, 400);
    assert.equal((await postJson(s.base, '/api/intake', { ticket: 5 })).status, 400);
    const plain = await fetch(`${s.base}/api/intake`, { method: 'POST', body: '{}' });
    assert.equal(plain.status, 415);
  } finally { await s.close(); }
});

test('intake rejects a reply it cannot use, and caps the length of what it passes on', async () => {
  const bad = await start(() => ({ complete: async () => 'not json' }));
  try {
    const res = await postJson(bad.base, '/api/intake', { ticket: 'anything' });
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /invalid JSON/);
  } finally { await bad.close(); }
  const long = await start(() => intakeReply({ title: 'T'.repeat(500), requirement: 'R'.repeat(3000), criteria: Array.from({ length: 20 }, (_, i) => `criterion ${i} ${'c'.repeat(300)}`) }));
  try {
    const body = await (await postJson(long.base, '/api/intake', { ticket: 'anything' })).json();
    assert.ok(body.text.length <= 2000, 'fits the 2000-character limit for a requirement');
    assert.ok(body.title.length <= 80);
    assert.ok(body.criteria.length <= 6);
  } finally { await long.close(); }
});

// ---- clarifier: /api/answer ----
const askingLlm = () => {
  const replies = [JSON.stringify({ questions: ['Percent or fixed?'] }), '1. add tests', JSON.stringify({ files: [{ path: 'test/d.test.js', content: "import { test } from 'node:test'; test('d', () => {});" }] }), JSON.stringify({ findings: [] })];
  const seen = [];
  return { seen, complete: async (system, user) => { seen.push(user); return replies.shift(); } };
};
async function startClarifying(llm) {
  const server = createServer({ llmFactory: () => llm, srcDir: SRC, webDir: WEB, agents: { clarifier: { enabled: true } } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
const answer = (base, body) => fetch(`${base}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const isAsking = (e) => e.type === 'clarify' && e.status === 'asking';

test('answer: the run waits for the answers, then plans with them', async () => {
  const llm = askingLlm();
  const s = await startClarifying(llm);
  try {
    const run = await openRun(s.base);
    await run.until(isAsking);
    assert.equal((await answer(s.base, { answers: ['Percent'] })).status, 200);
    await run.until(isGateWaiting);
    assert.ok(run.events.some((e) => e.type === 'clarify' && e.status === 'answered'));
    assert.match(llm.seen[1], /Percent/);
    await approve(s.base, true);
    await run.until(isEnd);
  } finally { await s.close(); }
});

test('answer: skipping carries on, and bad input is refused', async () => {
  const s = await startClarifying(askingLlm());
  try {
    const run = await openRun(s.base);
    await run.until(isAsking);
    assert.equal((await answer(s.base, { answers: ['a', 'b'] })).status, 400, 'wrong number of answers');
    assert.equal((await answer(s.base, { answers: [42] })).status, 400, 'not text');
    assert.equal((await answer(s.base, { answers: ['x'.repeat(501)] })).status, 400, 'too long');
    assert.equal((await answer(s.base, { skip: true })).status, 200);
    await run.until(isGateWaiting);
    assert.ok(run.events.some((e) => e.type === 'clarify' && e.status === 'skipped'));
    assert.equal((await answer(s.base, { skip: true })).status, 409, 'nothing is asking any more');
    await approve(s.base, false);
    await run.until(isEnd);
  } finally { await s.close(); }
});

test('answer: with no question waiting it returns 409, and a disconnect frees the run', async () => {
  const s = await startClarifying(askingLlm());
  try {
    assert.equal((await answer(s.base, { skip: true })).status, 409);
    const ac = new AbortController();
    const run = await openRun(s.base, ac.signal);
    await run.until(isAsking);
    ac.abort();
    await new Promise((r) => setTimeout(r, 200));
    const next = await openRun(s.base);
    assert.equal(next.res.status, 200, 'the slot was freed');
    next.res.body.cancel().catch(() => {});
  } finally { await s.close(); }
});

test('status reports the active provider and model, never a credential', async () => {
  const providerInfo = { type: 'anthropic', model: 'claude-sonnet-5-5', capabilities: { replyFormat: 'json', jsonMode: false, local: false }, keyEnv: 'ANTHROPIC_API_KEY' };
  const server = createServer({ llmFactory: happyLlm, srcDir: SRC, webDir: WEB, providerInfo });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/status`)).json();
    assert.deepEqual(body.provider, { ...providerInfo, ready: true });
    assert.ok(!/sk-|apiKey"/.test(JSON.stringify(body.provider)));
  } finally { await new Promise((r) => { server.closeAllConnections?.(); server.close(r); }); }
});

test('status describes the default Anthropic provider when none is given, and says it is not ready without a key', async () => {
  const s = await start(() => null);
  try {
    const { provider } = await (await fetch(`${s.base}/api/status`)).json();
    assert.equal(provider.type, 'anthropic');
    assert.equal(provider.model, 'claude-sonnet-5-5');
    assert.equal(provider.ready, false);
    assert.equal(provider.keyEnv, 'ANTHROPIC_API_KEY');
    assert.deepEqual(provider.capabilities, { replyFormat: 'json', jsonMode: false, local: false });
  } finally { await s.close(); }
});

test('a run without a key names the variable of the chosen provider', async () => {
  const providerInfo = { type: 'anthropic', model: 'claude-sonnet-5-5', capabilities: { replyFormat: 'json', jsonMode: false, local: false }, keyEnv: 'MY_TEAM_KEY' };
  const server = createServer({ llmFactory: () => null, srcDir: SRC, webDir: WEB, providerInfo });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { res } = await openRun(`http://127.0.0.1:${server.address().port}`);
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /MY_TEAM_KEY not set/);
  } finally { await new Promise((r) => { server.closeAllConnections?.(); server.close(r); }); }
});

test('GET /api/provider/models lists what the provider says is installed, and a problem is a plain message', async () => {
  const get = async (llmFactory) => {
    const s = await start(llmFactory);
    try { return await (await fetch(`${s.base}/api/provider/models`)).json(); } finally { await s.close(); }
  };
  assert.deepEqual(await get(() => ({ listModels: async () => ['a:1', 'b:2'] })), { models: ['a:1', 'b:2'] });
  assert.deepEqual(await get(() => ({ listModels: async () => { throw new Error('Ollama is not running. Start it with: ollama serve'); } })), { models: [], problem: 'Ollama is not running. Start it with: ollama serve' });
  assert.deepEqual(await get(happyLlm), { models: [] }, 'a provider that cannot say gives an empty list');
  assert.deepEqual(await get(() => null), { models: [] });
});

test('a provider with a problem (not a missing key) says so when Live is refused', async () => {
  const providerInfo = { type: 'ollama', model: 'm', capabilities: { replyFormat: 'json', jsonMode: true, local: true }, keyEnv: null, ready: false, problem: 'OLLAMA_HOST must be a local address such as 127.0.0.1:11434' };
  const server = createServer({ llmFactory: () => null, srcDir: SRC, webDir: WEB, providerInfo });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirement: 'x' }) });
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /^OLLAMA_HOST must be a local address/);
    const status = await (await fetch(`http://127.0.0.1:${server.address().port}/api/status`)).json();
    assert.equal(status.provider.keyEnv, null);
    assert.ok(!('problem' in status.provider));
  } finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
});

test('a real run asks a provider that names its own model for that model, never the default Claude name', async () => {
  const asked = [];
  const replies = [
    '1. add tests',
    JSON.stringify({ files: [{ path: 'test/d.test.js', content: "import { test } from 'node:test'; test('d', () => {});" }] }),
    JSON.stringify({ findings: [] }),
  ];
  const llm = { id: 'ollama', defaultModel: 'local-model:1b', complete: async (s, u, opts) => { asked.push(opts.model); opts.onUsage?.({ inputTokens: 1, outputTokens: 1 }); return replies.shift(); } };
  const s = await start(() => llm);
  const ac = new AbortController();
  try {
    const run = await openRun(s.base, ac.signal);
    const events = await run.until(isGateWaiting);
    assert.ok(asked.length >= 2 && asked.every((m) => m === 'local-model:1b'), `asked: ${asked}`);
    assert.ok(events.filter((e) => e.type === 'usage').every((e) => e.model === 'local-model:1b' && e.provider === 'ollama'));
  } finally { ac.abort(); await s.close(); }
});

test('intake also asks the provider for its own model, not the default Claude name', async () => {
  const asked = [];
  const llm = { id: 'ollama', defaultModel: 'local-model:1b', complete: async (s, u, opts) => { asked.push(opts.model); return JSON.stringify({ title: 't', requirement: 'r', questions: [] }); } };
  const s = await start(() => llm);
  try {
    await fetch(`${s.base}/api/intake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: 'Please add refunds' }) });
    assert.ok(asked.length >= 1 && asked.every((m) => m === 'local-model:1b'), `asked: ${asked}`); // more than one call is the retry on a reply that did not parse
  } finally { await s.close(); }
});

// ---------- budget gate ----------

const pricedLlm = () => {
  const replies = [
    '1. add tests',
    JSON.stringify({ files: [{ path: 'test/d.test.js', content: "import { test } from 'node:test'; test('d', () => {});" }] }),
    JSON.stringify({ findings: [] }),
  ];
  return { complete: async (s, u, opts) => { opts?.onUsage?.({ inputTokens: 10000, outputTokens: 0 }); return replies.shift(); } }; // $0.03 a call
};
const post = (base, body) => fetch(`${base}/api/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const isBudgetWaiting = (e) => e.type === 'gate' && e.kind === 'budget' && e.status === 'waiting';

test('a run over its cap waits at a budget gate; raising the cap continues, and the deploy gate is still an approval', async () => {
  const s = await start(pricedLlm, { budgetPerRequest: 0.05 });
  try {
    const run = await openRun(s.base);
    const events = await run.until(isBudgetWaiting);
    assert.equal(events.find(isBudgetWaiting).budget.scope, 'request');
    const tooLow = await post(s.base, { approved: true, raiseCap: 0.01 });
    assert.equal(tooLow.status, 400);
    assert.match((await tooLow.json()).error, /above the current cap/);
    assert.equal((await post(s.base, { approved: true, raiseCap: 1 })).status, 200);
    await run.until((e) => e.type === 'gate' && e.kind === 'approval' && e.status === 'waiting');
    assert.ok(events.some((e) => e.type === 'gate' && e.kind === 'budget' && e.decision === 'raise' && e.budget.cap === 1));
    await approve(s.base, true);
    assert.equal((await run.until(isEnd)).find(isEnd).outcome, 'deployed');
  } finally { await s.close(); }
});

test('stopping at a budget gate ends the item as rejected, and a second budget decision finds nothing waiting', async () => {
  const s = await start(pricedLlm, { budgetPerRequest: 0.05 });
  try {
    const run = await openRun(s.base);
    await run.until(isBudgetWaiting);
    assert.equal((await approve(s.base, false)).status, 200);
    const events = await run.until(isEnd);
    assert.equal(events.find(isEnd).outcome, 'rejected');
    assert.ok(events.some((e) => e.type === 'gate' && e.kind === 'budget' && e.decision === 'stop'));
    assert.equal((await approve(s.base, true)).status, 409);
  } finally { await s.close(); }
});

test('the settings only change for the next run: raising a cap never edits the saved policy', async () => {
  const s = await start(pricedLlm, { budgetPerRequest: 0.05 });
  try {
    const run = await openRun(s.base);
    await run.until(isBudgetWaiting);
    await post(s.base, { approved: true, raiseCap: 5 });
    assert.equal((await (await fetch(`${s.base}/api/status`)).json()).policy.budgetPerRequest, 0.05);
    await run.until((e) => e.type === 'gate' && e.kind === 'approval');
    await approve(s.base, false);
    await run.until(isEnd);
  } finally { await s.close(); }
});

// ---------- policy gate ----------

const netLlm = () => {
  const replies = [
    '1. add a call',
    JSON.stringify({ files: [{ path: 'test/d.test.js', content: "import { test } from 'node:test'; test('d', () => {});" }, { path: 'src/n.js', content: "export const go = () => fetch('http://x.test');\n" }] }),
    JSON.stringify({ findings: [] }),
  ];
  return { complete: async () => replies.shift() };
};
async function startWithRules(rules) {
  const server = createServer({ llmFactory: netLlm, srcDir: SRC, webDir: WEB, rules });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
const isPolicyWaiting = (e) => e.type === 'gate' && e.kind === 'policy' && e.status === 'waiting';

test('a blocking rule waits at a policy gate; Override goes on to the approval gate, and the rules are on /api/status', async () => {
  const s = await startWithRules([{ id: 'net', check: 'noNetwork', onViolation: 'block' }]);
  try {
    assert.equal((await (await fetch(`${s.base}/api/status`)).json()).rules[0].id, 'net');
    assert.equal((await (await fetch(`${s.base}/api/settings`)).json()).rules[0].check, 'noNetwork');
    const run = await openRun(s.base);
    const events = await run.until(isPolicyWaiting);
    assert.equal(events.find(isPolicyWaiting).policy.violations[0].file, 'src/n.js');
    assert.equal((await post(s.base, { approved: true, raiseCap: 5 })).status, 200, 'a policy gate takes only a yes or a no');
    await run.until((e) => e.type === 'gate' && e.kind === 'approval' && e.status === 'waiting');
    assert.ok(events.some((e) => e.type === 'gate' && e.kind === 'policy' && e.decision === 'override'));
    await approve(s.base, true);
    assert.equal((await run.until(isEnd)).find(isEnd).outcome, 'deployed');
  } finally { await s.close(); }
});

test('Stop at a policy gate ends the item as rejected', async () => {
  const s = await startWithRules([{ id: 'net', check: 'noNetwork', onViolation: 'block' }]);
  try {
    const run = await openRun(s.base);
    await run.until(isPolicyWaiting);
    assert.equal((await approve(s.base, false)).status, 200);
    const events = await run.until(isEnd);
    assert.equal(events.find(isEnd).outcome, 'rejected');
    assert.ok(events.some((e) => e.type === 'gate' && e.kind === 'policy' && e.decision === 'stop'));
  } finally { await s.close(); }
});

test('createServer refuses a bad rule', () => {
  assert.throws(() => createServer({ llmFactory: () => null, srcDir: SRC, webDir: WEB, rules: [{ id: 'x', check: 'nope' }] }), /unknown check "nope"/);
});
