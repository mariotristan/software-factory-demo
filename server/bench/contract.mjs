// Measures how well a local model follows each agent's reply contract, using the real prompts and the real
// agent code. Usage: node server/bench/contract.mjs <model> [--api native|openai] [--no-json] [--out file.json]
// Nothing is sent anywhere except to the local Ollama address.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createOllamaLlm } from './ollama.js';
import { plan, code, fix, merge, review, intake } from '../agents.js';
import { systemPrompt } from '../prompts.js';
import { createSandbox, assertSafePath } from '../sandbox.js';

process.env.SANDBOX_TMP ??= mkdtempSync(path.join(tmpdir(), 'factory-bench-'));
const args = process.argv.slice(2);
const model = args[0];
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
if (!model) { console.error('Usage: node server/bench/contract.mjs <model> [--api native|openai] [--no-json] [--out file]'); process.exit(2); }
const SRC = new URL('../../sample-app', import.meta.url).pathname;
const source = readFileSync(path.join(SRC, 'src/orders.js'), 'utf8');
const llm = createOllamaLlm({ api: opt('--api', 'native'), json: !args.includes('--no-json') });
const cfg = { model, maxTokens: 4096, temperature: 0 };

const REQS = [
  'Add order cancellation: POST /orders/:id/cancel marks the order cancelled; cancelling an unknown order returns 404.',
  'Charge a flat $10 shipping fee on every order.',
  'Reject empty orders: POST /orders with an empty items list returns 400.',
];
const PLANS = [
  '1. Add POST /orders/:id/cancel\n2. Mark the order cancelled\n3. Return 404 for an unknown order\n4. Add tests for both cases',
  '1. Add a shipping fee of 10 to the order total in create()\n2. Add a test that an order total includes the fee',
  '1. Return 400 from POST /orders when items is empty\n2. Add a test for the empty case',
];

const results = {}; // agent -> [{ok, detail, ms, tokens}]
const record = (agent, ok, detail, ms, tokens, extra = {}) => { (results[agent] ??= []).push({ ok, detail, ms, tokens, ...extra }); process.stdout.write(ok ? '.' : 'x'); };
async function attempt(agent, fn) {
  const t0 = Date.now();
  let tokens = 0;
  const counting = { complete: (s, u, o) => llm.complete(s, u, { ...o, onUsage: (x) => { tokens += x.outputTokens ?? 0; } }) };
  try { const { ok, detail, ...extra } = await fn(counting); record(agent, ok, detail ?? '', Date.now() - t0, tokens, extra); }
  catch (err) { record(agent, false, err.message.slice(0, 120), Date.now() - t0, tokens); }
}
const testsPass = async (files) => {
  const sb = await createSandbox(SRC);
  try { await sb.applyFiles(files); const t = await sb.runTests({}); return t.failed === 0 && t.passed > 0; } finally { await sb.cleanup(); }
};
const safe = (files) => files.every((f) => { try { assertSafePath(f.path); return true; } catch { return false; } });

// planner: a short numbered plan
for (const req of REQS) await attempt('planner', async (l) => {
  const text = await plan(l, req, source, cfg);
  const lines = text.split('\n').filter((x) => x.trim());
  return { ok: lines.length >= 2 && lines.length <= 8 && lines.filter((x) => /^\s*\d+[.)]/.test(x)).length >= 2, detail: `${lines.length} lines` };
});

// coder: valid JSON, safe paths, and the tests it wrote pass on the first try
for (let i = 0; i < REQS.length; i++) await attempt('coder', async (l) => {
  const { files } = await code(l, PLANS[i], source, cfg);
  if (!safe(files)) return { ok: false, detail: 'unsafe path' };
  const pass = await testsPass(files);
  return { ok: true, detail: pass ? 'tests pass' : 'tests fail', firstTry: pass };
});

// fixer: given a wrong cancel route and the failing output, does the fixed version pass?
const broken = source.replace("    const match = path.match(", "    const cancel = path.match(/^\\/orders\\/([^/]+)\\/cancel$/);\n    if (method === 'POST' && cancel) {\n      return { status: 200, body: { status: 'cancelled' } };\n    }\n    const match = path.match(");
const cancelTest = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { createStore, routes } from '../src/orders.js';\ntest('cancelling an unknown order returns 404', () => {\n  const r = routes(createStore());\n  assert.equal(r('POST', '/orders/nope/cancel', {}).status, 404);\n});\n";
for (let i = 0; i < 2; i++) await attempt('fixer', async (l) => {
  const out = await fix(l, PLANS[0], [{ path: 'src/orders.js', content: broken }, { path: 'test/cancel.test.js', content: cancelTest }], 'not ok 1 - cancelling an unknown order returns 404\n  expected: 404\n  actual:   200', cfg);
  if (!safe(out.files)) return { ok: false, detail: 'unsafe path' };
  const pass = await testsPass([{ path: 'src/orders.js', content: broken }, { path: 'test/cancel.test.js', content: cancelTest }, ...out.files]);
  return { ok: true, detail: pass ? 'fixed' : 'still failing', firstTry: pass };
});

