import { laneActiveMs, corrections, reduce, initialState } from './state.js';
import { MODELS } from './settings.js';
import { t } from './i18n.js';

// Illustrative rates in US dollars per million tokens. They are an assumption, not a quote:
// replace them with the rates on your own contract for the models in MODELS (web/settings.js).
export const PRICES = { input: 3, output: 15 };

// Rough hours of manual work for one item like these (plan, code, test, review). An assumption the
// viewer can change on the Results tab.
export const DEFAULT_MANUAL_MINUTES = 180;

export const formatUsd = (v) => (v === null || v === undefined ? '—' : `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`);

// True when every call in the usage was local (no per-token price), and when some were.
export const isLocalOnly = (usage) => Boolean(usage?.local?.calls) && usage.local.calls >= usage.calls;
export const hasLocal = (usage) => Boolean(usage?.local?.calls);

// Cost of a lane's usage. Calls that name a model use that model's price; anything else uses the default rates.
// Local calls have no per-token price and are left out: a run of only local calls has no cost (null), never zero.
export function costOf(usage, prices = PRICES) {
  if (!usage) return 0;
  if (isLocalOnly(usage)) return null;
  const loc = usage.local ?? { inputTokens: 0, outputTokens: 0 };
  const by = usage.byModel ?? {};
  let named = { inputTokens: 0, outputTokens: 0 };
  let total = 0;
  for (const [id, u] of Object.entries(by)) {
    const p = MODELS.find((m) => m.id === id)?.prices ?? prices;
    total += costUsd(u, p);
    named = { inputTokens: named.inputTokens + u.inputTokens, outputTokens: named.outputTokens + u.outputTokens };
  }
  return total + costUsd({ inputTokens: usage.inputTokens - named.inputTokens - loc.inputTokens, outputTokens: usage.outputTokens - named.outputTokens - loc.outputTokens }, prices);
}

// True when any model in the usage has no price in MODELS. costOf still falls back to the default rates so totals never
// break, but a number built on a guessed rate should not be shown as a cost: the page says "price unknown" instead.
export const hasUnknownPrice = (usage) => Object.keys(usage?.byModel ?? {}).some((id) => !MODELS.some((m) => m.id === id && m.prices));

// The text for a cost: the amount, a dash when nothing ran, "price unknown", or "local, no per-token cost" when every
// call was local. `local` is 'only' or 'some' (a mixed run: the amount adds up the hosted calls alone).
export function costText(value, priceUnknown, local) {
  if (local === 'only') return t('cost.local');
  if (priceUnknown) return t('cost.priceUnknown');
  return local === 'some' ? t('cost.hostedPlusLocal', { cost: formatUsd(value) }) : formatUsd(value);
}
export const localKind = (usage) => (isLocalOnly(usage) ? 'only' : hasLocal(usage) ? 'some' : null);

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
  const cost = batch.lanes.reduce((n, l) => n + (costOf(l.state.usage) ?? 0), 0);
  const usages = batch.lanes.filter((l) => l.state.usage?.calls);
  const localLanes = usages.filter((l) => isLocalOnly(l.state.usage)).length;
  const secs = (ms) => (ms === null ? null : Math.round(ms / 100) / 10);
  return {
    ended: ended.length,
    leadSeconds: secs(mean(shipped.map((l) => laneActiveMs(l.events)))),
    failureRate: ended.length ? stopped.length / ended.length : null,
    correctionRate: ended.length ? ended.filter((l) => corrections(l.state.metrics) > 0).length / ended.length : null,
    approvalWaitSeconds: secs(mean(waits)),
    tokens: usage.inputTokens + usage.outputTokens,
    costUsd: usage.calls && localLanes < usages.length ? cost : null,
    local: usage.calls ? (localLanes === usages.length ? 'only' : usages.some((l) => hasLocal(l.state.usage)) ? 'some' : null) : null,
    priceUnknown: batch.lanes.some((l) => hasUnknownPrice(l.state.usage)),
  };
}

// Token totals for a list of events, split into hosted and local, for the audit trail and exports.
export function usageOfEvents(events) {
  let state = initialState();
  for (const e of events) if (e.type === 'usage') state = reduce(state, e);
  const u = state.usage;
  if (!u) return null;
  return { tokens: u.inputTokens + u.outputTokens, cost: costOf(u), local: localKind(u), priceUnknown: hasUnknownPrice(u) };
}

// One row per item: what it used and how long it actively ran.
export function itemCosts(batch) {
  return batch.lanes.map((l) => {
    const u = l.state.usage;
    return {
      title: l.title,
      tokens: (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0),
      costUsd: u?.calls ? costOf(u) : null,
      priceUnknown: hasUnknownPrice(u),
      local: localKind(u),
      seconds: Math.round(laneActiveMs(l.events) / 100) / 10,
      outcome: l.state.outcome ?? null,
    };
  });
}

// Shipped items against a manual-effort estimate. Items run in parallel, so the factory's time is the longest one.
export function manualComparison(batch, minutesPerItem) {
  const per = Number.isFinite(Number(minutesPerItem)) && Number(minutesPerItem) > 0 ? Number(minutesPerItem) : 0;
  const shipped = batch.lanes.filter((l) => l.state.outcome === 'deployed' || l.state.outcome === 'merged').length;
  const times = batch.lanes.filter((l) => l.state.outcome).map((l) => laneActiveMs(l.events));
  return { shipped, manualMinutes: shipped * per, factorySeconds: Math.round(Math.max(0, ...times) / 1000) };
}
