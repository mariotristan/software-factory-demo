// Typed gates. A gate is a moment where the factory stops and waits for a person. Every gate event carries a
// `kind`; a gate event without one is an approval (every recording made before kinds existed).
//
// To add a kind (policy, roles, ...): add its name to GATE_KINDS, add the texts gate.<kind>.<part> for every part in
// GATE_PARTS and DECISION_PARTS to both i18n files, and emit `{type: 'gate', kind, status, ...}` from the server.
// A test fails until every part exists in both languages. State, status badge, board, queue, audit, scrubber,
// narrator and alerts all read the kind from here, so none of them needs a new code path.
import { t } from './i18n.js';
import { violationSentence } from './rules.js';

export const GATE_KINDS = ['approval', 'budget', 'policy'];
export const DEFAULT_KIND = 'approval';

// Texts every kind has. The approval kind keeps the wording the page has always used.
export const GATE_PARTS = ['status', 'say', 'notifyTitle', 'notifyBody', 'auditWaiting', 'auditApproved', 'auditRejected', 'scrubWaiting', 'scrubApproved', 'scrubRejected'];
// Texts for the two buttons of a kind that is not an approval (the approval kind has its own Approve and Reject).
export const DECISION_PARTS = ['yes', 'no', 'yesLabel', 'noLabel'];

const APPROVAL_KEYS = {
  status: 'status.needsYou', say: 'say.needsApproval', notifyTitle: 'alerts.approval.title', notifyBody: 'alerts.approval.body',
  auditWaiting: 'audit.waiting', auditApproved: 'audit.approved', auditRejected: 'audit.rejected',
  scrubWaiting: 'scrub.gate.waiting', scrubApproved: 'scrub.gate.approved', scrubRejected: 'scrub.gate.rejected',
};

export const gateKindOf = (e) => (GATE_KINDS.includes(e?.kind) ? e.kind : DEFAULT_KIND);

export const gateKey = (kind, part) => (kind === DEFAULT_KIND && APPROVAL_KEYS[part] ? APPROVAL_KEYS[part] : `gate.${GATE_KINDS.includes(kind) ? kind : DEFAULT_KIND}.${part}`);
export const gateText = (kind, part, params) => t(gateKey(kind, part), params);

// One short sentence for a budget gate's numbers. `usd` formats an amount (formatUsd from metrics.js).
export function budgetSentence(b, usd) {
  const left = Number.isFinite(b?.estimateLeft) ? t('gate.budget.left', { left: usd(b.estimateLeft) }) : t('gate.budget.leftUnknown');
  return t(b?.scope === 'run' ? 'gate.budget.detail.run' : 'gate.budget.detail.request', { spent: usd(b?.spent ?? 0), cap: usd(b?.cap ?? 0), left });
}

// The rules a policy gate stopped at, one sentence each (which rule, what, where). Capped so a long list stays readable.
export function policySentences(info, max = 5) {
  const list = Array.isArray(info?.violations) ? info.violations : [];
  const shown = list.slice(0, max).map(violationSentence);
  return list.length > max ? [...shown, t('gate.policy.more', { count: list.length - max })] : shown;
}

// The actor and action a gate event adds to the audit trail, or null when it adds nothing.
export function gateAuditRow(e, usd, { agentFactory, agentPerson }) {
  const kind = gateKindOf(e);
  if (e.status === 'waiting') {
    const detail = kind === 'budget' ? ` ${budgetSentence(e.budget, usd)}` : e.approvals ? t('audit.approvalOf', { have: e.approvals.have + 1, need: e.approvals.need }) : '';
    return { actor: agentFactory, action: `${gateText(kind, 'auditWaiting')}${detail}` };
  }
  if (e.status === 'approved') {
    const raised = kind === 'budget' && e.decision === 'raise' && Number.isFinite(e.budget?.cap);
    return { actor: agentPerson, action: raised ? t('gate.budget.auditRaised', { cap: usd(e.budget.cap) }) : gateText(kind, 'auditApproved') };
  }
  if (e.status === 'rejected') return { actor: agentPerson, action: gateText(kind, 'auditRejected') };
  return null;
}
