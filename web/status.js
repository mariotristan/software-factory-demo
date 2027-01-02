import { t } from './i18n.js';
import { gateText } from './gates.js';

// The status shown at the top right of each work item: a short label and a tone that decides how it looks.
// Tones: attention (the factory is waiting for the person), active, good, bad, idle. Pure, tested.

export function laneStatus(state, stageIds) {
  const o = state.outcome;
  if (o === 'deployed') return { label: t('status.shipped'), tone: 'good' };
  if (o === 'merged') return { label: t('status.merged'), tone: 'good' };
  if (o === 'rejected' || o === 'stopped') return { label: t('status.stoppedByYou'), tone: 'bad' };
  if (o === 'failed') return { label: t('status.stopped'), tone: 'bad' };
  if (state.gate === 'waiting') return { label: gateText(state.gateKind ?? 'approval', 'status'), tone: 'attention' };
  if (state.clarify?.status === 'asking') return { label: t('status.question'), tone: 'attention' };
  const stage = stageIds.find((id) => state.stages[id].status === 'running');
  const testsFailed = state.stages.tester.status === 'failed';
  if (stage === 'coder' && testsFailed) return { label: t('status.fixing'), tone: 'active' };
  if (stage) return { label: t('status.stage', { stage: t(`status.stageName.${stage}`) }), tone: 'active' };
  return testsFailed ? { label: t('status.testsFailed'), tone: 'bad' } : { label: t('status.waiting'), tone: 'idle' };
}
