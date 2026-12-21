const SNIPPET_MAX = 600;

// The part of a file a lane changed, in the original file's line numbers: everything between the
// common first lines and the common last lines. A new file counts as changed from top to bottom.
function region(original, next) {
  if (original == null) return { start: 0, end: Infinity, text: next };
  const o = original.split('\n');
  const n = next.split('\n');
  let p = 0;
  while (p < o.length && p < n.length && o[p] === n[p]) p++;
  let s = 0;
  while (s < o.length - p && s < n.length - p && o[o.length - 1 - s] === n[n.length - 1 - s]) s++;
  return { start: p, end: o.length - s, text: n.slice(p, n.length - s).join('\n') };
}

// lanes: [{ run, changes: { [path]: content }, originals?: { [path]: text | null } }] for the lanes
// waiting at the approval gate. Two lanes conflict when both changed overlapping lines of a file and
// ended up with different content. Edits to different parts of one file merge cleanly, so they do not.
export function findConflicts(lanes) {
  const sorted = [...lanes].sort((a, b) => a.run - b.run);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i];
      const b = sorted[j];
      const hits = [];
      for (const p of Object.keys(a.changes).sort()) {
        if (!(p in b.changes) || a.changes[p] === b.changes[p]) continue;
        const ra = region(a.originals?.[p], a.changes[p]);
        const rb = region(b.originals?.[p], b.changes[p]);
        if (ra.start <= rb.end && rb.start <= ra.end) hits.push({ p, ra, rb });
      }
      if (!hits.length) continue;
      const clip = (t) => t.slice(0, SNIPPET_MAX);
      out.push({
        runs: [a.run, b.run],
        files: hits.map((h) => h.p),
        details: [{ run: a.run, snippet: clip(hits[0].ra.text) }, { run: b.run, snippet: clip(hits[0].rb.text) }],
      });
    }
  }
  return out;
}
