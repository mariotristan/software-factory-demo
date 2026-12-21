import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLlm } from './llm.js';
import { runPipeline, diffFile, MAX_FIXES } from './pipeline.js';
import { merge, fix } from './agents.js';
import { createSandbox, assertSafePath } from './sandbox.js';
import { findConflicts } from './conflicts.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const MAX_BODY = 100_000;
const MAX_REQUIREMENT = 2000;
const MAX_BATCH = 4;

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

// Requiring a JSON content type forces browsers to preflight cross-site requests, which we never answer.
const isJson = (req) => /^application\/json\b/i.test(req.headers['content-type'] ?? '');

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { reject(new Error('Invalid JSON')); return; }
      if (data === null || typeof data !== 'object' || Array.isArray(data)) reject(new Error('Body must be a JSON object'));
      else resolve(data);
    });
    req.on('error', reject);
  });
}

// Lanes whose change clashes with another lane that is also waiting at its gate.
const openConflicts = (run) => run.conflicts.filter((c) => !c.resolved && c.runs.every((r) => run.gates.has(r)));
const isBlocked = (run, lane) => openConflicts(run).some((c) => c.runs.includes(lane));

// Compares the lanes now waiting for approval and tells the page about each new clash once.
function announceConflicts(run) {
  const waiting = [...run.gates.keys()].map((r) => ({ run: r, ...(run.changes.get(r) ?? { changes: {} }) }));
  for (const c of findConflicts(waiting)) {
    if (run.conflicts.some((k) => k.runs[0] === c.runs[0] && k.runs[1] === c.runs[1] && !k.resolved)) continue;
    run.conflicts.push({ ...c, resolved: false });
    run.write({ at: Date.now() - run.t0, type: 'conflict', status: 'found', ...c });
  }
}

