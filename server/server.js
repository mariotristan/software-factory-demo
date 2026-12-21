import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLlm } from './llm.js';
import { runPipeline } from './pipeline.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const MAX_BODY = 100_000;
const MAX_REQUIREMENT = 2000;

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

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
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

export function createServer({ llmFactory, srcDir, webDir }) {
  let active = null; // { resolveGate: ((approved:boolean)=>void) | null }

  async function handleRun(req, res) {
    const llm = llmFactory();
    if (!llm) return sendJson(res, 503, { error: 'ANTHROPIC_API_KEY not set' });
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const requirement = typeof body.requirement === 'string' ? body.requirement.trim() : '';
    if (!requirement || requirement.length > MAX_REQUIREMENT) return sendJson(res, 400, { error: 'Requirement must be 1-2000 characters' });
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });

    const run = { resolveGate: null, closed: false };
    active = run;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.on('close', () => {
      run.closed = true;
      run.resolveGate?.(false);
    });

    // After a disconnect, stop spending model calls: the next agent call aborts the run.
    const guardedLlm = {
      complete: (system, user) => (run.closed ? Promise.reject(new Error('Run cancelled')) : llm.complete(system, user)),
    };
    try {
      await runPipeline({
        llm: guardedLlm,
        requirement,
        srcDir,
        emit: (e) => { if (!run.closed) res.write(`data: ${JSON.stringify(e)}\n\n`); },
        waitForApproval: () => (run.closed ? Promise.resolve(false) : new Promise((resolve) => { run.resolveGate = resolve; })),
      });
    } finally {
      active = null;
      if (!res.writableEnded) res.end();
    }
  }

  async function handleApprove(req, res) {
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    if (!active?.resolveGate) return sendJson(res, 409, { error: 'No approval is waiting' });
    const resolve = active.resolveGate;
    active.resolveGate = null;
    resolve(body.approved === true);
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
      : req.method === 'POST' && pathname === '/api/approve' ? () => handleApprove(req, res)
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
