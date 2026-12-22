// Experiment: does a file-block reply format (no JSON escaping) fix the code-writing agents on local models?
// Usage: node server/bench/blocks.mjs <model> [--out file.json]. Same cases and checks as contract.mjs.
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createOllamaLlm } from './ollama.js';
import { BASE_PROMPTS } from '../prompts.js';
import { createSandbox, assertSafePath } from '../sandbox.js';

process.env.SANDBOX_TMP ??= mkdtempSync(path.join(tmpdir(), 'factory-bench-'));
const model = process.argv[2];
const SRC = new URL('../../sample-app', import.meta.url).pathname;
const source = readFileSync(path.join(SRC, 'src/orders.js'), 'utf8');
const llm = createOllamaLlm({ json: false });
const cfg = { model, maxTokens: 4096, temperature: 0 };
const FORMAT = `\n\nIMPORTANT: do not reply with JSON. For each file you change, write a block exactly like this and nothing else:\n=== FILE: <path> ===\n<the complete file content, written as plain code>\n=== END FILE ===`;
const swap = (p) => p.replace(/Reply with ONLY a JSON object:[^\n]*\n?/, '').replace(/Return the complete content[^\n]*/, 'Return the complete content of every file you change.') + FORMAT;
export const parseBlocks = (text) => [...text.matchAll(/=== FILE: (.+?) ===\n([\s\S]*?)\n=== END FILE ===/g)].map((m) => ({ path: m[1].trim(), content: `${m[2].replace(/^```\w*\n/, '').replace(/\n```$/, '')}\n` }));
const REQS = ['Add order cancellation: POST /orders/:id/cancel marks the order cancelled; cancelling an unknown order returns 404.', 'Charge a flat $10 shipping fee on every order.', 'Reject empty orders: POST /orders with an empty items list returns 400.'];
const PLANS = ['1. Add POST /orders/:id/cancel\n2. Mark the order cancelled\n3. Return 404 for an unknown order\n4. Add tests for both cases', '1. Add a shipping fee of 10 to the order total in create()\n2. Add a test that an order total includes the fee', '1. Return 400 from POST /orders when items is empty\n2. Add a test for the empty case'];
const rows = [];
const run = async (files) => { const sb = await createSandbox(SRC); try { await sb.applyFiles(files); const t = await sb.runTests({}); return { pass: t.failed === 0 && t.passed > 0, output: t.output }; } finally { await sb.cleanup(); } };
const safeFiles = (files) => files.length > 0 && files.every((f) => { try { assertSafePath(f.path); return true; } catch { return false; } });
for (let i = 0; i < 3; i++) {
  const t0 = Date.now();
  let files = parseBlocks(await llm.complete(swap(BASE_PROMPTS.coder), `Plan:\n${PLANS[i]}\n\nCurrent src/orders.js:\n${source}`, cfg));
  const row = { req: REQS[i].slice(0, 40), parsed: safeFiles(files), firstTry: false, fixes: 0, finalPass: false };
  let written = new Map(files.map((f) => [f.path, f.content]));
  if (row.parsed) {
    let r = await run([...written].map(([p, c]) => ({ path: p, content: c })));
    row.firstTry = r.pass;
    while (!r.pass && row.fixes < 2) {
      row.fixes++;
      const current = [...written].map(([p, c]) => `--- ${p}\n${c}`).join('\n\n');
      const fixed = parseBlocks(await llm.complete(swap(BASE_PROMPTS.fixer), `Plan:\n${PLANS[i]}\n\nYour files:\n${current}\n\nTest output (tail):\n${r.output.slice(-3000)}`, cfg));
      if (process.env.SHOW) console.log('\nFIX', row.fixes, fixed.map((f) => `${f.path}(${f.content.length})`).join(', '), '| first lines:', (fixed.find((f) => f.path.startsWith('test/'))?.content ?? '').split('\n').slice(0, 3).join(' / '), '| tail has the cause:', r.output.slice(-3000).includes('is not defined'), '| err:', r.output.split('\n').find((l) => /Error/.test(l)));
      if (!safeFiles(fixed)) break;
      for (const f of fixed) written.set(f.path, f.content);
      r = await run([...written].map(([p, c]) => ({ path: p, content: c })));
    }
    row.finalPass = r.pass;
  }
  row.seconds = Math.round((Date.now() - t0) / 100) / 10;
  rows.push(row);
  process.stdout.write(row.finalPass ? (row.firstTry ? '.' : 'f') : row.parsed ? 'x' : '?');
}
console.log(`\n${model}: parsed ${rows.filter((r) => r.parsed).length}/3, first try ${rows.filter((r) => r.firstTry).length}/3, passing within 2 fixes ${rows.filter((r) => r.finalPass).length}/3`);
if (process.argv.includes('--out')) writeFileSync(process.argv[process.argv.indexOf('--out') + 1], JSON.stringify({ model, rows }, null, 1));
