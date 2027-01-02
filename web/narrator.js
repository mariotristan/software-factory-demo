// The narrator: one plain sentence for each moment that matters, saying what is happening and why it matters.
// The sentences live in i18n/*.json (keys narrator.<moment>) so they can be edited or translated.
// These functions are pure (tested).
import { MESSAGES, getLang } from './i18n.js';
import { gateKindOf } from './gates.js';

// Every narrator sentence in the current language, by moment (for example "coder:running").
export function narratorLines(lang = getLang()) {
  return Object.fromEntries(Object.keys(MESSAGES.en).filter((k) => k.startsWith('narrator.'))
    .map((k) => [k.slice('narrator.'.length), MESSAGES[lang]?.[k] ?? MESSAGES.en[k]]));
}

export function narratorKey(e) {
  if (!e || typeof e !== 'object') return null;
  switch (e.type) {
    case 'stage': return e.status === 'running' || e.status === 'failed' ? `${e.stage}:${e.status}` : null;
    case 'gate': return ['waiting', 'approved', 'rejected'].includes(e.status) ? `${gateKindOf(e) === 'approval' ? 'gate' : `gate-${gateKindOf(e)}`}:${e.status}` : null; // a kind other than approval has its own lines
    case 'clarify': return e.status === 'asking' ? 'clarify:asking' : null;
    case 'conflict': return e.status === 'found' ? 'conflict:found' : null;
    case 'end': return typeof e.outcome === 'string' ? `end:${e.outcome}` : null;
    default: return null;
  }
}

// `state` is the lane's state before this event (to tell a first coding pass from a fix). Returns a sentence or null.
export function narrationFor(e, { lines = narratorLines(), state, title }) {
  let key = narratorKey(e);
  if (!key) return null;
  if (key === 'coder:running' && state?.stages?.tester?.status === 'failed') key = 'coder:fixing';
  if (key === 'coder:running' && state?.stages?.security?.status === 'failed') key = 'coder:fixing';
  const line = lines?.[key];
  if (!line) return null;
  return key === 'conflict:found' ? line : `${title}: ${line}`;
}
