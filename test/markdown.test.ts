import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citedNumbers, renderMarkdown } from '../public/markdown.js';

const sources = new Map([
  [1, { url: 'https://neon.com/pricing', title: 'Neon pricing' }],
  [2, { url: 'https://supabase.com/pricing', title: 'Supabase "Pro"' }],
]);

test('citations become links to the numbered source', () => {
  const html = renderMarkdown('Neon has a free tier [1]. Both do [1, 2].', sources);
  assert.match(html, /<a class="cite" href="https:\/\/neon\.com\/pricing"[^>]*>1<\/a>/);
  assert.equal((html.match(/class="cite"/g) ?? []).length, 3);
});

test('an unknown citation number stays as plain text', () => {
  assert.equal(renderMarkdown('See [7].', sources), '<p>See [7].</p>');
});

test('HTML in model output is escaped, never executed', () => {
  const html = renderMarkdown('<script>alert(1)</script> and <img src=x onerror=alert(1)>', sources);
  assert.doesNotMatch(html, /<script|<img/);
  assert.match(html, /&lt;script&gt;/);
});

test('only http(s) links are turned into links', () => {
  assert.match(renderMarkdown('[docs](https://example.com/a)'), /<a href="https:\/\/example\.com\/a"/);
  assert.doesNotMatch(renderMarkdown('[x](javascript:alert(1))'), /<a /);
});

test('a source title cannot break out of its attribute', () => {
  const html = renderMarkdown('Pro is $25 [2].', sources);
  assert.match(html, /title="Supabase &quot;Pro&quot;"/);
});

test('lists, headings, bold, code and tables', () => {
  const html = renderMarkdown(
    ['## Verdict', '', '- **Neon**: unchanged', '- `Supabase`: changed', '', '| Tool | Price |', '| --- | --- |', '| Neon | $0 [1] |'].join('\n'),
    sources,
  );
  assert.match(html, /<h4>Verdict<\/h4>/);
  assert.match(html, /<ul><li><strong>Neon<\/strong>: unchanged<\/li><li><code>Supabase<\/code>: changed<\/li><\/ul>/);
  assert.match(html, /<table><thead><tr><th>Tool<\/th><th>Price<\/th><\/tr><\/thead>/);
  assert.match(html, /<td>\$0 <a class="cite"/);
});

test('an unfinished code block still renders while streaming', () => {
  assert.equal(renderMarkdown('```js\nconst a = 1;'), '<pre><code>const a = 1;</code></pre>');
});

test('citedNumbers lists each cited source once, in order', () => {
  assert.deepEqual(citedNumbers('A [2]. B [1, 2]. C [3].'), [2, 1, 3]);
});