export function createServer({ llmFactory, srcDir, webDir }) {
  let active = null; // { closed, controller, gates: Map<lane, (approved:boolean)=>void> }

  // Starts every requirement at once. `tag` adds the lane index as `run` on each event (batch mode).
  async function startRuns(res, llm, requirements, tag) {
    const run = { closed: false, controller: new AbortController(), gates: new Map(), changes: new Map(), conflicts: [], t0: Date.now(), write: null, llm: null, requirements };
    active = run;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });

    // Disconnect (including the presenter's Reset): reject every waiting gate, cancel in-flight
    // model calls, and free the slot now so the next Run is not blocked by a run nobody is watching.
    res.on('close', () => {
      run.closed = true;
      const gates = [...run.gates.values()];
      run.gates.clear();
      for (const gate of gates) gate(false);
      run.controller.abort();
      if (active === run) active = null;
    });

    const write = (e) => { if (!run.closed) res.write(`data: ${JSON.stringify(e)}\n\n`); };
    run.write = write;

    const guardedLlm = {
      complete: (system, user, opts) => (run.closed
        ? Promise.reject(new Error('Run cancelled'))
        : llm.complete(system, user, { ...opts, signal: run.controller.signal })),
    };
    run.llm = guardedLlm;
    try {
      // Each run is independent: runPipeline never throws, it reports failures as events.
      await Promise.all(requirements.map((requirement, i) => runPipeline({
        llm: guardedLlm,
        requirement,
        srcDir,
        signal: run.controller.signal,
        emit: (e) => write(tag ? { ...e, run: i } : e),
        waitForApproval: ({ changes, originals } = {}) => (run.closed
          ? Promise.resolve(false)
          : new Promise((resolve) => {
            run.gates.set(i, resolve);
            run.changes.set(i, { changes: changes ?? {}, originals: originals ?? {} });
            announceConflicts(run);
          })),
      })));
    } finally {
      if (active === run) active = null;
      if (!res.writableEnded) res.end();
    }
  }

  const validRequirement = (r) => typeof r === 'string' && r.trim().length > 0 && r.trim().length <= MAX_REQUIREMENT;

  async function handleRun(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    const llm = llmFactory();
    if (!llm) return sendJson(res, 503, { error: 'ANTHROPIC_API_KEY not set' });
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    if (!validRequirement(body.requirement)) return sendJson(res, 400, { error: 'Requirement must be 1-2000 characters' });
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });
    await startRuns(res, llm, [body.requirement.trim()], false);
  }

  async function handleBatch(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    const llm = llmFactory();
    if (!llm) return sendJson(res, 503, { error: 'ANTHROPIC_API_KEY not set' });
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const list = body.requirements;
    if (!Array.isArray(list) || list.length < 1 || list.length > MAX_BATCH || !list.every(validRequirement)) {
      return sendJson(res, 400, { error: `Send 1-${MAX_BATCH} requirements of 1-2000 characters each` });
    }
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });
    await startRuns(res, llm, list.map((r) => r.trim()), true);
  }

  async function handleApprove(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const gates = active?.gates;
    let lane;
    if (body.run === undefined) {
      if (gates?.size === 1) lane = [...gates.keys()][0]; // unambiguous: exactly one gate is waiting
    } else if (Number.isInteger(body.run) && gates?.has(body.run)) {
      lane = body.run;
    }
    if (lane === undefined) return sendJson(res, 409, { error: 'No approval is waiting' });
    if (body.approved === true && isBlocked(active, lane)) {
      return sendJson(res, 409, { error: 'This change conflicts with another one waiting for approval. Resolve the conflict first.' });
    }
    const resolve = gates.get(lane);
    gates.delete(lane);
    resolve(body.approved === true);
    sendJson(res, 200, { ok: true });
  }

  // Asks the merging agent to combine two clashing changes, proves the result with both lanes' tests,
  // then lets the first lane carry the merged change to approval while the second ends as merged.
  async function mergeLanes(run, conflict) {
    const [a, b] = conflict.runs;
    const at = () => Date.now() - run.t0;
    run.write({ at: at(), type: 'conflict', status: 'merging', runs: conflict.runs });
    let sandbox;
    try {
      const A = run.changes.get(a);
      const B = run.changes.get(b);
      const originals = { ...B.originals, ...A.originals };
      const { files } = await merge(run.llm, {
        requirements: [run.requirements[a], run.requirements[b]], originals, changesA: A.changes, changesB: B.changes,
      });
      for (const f of files) assertSafePath(f.path);
      sandbox = await createSandbox(srcDir);
      const written = new Map();
      const apply = async (fs) => { await sandbox.applyFiles(fs); for (const f of fs) written.set(f.path, f.content); };
      // Both lanes' own tests run first, so the merged code has to satisfy both requirements.
      const tests = [...Object.entries(A.changes), ...Object.entries(B.changes)].filter(([p]) => p.startsWith('test/')).map(([path, content]) => ({ path, content }));
      await apply(tests);
      await apply(files);
      for (let attempt = 0; ; attempt++) {
        const result = await sandbox.runTests({ signal: run.controller.signal });
        if (result.failed === 0) break;
        if (attempt >= MAX_FIXES) throw new Error('The merged change still fails its tests.');
        const fixed = await fix(run.llm, `Merge these two requests into one change.\nA: ${run.requirements[a]}\nB: ${run.requirements[b]}`,
          [...written].map(([path, content]) => ({ path, content })), result.output);
        for (const f of fixed.files) assertSafePath(f.path);
        await apply(fixed.files);
      }
      const merged = Object.fromEntries(written);
      run.changes.set(a, { changes: merged, originals });
      run.changes.delete(b);
      const diff = [...written].map(([path, content]) => diffFile({ path, content }, originals[path])).join('\n\n');
      run.write({ run: a, at: at(), type: 'log', stage: 'coder', text: `Merged with "${run.requirements[b]}": one change now covers both requests.` });
      run.write({ run: a, at: at(), type: 'output', stage: 'coder', kind: 'diff', content: diff });
      conflict.resolved = true;
      run.write({ at: at(), type: 'conflict', status: 'resolved', runs: conflict.runs, keep: 'merged' });
      const release = run.gates.get(b);
      run.gates.delete(b);
      release?.('merged');
    } catch (err) {
      conflict.merging = false;
      run.write({ at: at(), type: 'conflict', status: 'merge-failed', runs: conflict.runs, reason: err.message });
    } finally {
      await sandbox?.cleanup();
    }
  }

  async function handleResolve(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const { runs, keep } = body;
    if (!Array.isArray(runs) || runs.length !== 2 || !runs.every(Number.isInteger) || !(keep === 'merge' || runs.includes(keep))) {
      return sendJson(res, 400, { error: 'Send runs: [a, b] and keep: a, b or "merge"' });
    }
    const conflict = active && openConflicts(active).find((c) => c.runs[0] === runs[0] && c.runs[1] === runs[1]);
    if (!conflict) return sendJson(res, 409, { error: 'No such conflict is waiting' });
    if (conflict.merging) return sendJson(res, 409, { error: 'The merge is already running' });
    if (keep === 'merge') {
      conflict.merging = true;
      mergeLanes(active, conflict); // runs in the background; progress arrives as conflict events
      return sendJson(res, 200, { ok: true });
    }
    conflict.resolved = true;
    active.write({ at: Date.now() - active.t0, type: 'conflict', status: 'resolved', runs: conflict.runs, keep });
    const drop = conflict.runs.find((r) => r !== keep);
    const release = active.gates.get(drop);
    active.gates.delete(drop);
    release?.(false); // the other change is not shipped
    sendJson(res, 200, { ok: true });
  }

  async function handleStatic(req, res) {
    const url = new URL(req.url, 'http://localhost');
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return sendJson(res, 400, { error: 'Bad path' }); }
    if (rel.endsWith('/')) rel += 'index.html';
    const root = path.resolve(webDir);
    const file = path.resolve(root, `.${rel}`);
    if (file !== root && !file.startsWith(root + path.sep)) return sendJson(res, 403, { error: 'Forbidden' });
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      sendJson(res, 404, { error: 'Not found' });
    }
  }

  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const route =
      req.method === 'GET' && pathname === '/api/status' ? async () => sendJson(res, 200, { live: Boolean(llmFactory()) })
      : req.method === 'POST' && pathname === '/api/run' ? () => handleRun(req, res)
      : req.method === 'POST' && pathname === '/api/batch' ? () => handleBatch(req, res)
      : req.method === 'POST' && pathname === '/api/approve' ? () => handleApprove(req, res)
      : req.method === 'POST' && pathname === '/api/resolve' ? () => handleResolve(req, res)
      : req.method === 'GET' ? () => handleStatic(req, res)
      : async () => sendJson(res, 405, { error: 'Method not allowed' });
    route().catch((err) => {
      if (!res.headersSent) sendJson(res, 500, { error: err.message });
      else res.end();
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const key = process.env.ANTHROPIC_API_KEY;
  const port = Number(process.env.PORT) || 8787;
  createServer({
    llmFactory: () => (key ? createLlm(key) : null),
    srcDir: path.join(root, 'sample-app'),
    webDir: path.join(root, 'web'),
  }).listen(port, '127.0.0.1', () => {
    console.log(`Software factory demo: http://127.0.0.1:${port}  (live mode ${key ? 'ready' : 'off: set ANTHROPIC_API_KEY'})`);
  });
}
