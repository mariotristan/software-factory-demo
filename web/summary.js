import { STAGE_IDS, laneActiveMs } from './state.js';
import { t } from './i18n.js';

const SHIPPED = new Set(['deployed', 'merged']);

// File paths named by the "+++ path" headers of a diff, once each, in order.
export function changedFiles(diffText) {
  if (typeof diffText !== 'string') return [];
  const paths = [...diffText.matchAll(/^\+\+\+ (.+)$/gm)].map((m) => m[1].trim());
  return [...new Set(paths)];
}

const lastOutput = (state, stage, kind) => [...(state.stages[stage]?.outputs ?? [])].reverse().find((o) => o.kind === kind);
const firstFinding = (text) => (text ?? '').split('\n').map((l) => l.replace(/^[-*\s]+/, '').trim()).find(Boolean) ?? '';

// The pull request an item opened, but only if it really is a GitHub pull request address.
const PR_URL = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+(?![\w/])/;
function pullRequestLink(text) {
  const url = PR_URL.exec(String(text ?? ''))?.[0];
  return url ?? null;
}

function reasonFor(state) {
  if (state.outcome === 'rejected') return t('summary.rejected');
  if (state.outcome === 'stopped') return t('summary.stopped');
  if (state.outcome === 'failed') {
    const stage = STAGE_IDS.find((id) => state.stages[id].status === 'failed');
    const detail = stage === 'security' ? firstFinding(lastOutput(state, 'security', 'findings')?.content)
      : stage === 'tester' ? (state.stages.tester.logs.at(-1) ?? '') : '';
    const where = stage ? t('summary.stoppedAt', { stage: t(`status.stageName.${stage}`) }) : t('summary.stoppedPlain');
    return `${where}${detail ? `: ${detail}` : '.'}`.replace(/\.?$/, '.');
  }
  return '';
}

// Rolled-back items: the item, its revert, and how long the revert took (null until it has shipped).
export function rollbackRows(batch) {
  const lanes = batch.lanes ?? [];
  return lanes.filter((l) => l.revertOf !== undefined && lanes[l.revertOf]).map((l) => {
    const restored = l.state.outcome === 'deployed';
    return { item: lanes[l.revertOf].title, revert: l.title, seconds: restored ? Math.round(laneActiveMs(l.events) / 1000) : null, restored };
  });
}

// One view of a whole batch: what shipped, which files changed (and which were touched twice), why anything stopped.
export function shippedSummary(batch) {
  const lanes = batch.lanes ?? [];
  const items = lanes.map((l) => ({
    title: l.title,
    outcome: l.state.outcome ?? null,
    reason: reasonFor(l.state),
    files: changedFiles(lastOutput(l.state, 'coder', 'diff')?.content),
    link: pullRequestLink(lastOutput(l.state, 'deployer', 'deploy')?.content),
  }));
  const byFile = new Map();
  for (const it of items) {
    if (!SHIPPED.has(it.outcome)) continue;
    for (const f of it.files) byFile.set(f, [...(byFile.get(f) ?? []), it.title]);
  }
  const files = [...byFile].map(([path, names]) => ({ path, items: names, shared: names.length > 1 }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const total = lanes.length;
  const finished = items.filter((i) => i.outcome).length;
  const shipped = items.filter((i) => SHIPPED.has(i.outcome)).length;
  let headline;
  if (!total) headline = t('summary.empty');
  else if (finished < total) headline = t('summary.progress', { finished, total });
  else headline = total - shipped ? t('summary.resultStopped', { shipped, total, stopped: total - shipped }) : t('summary.result', { shipped, total });
  return { total, finished, shipped, headline, items, files };
}
