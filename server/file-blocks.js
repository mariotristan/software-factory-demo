// The file-block reply format: each file is written as plain text between two marker lines, so code needs no
// JSON escaping (a lost backslash in a JSON string is a common way for small models to break a regex).
//
//   === FILE: src/orders.js ===
//   <the complete file, as plain code>
//   === END FILE ===
//
// Only marker lines count: a marker must be alone on its line. A block ends at the LAST end marker before the next
// file header (or the end of the reply), so code that itself contains the end marker line is kept whole. Text outside
// blocks (greetings, explanations) is ignored. The parser only reads; the same path checks as for the JSON format
// (assertSafePath in the pipeline, the writable paths of the project) are applied to the result by the caller.

const HEADER = /^=== FILE: (.+?) ===\s*$/;
const END = /^=== END FILE ===\s*$/;

// Removes one markdown fence around the whole content (models often add one), and only then. Backticks inside the
// code are left alone.
function unfence(lines) {
  if (lines.length >= 2 && /^```[\w+-]*\s*$/.test(lines[0]) && /^```\s*$/.test(lines.at(-1))) return lines.slice(1, -1);
  return lines;
}

// Returns [{path, content}]. Throws an Error whose `detail` says what was wrong: no blocks, a block with no end
// marker (a cut-off reply), an empty path, or an empty file.
export function parseFileBlocks(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const files = [];
  let i = 0;
  while (i < lines.length) {
    const header = HEADER.exec(lines[i]);
    if (!header) { i++; continue; }
    const filePath = header[1].trim();
    let next = i + 1;
    while (next < lines.length && !HEADER.test(lines[next])) next++;
    let end = -1;
    for (let k = next - 1; k > i; k--) if (END.test(lines[k])) { end = k; break; }
    if (end === -1) throw Object.assign(new Error('file block parse error'), { detail: `the block for ${filePath || 'a file'} has no "=== END FILE ===" line (was the reply cut off?)` });
    if (!filePath) throw Object.assign(new Error('file block parse error'), { detail: 'a file block has no path' });
    const body = unfence(lines.slice(i + 1, end));
    if (!body.some((l) => l.trim())) throw Object.assign(new Error('file block parse error'), { detail: `the block for ${filePath} is empty` });
    files.push({ path: filePath, content: `${body.join('\n')}\n` });
    i = next;
  }
  if (!files.length) throw Object.assign(new Error('file block parse error'), { detail: 'no "=== FILE: path ===" blocks were found' });
  return files;
}
