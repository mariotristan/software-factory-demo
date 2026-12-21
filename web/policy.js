// The factory's rules. The server reads them from factory.config.json; the page explains them in plain language.

export const DEFAULT_POLICY = Object.freeze({ maxFixes: 2, securityBlocksOn: 'high', approvals: 1, maxParallel: 4 });

const times = (n) => `${n} ${n === 1 ? 'time' : 'times'}`;

// One plain sentence per rule. Anything missing or odd falls back to the default.
export function describePolicy(policy) {
  const p = { ...DEFAULT_POLICY, ...(policy && typeof policy === 'object' ? policy : {}) };
  const fixes = Number.isInteger(p.maxFixes) && p.maxFixes >= 0 ? p.maxFixes : DEFAULT_POLICY.maxFixes;
  const parallel = Number.isInteger(p.maxParallel) && p.maxParallel >= 1 ? p.maxParallel : DEFAULT_POLICY.maxParallel;
  const approvals = [1, 2, 'auto'].includes(p.approvals) ? p.approvals : DEFAULT_POLICY.approvals;
  const medium = p.securityBlocksOn === 'medium';
  return [
    fixes === 0
      ? 'When the tests fail, the coding agent does not fix its own work. The item stops.'
      : `When the tests fail, the coding agent may fix its own work up to ${times(fixes)} before the item stops.`,
    medium
      ? 'The security reviewer stops an item for any medium or serious finding.'
      : 'The security reviewer stops an item for a serious finding, and sends a medium finding back to the coder once.',
    approvals === 'auto'
      ? 'An item with all checks passed and no findings ships automatically. Anything else waits for a person.'
      : approvals === 2
        ? 'Nothing ships until two separate approvals are given. One rejection stops the item.'
        : 'Nothing ships until one person approves it.',
    parallel === 1 ? 'The factory works on one item at a time.' : `The factory works on up to ${parallel} items at the same time.`,
  ];
}
