import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDiff, highlightJs, diffHtml } from '../diff.js';

const changed = '--- src/orders.js\n+++ src/orders.js\n-  const a = 1;\n+  const a = 2;\n+  const b = 3;';
const created = '+++ test/new.test.js\n+import { test } from "node:test";\n+\n+test("x", () => {});';

test('parseDiff reads files, added and removed lines, and numbers lines of new files', () => {
  const [f] = parseDiff(changed);
  assert.equal(f.path, 'src/orders.js');
  assert.equal(f.isNew, false);
  assert.deepEqual(f.lines.map((l) => l.kind), ['del', 'add', 'add']);
  assert.equal(f.lines[0].text, '  const a = 1;');
  const [n] = parseDiff(created);
  assert.equal(n.isNew, true);
  assert.deepEqual(n.lines.map((l) => l.no), [1, 2, 3]);
  assert.equal(n.lines[1].text, '', 'an empty added line stays an added line');
});

test('parseDiff splits several files and survives partial or odd input', () => {
  const files = parseDiff(`${changed}\n\n${created}`);
  assert.deepEqual(files.map((f) => f.path), ['src/orders.js', 'test/new.test.js']);
  assert.deepEqual(parseDiff(''), []);
  assert.deepEqual(parseDiff('+++ src/a.js\n+par').map((f) => f.lines.length), [1], 'a half-typed diff still parses');
  assert.doesNotThrow(() => parseDiff('no header at all\n+x'));
  assert.equal(parseDiff('+x\n-y')[0].path, '');
});

test('an added line that looks like a file header is still just a line', () => {
  const [f] = parseDiff('+++ src/a.js\n+++ not a header\n+ok');
  assert.equal(f.lines.length, 2);
  assert.equal(f.lines[0].text, '++ not a header');
});

test('highlightJs wraps keywords, strings, numbers and comments, and escapes everything else', () => {
  const h = highlightJs('const x = "a<b" + 42; // note <b>');
  assert.match(h, /<span class="tk-kw">const<\/span>/);
  assert.match(h, /<span class="tk-str">&quot;a&lt;b&quot;<\/span>/);
  assert.match(h, /<span class="tk-num">42<\/span>/);
  assert.match(h, /<span class="tk-com">\/\/ note &lt;b&gt;<\/span>/);
  assert.doesNotMatch(h, /<b>/);
  assert.equal(highlightJs(''), '');
});

test('diffHtml renders each file with a header, line gutters and screen reader labels, and never injects markup', () => {
  const html = diffHtml(`${changed}\n\n+++ src/evil.js\n+<img src=x onerror=alert(1)>`);
  assert.match(html, /class="diff-file"/);
  assert.match(html, /src\/orders\.js/);
  assert.match(html, /class="dl add"/);
  assert.match(html, /class="dl del"/);
  assert.match(html, /<span class="sr-only">added: <\/span>/);
  assert.match(html, /<span class="sr-only">removed: <\/span>/);
  assert.match(html, /new file/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('diffHtml can show a bare snippet (no header) as one highlighted block', () => {
  const html = diffHtml('const shipping = 10;', { snippet: true });
  assert.match(html, /tk-kw/);
  assert.doesNotMatch(html, /diff-file/);
});
