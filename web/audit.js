import { changedFiles } from './summary.js';
import { describePolicy } from './policy.js';

const AGENT = { requirement: 'Request', planner: 'Planner agent', coder: 'Coder agent', tester: 'Tester agent', security: 'Security agent', deployer: 'Deployer agent' };
const agent = (stage) => AGENT[stage] ?? 'Factory';
const secs = (ms) => Math.round(ms / 100) / 10;

function laneRows(title, events) {
  const rows = [];
  const add = (e, actor, action) => rows.push({ item: title, seconds: secs(e.at), actor, action });
  for (const e of events) {
    if (e.type === 'stage') {
      if (e.status === 'running') add(e, agent(e.stage), 'started');
      else if (e.status === 'failed') add(e, agent(e.stage), 'reported failures');
    } else if (e.type === 'output') {
      if (e.kind === 'diff') {
        const files = changedFiles(e.content);
        add(e, agent(e.stage), files.length ? `changed ${files.join(', ')}` : 'changed code');
      } else if (e.kind === 'tests') add(e, agent(e.stage), String(e.content));
      else if (e.kind === 'deploy') add(e, agent(e.stage), String(e.content));
      else if (e.kind === 'findings') {
        const list = String(e.content).split('\n').map((l) => l.replace(/^[-*\s]+/, '').trim()).filter((l) => /^(high|medium|low):/i.test(l));
        const high = list.filter((l) => /^high:/i.test(l)).length;
        add(e, agent(e.stage), list.length ? `reported ${list.length} finding${list.length === 1 ? '' : 's'}${high ? ` (${high} high)` : ''}` : 'reported no serious findings');
      }
    } else if (e.type === 'gate') {
      if (e.status === 'waiting') add(e, 'Factory', `waiting for a person to approve${e.approvals ? ` (approval ${e.approvals.have + 1} of ${e.approvals.need})` : ''}`);
      else if (e.status === 'approved') add(e, 'A person', 'approved');
      else if (e.status === 'rejected') add(e, 'A person', 'rejected');
      else if (e.status === 'merged') add(e, 'Factory', 'merged this item into another before shipping');
    } else if (e.type === 'clarify') {
      if (e.status === 'asking') add(e, 'Clarifier agent', `asked ${e.questions.length} question${e.questions.length === 1 ? '' : 's'}: ${e.questions.join(' ')}`);
      else if (e.status === 'answered') add(e, 'A person', `answered: ${(e.answers ?? []).map((a) => `${a.question} ${a.answer || '(no answer)'}`).join(' | ')}`);
      else if (e.status === 'skipped') add(e, 'A person', 'skipped the questions');
    } else if (e.type === 'error') add(e, 'Factory', `error: ${e.message}`);
    else if (e.type === 'end') add(e, 'Factory', `item ended as ${e.outcome}`);
  }
  return rows;
}

// Every recorded action in a batch as plain rows: item, seconds since that item started, who, what.
export function auditEntries(batch) {
  const rows = (batch.lanes ?? []).flatMap((l) => [
    ...(l.revertOf !== undefined && batch.lanes[l.revertOf] ? [{ item: l.title, seconds: 0, actor: 'Factory', action: `opened to undo "${batch.lanes[l.revertOf].title}" after it was reported broken` }] : []),
    ...laneRows(l.title, l.events),
  ]);
  const name = (i) => batch.lanes[i]?.title ?? `item ${i + 1}`;
  for (const w of batch.warnings ?? []) rows.push({ item: w.runs.map(name).join(' and '), seconds: 0, actor: 'Factory', action: `early warning: ${w.reason || 'the plans overlap'}` });
  for (const c of batch.conflicts ?? []) {
    rows.push({ item: c.runs.map(name).join(' and '), seconds: 0, actor: 'Factory', action: `conflict found in ${c.files.join(', ') || 'shared code'}; now ${c.status}${c.keep ? ` (${c.keep})` : ''}` });
  }
  return rows;
}

const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
export const auditCsv = (rows) => ['item,seconds,actor,action', ...rows.map((r) => [r.item, r.seconds, r.actor, r.action].map(cell).join(','))].join('\n');

export const auditBundle = (batch, policy, now = new Date()) => ({
  format: 'software-factory-audit',
  version: 1,
  savedAt: now.toISOString(),
  rules: describePolicy(policy),
  entries: auditEntries(batch),
});
