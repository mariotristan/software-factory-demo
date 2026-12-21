// Reveal `text` progressively. cps <= 0 or Infinity means "no animation": show everything.
export function typedSlice(text, elapsedMs, cps) {
  if (!(cps > 0) || cps === Infinity) return text;
  if (elapsedMs <= 0) return '';
  return text.slice(0, Math.min(text.length, Math.floor((elapsedMs * cps) / 1000)));
}

export function parseTestSummary(content) {
  const m = /(\d+) passed, (\d+) failed/.exec(content);
  return m ? { passed: Number(m[1]), failed: Number(m[2]) } : null;
}

export function progressFraction(statuses) {
  if (!statuses.length) return 0;
  return statuses.filter((s) => s === 'done').length / statuses.length;
}
