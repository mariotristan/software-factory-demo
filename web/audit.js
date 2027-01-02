import { changedFiles } from './summary.js';
import { describePolicy } from './policy.js';
import { describeRules } from './rules.js';
import { t } from './i18n.js';
import { gateAuditRow, policySentences } from './gates.js';
import { usageOfEvents, formatUsd } from './metrics.js';

const agent = (stage) => (['requirement', 'planner', 'coder', 'tester', 'security', 'deployer'].includes(stage) ? t(`agent.long.${stage}`) : t('agent.factory'));
const OUTCOMES = { deployed: 1, merged: 1, rejected: 1, failed: 1, stopped: 1 };
const CONFLICT_STATUS = { open: 1, merging: 1, resolved: 1, merged: 1 };
const secs = (ms) => Math.round(ms / 100) / 10;

function laneRows(title, events) {
  const rows = [];
  const add = (e, actor, action) => rows.push({ item: title, seconds: secs(e.at), actor, action });
  for (const e of events) {
    if (e.type === 'stage') {
      if (e.status === 'running') add(e, agent(e.stage), t('audit.started'));
      else if (e.status === 'failed') add(e, agent(e.stage), t('audit.reportedFailures'));
    } else if (e.type === 'output') {
      if (e.kind === 'diff') {
        const files = changedFiles(e.content);
        add(e, agent(e.stage), files.length ? t('audit.changedFiles', { files: files.join(', ') }) : t('audit.changedCode'));
      } else if (e.kind === 'tests') add(e, agent(e.stage), String(e.content));
      else if (e.kind === 'deploy') add(e, agent(e.stage), String(e.content));
      else if (e.kind === 'findings') {
        const list = String(e.content).split('\n').map((l) => l.replace(/^[-*\s]+/, '').trim()).filter((l) => /^(high|medium|low):/i.test(l));
        const high = list.filter((l) => /^high:/i.test(l)).length;
        add(e, agent(e.stage), list.length ? `${t(list.length === 1 ? 'audit.findings.one' : 'audit.findings.other', { count: list.length })}${high ? t('audit.findings.high', { high }) : ''}` : t('audit.findings.none'));
      }
    } else if (e.type === 'gate') {
      const row = gateAuditRow(e, formatUsd, { agentFactory: t('agent.factory'), agentPerson: t('agent.person') });
      if (row) add(e, row.actor, row.action);
      else if (e.status === 'merged') add(e, t('agent.factory'), t('audit.gateMerged'));
    } else if (e.type === 'policy') {
      if (e.status === 'passed') add(e, t('agent.factory'), t('audit.policy.passed', { count: e.rules ?? 0 }));
      else if (e.status === 'violated') add(e, t('agent.factory'), t('audit.policy.violated', { details: policySentences({ violations: e.violations }, 20).join(' ') }));
    } else if (e.type === 'clarify') {
      if (e.status === 'asking') add(e, t('agent.clarifier'), t(e.questions.length === 1 ? 'audit.asked.one' : 'audit.asked.other', { count: e.questions.length, questions: e.questions.join(' ') }));
      else if (e.status === 'answered') add(e, t('agent.person'), t('audit.answered', { answers: (e.answers ?? []).map((a) => `${a.question} ${a.answer || t('audit.noAnswer')}`).join(' | ') }));
      else if (e.status === 'skipped') add(e, t('agent.person'), t('audit.skipped'));
    } else if (e.type === 'error') add(e, t('agent.factory'), t('audit.error', { message: e.message }));
    else if (e.type === 'end') add(e, t('agent.factory'), t('audit.ended', { outcome: e.outcome in OUTCOMES ? t(`audit.outcome.${e.outcome}`) : e.outcome }));
  }
  const use = usageOfEvents(events);
  if (use) { // one line of model use per item: tokens, and "local" instead of a dollar amount for local calls
    const cost = use.local === 'only' ? t('cost.local') : use.priceUnknown ? t('cost.priceUnknown') : use.local === 'some' ? t('cost.hostedPlusLocal', { cost: formatUsd(use.cost) }) : formatUsd(use.cost);
    rows.push({ item: title, seconds: secs(events.at(-1)?.at ?? 0), actor: t('agent.factory'), action: t('audit.usage', { tokens: use.tokens.toLocaleString(), cost }) });
  }
  return rows;
}

// Every recorded action in a batch as plain rows: item, seconds since that item started, who, what.
export function auditEntries(batch) {
  const rows = (batch.lanes ?? []).flatMap((l) => [
    ...(l.revertOf !== undefined && batch.lanes[l.revertOf] ? [{ item: l.title, seconds: 0, actor: t('agent.factory'), action: t('audit.revertOpened', { title: batch.lanes[l.revertOf].title }) }] : []),
    ...laneRows(l.title, l.events),
  ]);
  const name = (i) => batch.lanes[i]?.title ?? t('audit.itemN', { n: i + 1 });
  for (const w of batch.warnings ?? []) rows.push({ item: w.runs.map(name).join(t('audit.and')), seconds: 0, actor: t('agent.factory'), action: t('audit.earlyWarning', { reason: w.reason || t('audit.plansOverlap') }) });
  for (const c of batch.conflicts ?? []) {
    rows.push({ item: c.runs.map(name).join(t('audit.and')), seconds: 0, actor: t('agent.factory'), action: t('audit.conflictFound', { files: c.files.join(', ') || t('audit.sharedCode'), status: c.status in CONFLICT_STATUS ? t(`audit.conflictStatus.${c.status}`) : c.status, keep: c.keep ? ` (${c.keep in CONFLICT_STATUS ? t(`audit.conflictStatus.${c.keep}`) : c.keep})` : '' }) });
  }
  return rows;
}

const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
export const auditCsv = (rows) => ['item,seconds,actor,action', ...rows.map((r) => [r.item, r.seconds, r.actor, r.action].map(cell).join(','))].join('\n');

export const auditBundle = (batch, policy, now = new Date(), rules = []) => ({
  format: 'software-factory-audit',
  version: 1,
  savedAt: now.toISOString(),
  rules: [...describePolicy(policy), ...describeRules(rules)],
  entries: auditEntries(batch),
});
