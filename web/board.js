// The Board view: the same work items as the lanes, drawn as cards in stage columns. Nothing here keeps
// state of its own. A card is worked out from an item's reduced state (and its events, for timing), so a
// run looks the same in both views, at every point of the scrubber. Pure functions, tested.
import { STAGE_IDS, corrections, laneActiveMs, reduce, initialState } from './state.js';
import { laneStatus } from './status.js';
import { costOf, hasUnknownPrice, localKind } from './metrics.js';

export const COLUMNS = ['request', 'planner', 'coder', 'tester', 'security', 'approval', 'shipped', 'stopped'];

// Which column a stage belongs to. The deployer stage lives in Approval: it only runs once the person has approved.
const STAGE_COLUMN = { requirement: 'request', planner: 'planner', coder: 'coder', tester: 'tester', security: 'security', deployer: 'approval' };

// The column rule, from the item's state alone (first match wins):
//   1. outcome deployed or merged           -> Shipped (a merged item shipped inside the other item's change)
//   2. outcome rejected, stopped or failed  -> Stopped (by the person or by the factory)
//   3. waiting at the gate (gate 'waiting') -> Approval
//   4. a stage is running or waiting        -> that stage's column. When two are (the coder fixing after a
//      failed test run) the later stage in the pipeline wins, which is the one that last started.
//   5. otherwise the furthest stage that has started (done or failed) -> its column. Between two stages, or
//      after a failed test run before the coder starts again, the card stays where it last was.
//   6. nothing has started yet, or the clarifier is asking questions before planning -> Request.
export function columnOf(state) {
  const o = state.outcome;
  if (o === 'deployed' || o === 'merged') return 'shipped';
  if (o === 'rejected' || o === 'stopped' || o === 'failed') return 'stopped';
  if (state.gate === 'waiting') return 'approval';
  if (state.clarify?.status === 'asking') return 'request';
  const status = (id) => state.stages[id]?.status ?? 'idle';
  const active = STAGE_IDS.filter((id) => status(id) === 'running' || status(id) === 'waiting');
  if (active.length) return STAGE_COLUMN[active[active.length - 1]];
  const started = STAGE_IDS.filter((id) => status(id) !== 'idle');
  return started.length ? STAGE_COLUMN[started[started.length - 1]] : 'request';
}

// When the card entered its current column, as an event time (ms), and the time of the newest event.
// Replays the events, so it needs no stored state. Time in the column is `lastAt - enteredAt`.
function columnTimes(events) {
  let state = initialState();
  let column = 'request';
  let enteredAt = events.length ? events[0].at ?? 0 : 0;
  let lastAt = enteredAt;
  for (const e of events) {
    state = reduce(state, e);
    lastAt = e.at ?? lastAt;
    const next = columnOf(state);
    if (next !== column) { column = next; enteredAt = lastAt; }
  }
  return { enteredAt, lastAt };
}

// One card. `lane` is { title, state, events } (for a scrubbed view pass the events up to that point).
export function cardOf(lane, index) {
  const { state } = lane;
  const events = lane.events ?? [];
  const column = columnOf(state);
  const { enteredAt, lastAt } = columnTimes(events);
  const usage = state.usage;
  const tokens = usage ? usage.inputTokens + usage.outputTokens : 0;
  const status = laneStatus(state, STAGE_IDS);
  const decidable = state.gate === 'waiting' && !state.outcome;
  return {
    index,
    title: lane.title,
    column,
    status, // { label, tone }: the same words and tone as the lane
    needsYou: status.tone === 'attention',
    gateKind: decidable ? state.gateKind ?? 'approval' : null,
    canDecide: decidable, // the gate's two buttons are offered (Approve and Reject, or Continue and Stop for a budget gate)
    asking: state.clarify?.status === 'asking' && !state.outcome,
    ms: Math.max(0, lastAt - enteredAt),
    tokens,
    costUsd: tokens > 0 ? costOf(usage) : null,
    priceUnknown: hasUnknownPrice(usage),
    local: localKind(usage),
    fixes: corrections(state.metrics),
    activeMs: laneActiveMs(events),
  };
}

// Every column with its cards, in lane order. `views` is an array of { title, state, events }.
export function boardOf(views) {
  const cards = views.map((v, i) => cardOf(v, i));
  return COLUMNS.map((id) => ({ id, cards: cards.filter((c) => c.column === id) }));
}

// "12s", "1m 05s": time in the column.
export function durationText(ms) {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

// Cards whose column changed since `previous` (a Map of lane index -> column): [{ index, title, column }].
// A lane not in `previous` has not been seen yet, so it is not a move.
export function moves(previous, columns) {
  const out = [];
  for (const col of columns) for (const c of col.cards) {
    if (previous.has(c.index) && previous.get(c.index) !== col.id) out.push({ index: c.index, title: c.title, column: col.id });
  }
  return out;
}
