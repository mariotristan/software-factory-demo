// Runs the four requests of the recorded demo through the real pipeline against a local model, one after another,
// approving every item that reaches the gate. Usage: node server/bench/e2e.mjs <model> [--out file.json]
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createOllamaLlm } from './ollama.js';
import { runPipeline } from '../pipeline.js';
import { DEFAULT_SETTINGS } from '../../web/settings.js';

process.env.SANDBOX_TMP ??= mkdtempSync(path.join(tmpdir(), 'factory-bench-'));
const model = process.argv[2];
if (!model) { console.error('Usage: node server/bench/e2e.mjs <model> [--out file]'); process.exit(2); }
const SRC = new URL('../../sample-app', import.meta.url).pathname;
const REQS = [
  'Add a discount code endpoint: POST /orders/:id/discount with {"code": "SAVE10"} applies 10% off; unknown codes return 400.',
  'Add order cancellation: POST /orders/:id/cancel marks the order cancelled; cancelling an unknown order returns 404.',
  'Reject empty orders: POST /orders with an empty items list returns 400.',
  'Add a discount code endpoint: POST /discounts/apply takes a code and an order id and lowers the total.',
];
const llm = createOllamaLlm({});
const agents = Object.fromEntries(Object.entries(DEFAULT_SETTINGS.agents).map(([k, v]) => [k, { ...v, model, maxTokens: 4096, temperature: 0 }]));
const rows = [];
for (const requirement of REQS) {
  const events = [];
  const t0 = Date.now();
  let tokens = 0;
  await runPipeline({ llm, requirement, srcDir: SRC, agents, emit: (e) => { events.push(e); if (e.type === 'usage') tokens += e.outputTokens; }, waitForApproval: async () => true });
  const end = events.find((e) => e.type === 'end');
  const m = events.find((e) => e.type === 'metrics');
  const findings = events.find((e) => e.kind === 'findings')?.content ?? '';
  const stopped = events.filter((e) => e.type === 'stage' && e.status === 'failed').map((e) => e.stage);
  rows.push({ requirement: requirement.slice(0, 60), outcome: end?.outcome, fixes: m?.fixes ?? null, securityFixes: m?.securityFixes ?? null, seconds: Math.round((Date.now() - t0) / 1000), outputTokens: tokens, failedStages: [...new Set(stopped)], error: events.find((e) => e.type === 'error')?.message ?? null, findings: findings.slice(0, 160) });
  process.stdout.write(`${end?.outcome ?? '?'} `);
}
console.log('');
console.table(rows.map(({ findings, ...r }) => r));
if (process.argv.includes('--out')) writeFileSync(process.argv[process.argv.indexOf('--out') + 1], JSON.stringify({ model, rows }, null, 1));
