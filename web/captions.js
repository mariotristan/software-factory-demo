import { t } from './i18n.js';

// The text lives in i18n/*.json (stage.<id>.what and .why); these objects read it when asked, so they follow the language.
const info = (id) => ({ get what() { return t(`stage.${id}.what`); }, get why() { return t(`stage.${id}.why`); } });
export const STAGE_INFO = Object.fromEntries(['requirement', 'planner', 'coder', 'tester', 'security', 'deployer', 'fix', 'testFailed', 'securityFix'].map((id) => [id, info(id)]));

const failedRun = (outputs) => outputs.some((o) => o.kind === 'tests' && /[1-9]\d* failed/.test(o.content));

// The caption for a stage, taking the fix loop into account.
export function captionFor(stages, id) {
  if (id === 'coder' && failedRun(stages.tester?.outputs ?? [])) return STAGE_INFO.fix;
  if (id === 'tester' && failedRun(stages.tester?.outputs ?? [])) return STAGE_INFO.testFailed;
  if (id === 'security' && stages.security?.status === 'failed') return STAGE_INFO.securityFix;
  return STAGE_INFO[id];
}
