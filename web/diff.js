// Turns the pipeline's diff text into readable, highlighted HTML. No libraries; everything is escaped.
//
// Format: each file starts with "+++ path" (new file) or "--- path" then "+++ path" (changed file), followed by
// "+added" and "-removed" lines. Files are separated by an empty line. An empty added line is "+", so an empty
// line only ever means "next file".

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function parseDiff(text) {
  const files = [];
  let cur = null;
  let blockStart = true;
  const lines = String(text ?? '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l === '') { blockStart = true; cur = null; continue; }
    if (blockStart && l.startsWith('--- ') && (lines[i + 1] ?? '').startsWith('+++ ')) {
      cur = { path: lines[i + 1].slice(4), isNew: false, lines: [] };
      files.push(cur);
      i++;
      blockStart = false;
      continue;
    }
    if (blockStart && l.startsWith('+++ ')) {
      cur = { path: l.slice(4), isNew: true, lines: [] };
      files.push(cur);
      blockStart = false;
      continue;
    }
    blockStart = false;
    if (!cur) { cur = { path: '', isNew: false, lines: [] }; files.push(cur); }
    const kind = l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'ctx';
    cur.lines.push({ kind, text: kind === 'ctx' ? l : l.slice(1) });
  }
  for (const f of files) if (f.isNew) f.lines.forEach((ln, k) => { ln.no = k + 1; });
  return files;
}

const TOKEN = /(\/\/.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(const|let|var|function|return|if|else|for|while|import|export|from|default|async|await|new|class|throw|try|catch|of|in|typeof|true|false|null|undefined)\b|\b(\d+(?:\.\d+)?)\b/g;

// Light JavaScript highlighting for one line (or a snippet). Output is safe to insert as HTML.
export function highlightJs(src) {
  const text = String(src ?? '');
  let out = '';
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    out += esc(text.slice(last, m.index));
    const cls = m[1] ? 'com' : m[2] ? 'str' : m[3] ? 'kw' : 'num';
    out += `<span class="tk-${cls}">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}

const LABEL = { add: 'added: ', del: 'removed: ', ctx: '' };
const GUTTER = { add: '+', del: '-', ctx: ' ' };

export function diffHtml(text, { snippet = false } = {}) {
  if (snippet) return `<pre class="code" tabindex="0" aria-label="Code">${highlightJs(text)}</pre>`;
  return parseDiff(text).map((f) => {
    const head = f.path ? `<figcaption><code>${esc(f.path)}</code>${f.isNew ? ' <span class="badge">new file</span>' : ''}</figcaption>` : '';
    const body = f.lines.map((l) => `<div class="dl ${l.kind}">${l.no ? `<span class="no" aria-hidden="true">${l.no}</span>` : ''}<span class="gut" aria-hidden="true">${GUTTER[l.kind]}</span>${LABEL[l.kind] ? `<span class="sr-only">${LABEL[l.kind]}</span>` : ''}<code>${highlightJs(l.text) || ' '}</code></div>`).join('');
    return `<figure class="diff-file">${head}<div class="diff-body" tabindex="0" role="group" aria-label="${f.path ? `Changes in ${esc(f.path)}` : 'Changes'}">${body}</div></figure>`;
  }).join('');
}
