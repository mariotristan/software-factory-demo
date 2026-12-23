import { t } from './i18n.js';

// The factory's rules. The server reads them from factory.config.json; the page explains them in plain language.

export const DEFAULT_POLICY = Object.freeze({ maxFixes: 2, securityBlocksOn: 'high', approvals: 1, maxParallel: 4 });

// One plain sentence per rule. Anything missing or odd falls back to the default.
export function describePolicy(policy) {
  const p = { ...DEFAULT_POLICY, ...(policy && typeof policy === 'object' ? policy : {}) };
  const fixes = Number.isInteger(p.maxFixes) && p.maxFixes >= 0 ? p.maxFixes : DEFAULT_POLICY.maxFixes;
  const parallel = Number.isInteger(p.maxParallel) && p.maxParallel >= 1 ? p.maxParallel : DEFAULT_POLICY.maxParallel;
  const approvals = [1, 2, 'auto'].includes(p.approvals) ? p.approvals : DEFAULT_POLICY.approvals;
  const medium = p.securityBlocksOn === 'medium';
  return [
    fixes === 0 ? t('policy.fixes.zero') : fixes === 1 ? t('policy.fixes.one') : t('policy.fixes.other', { count: fixes }),
    t(medium ? 'policy.security.medium' : 'policy.security.high'),
    t(approvals === 'auto' ? 'policy.approvals.auto' : approvals === 2 ? 'policy.approvals.two' : 'policy.approvals.one'),
    parallel === 1 ? t('policy.parallel.one') : t('policy.parallel.other', { count: parallel }),
  ];
}