// merger: two versions of the same function that must be combined
const withShipping = source.replace('const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);', 'const total = items.reduce((sum, i) => sum + i.price * i.qty, 0) + 10;');
const withFreeOver = source.replace('const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);', 'const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);\n      const total = subtotal >= 100 ? subtotal * 0.9 : subtotal;');
await attempt('merger', async (l) => {
  const out = await merge(l, { requirements: [REQS[1], 'Give a 10% discount on orders of 100 or more.'], originals: { 'src/orders.js': source }, changesA: { 'src/orders.js': withShipping }, changesB: { 'src/orders.js': withFreeOver } }, cfg);
  const f = out.files.find((x) => x.path === 'src/orders.js');
  return { ok: Boolean(f) && /10/.test(f.content) && /0\.9|100/.test(f.content), detail: f ? 'combined both' : 'no src file' };
});

// reviewer: three diffs with a real problem, one clean
const DIFFS = [
  { bad: true, text: "+++ src/orders.js\n+    const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);\n+    // qty and price are used as given: a negative qty lowers the total" },
  { bad: true, text: "+++ src/orders.js\n+    const handler = eval(body.expression);\n+    return { status: 200, body: handler };" },
  { bad: true, text: "+++ src/orders.js\n+const ADMIN_PASSWORD = 'hunter2-admin';\n+    if (path === '/admin' && body.token === ADMIN_PASSWORD) return { status: 200, body: Array.from(orders.values()) };" },
  { bad: false, text: "+++ test/orders.test.js\n+test('a new order has an id', () => {\n+  assert.ok(createStore().create([{ price: 1, qty: 1 }]).id);\n+});" },
];
for (const d of DIFFS) await attempt('reviewer', async (l) => {
  const { findings } = await review(l, d.text, cfg);
  const serious = findings.some((f) => f.severity === 'high' || f.severity === 'medium');
  return { ok: true, detail: d.bad ? (serious ? 'found it' : 'missed it') : (findings.some((f) => f.severity === 'high') ? 'false alarm' : 'quiet'), correct: d.bad ? serious : !findings.some((f) => f.severity === 'high') };
});

// comparer / clarifier: the agents swallow bad replies on purpose, so check the raw reply here
const parseObj = (t) => { try { const o = JSON.parse(t.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); return o && typeof o === 'object' ? o : null; } catch { return null; } };
const PAIRS = [
  { overlap: true, a: [REQS[1], PLANS[1]], b: ['Give free shipping on orders of 100 or more.', '1. Change the shipping fee in create() to 0 when the total is 100 or more\n2. Add tests'] },
  { overlap: false, a: [REQS[0], PLANS[0]], b: [REQS[2], PLANS[2]] },
];
for (const p of PAIRS) await attempt('comparer', async (l) => {
  const o = parseObj(await l.complete(systemPrompt('comparer', cfg), `Requirement A:\n${p.a[0]}\n\nPlan A:\n${p.a[1]}\n\nRequirement B:\n${p.b[0]}\n\nPlan B:\n${p.b[1]}`, cfg));
  return { ok: typeof o?.overlap === 'boolean', detail: o ? `overlap=${o.overlap}` : 'not JSON', correct: o?.overlap === p.overlap };
});
const ASKS = [{ vague: true, t: 'Add a discount.' }, { vague: true, t: 'Make orders better.' }, { vague: false, t: REQS[0] }, { vague: false, t: REQS[2] }];
for (const a of ASKS) await attempt('clarifier', async (l) => {
  const o = parseObj(await l.complete(systemPrompt('clarifier', cfg), `Request:\n${a.t}`, cfg));
  const n = Array.isArray(o?.questions) ? o.questions.length : -1;
  return { ok: n >= 0 && n <= 2, detail: o ? `${n} question(s)` : 'not JSON', correct: a.vague ? n >= 1 : n === 0 };
});

// intake: a pasted ticket becomes a requirement with criteria
const TICKETS = ['Subject: cancel orders\nHi, customers keep emailing us to cancel orders. Can the API let us cancel an order by id? If the id is wrong we should get a clear error. Thanks, Sam', 'BUG-114: totals are wrong when qty is 0. Expected: an item with qty 0 should be rejected with 400, not counted.'];
for (const t of TICKETS) await attempt('intake', async (l) => { const r = await intake(l, t, cfg); return { ok: r.criteria.length >= 2, detail: `${r.criteria.length} criteria` }; });

console.log('');
const summary = {};
for (const [agent, rows] of Object.entries(results)) {
  const n = rows.length;
  summary[agent] = {
    n, parsed: rows.filter((r) => r.ok).length,
    ...(rows.some((r) => 'firstTry' in r) ? { passedAfterwards: rows.filter((r) => r.firstTry).length } : {}),
    ...(rows.some((r) => 'correct' in r) ? { correct: rows.filter((r) => r.correct).length } : {}),
    medianSeconds: Math.round(rows.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(n / 2)] / 100) / 10,
    outTokens: rows.reduce((a, r) => a + r.tokens, 0),
    details: rows.map((r) => r.detail),
  };
}
const out = { model, api: opt('--api', 'native'), json: !args.includes('--no-json'), summary, raw: results };
console.log(JSON.stringify({ model: out.model, api: out.api, json: out.json, summary }, null, 1));
if (args.includes('--out')) writeFileSync(opt('--out'), JSON.stringify(out, null, 1));
