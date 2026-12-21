import { laneActiveMs, corrections } from './state.js';

// Illustrative rates in US dollars per million tokens. They are an assumption, not a quote:
// replace them with the rates on your own contract for the model in server/llm.js.
export const PRICES = { input: 3, output: 15 };

export const costUsd = (usage, prices = PRICES) =>
  ((usage?.inputTokens ?? 0) * prices.input + (usage?.outputTokens ?? 0) * prices.output) / 1_000_000;

// Time a lane spent waiting for a human decision at its gate.
export function approvalWaitMs(events) {
  let total = 0;
  let since = null;
  for (const e of events) {
    if (e.type !== 'gate') continue;
    if (e.status === 'waiting') since = e.at;
    else if (since !== null) { total += e.at - since; since = null; }
  }
  return total;
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// Delivery numbers for the lanes that have finished. Null means "nothing to measure yet".
export function deliveryMetrics(batch) {
  const ended = batch.lanes.filter((l) => l.state.outcome);
  const shipped = ended.filter((l) => l.state.outcome === 'deployed' || l.state.outcome === 'merged');
  const stopped = ended.filter((l) => l.state.outcome === 'rejected' || l.state.outcome === 'failed');
  const waits = ended.map((l) => approvalWaitMs(l.events)).filter((ms) => ms > 0);
  const usage = batch.lanes.reduce((u, l) => ({
    inputTokens: u.inputTokens + (l.state.usage?.inputTokens ?? 0),
    outputTokens: u.outputTokens + (l.state.usage?.outputTokens ?? 0),
    calls: u.calls + (l.state.usage?.calls ?? 0),
  }), { inputTokens: 0, outputTokens: 0, calls: 0 });
  const secs = (ms) => (ms === null ? null : Math.round(ms / 100) / 10);
  return {
    ended: ended.length,
    leadSeconds: secs(mean(shipped.map((l) => laneActiveMs(l.events)))),
    failureRate: ended.length ? stopped.length / ended.length : null,
    correctionRate: ended.length ? ended.filter((l) => corrections(l.state.metrics) > 0).length / ended.length : null,
    approvalWaitSeconds: secs(mean(waits)),
    tokens: usage.inputTokens + usage.outputTokens,
    costUsd: usage.calls ? costUsd(usage) : null,
  };
}
