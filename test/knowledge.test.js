import test from 'node:test';
import assert from 'node:assert/strict';
import { readHtml, chunk, Index, contextFor, words, decodeEntities } from '../src/knowledge.js';

test('reads the text of a page and leaves out menus, scripts and footers', () => {
  const page = readHtml('<html><head><title>Kemp &amp; Sons</title><script>var x = 1</script></head><body><nav><a href="/a">Menu item</a></nav><p>We fix leaks.</p><footer>Footer text</footer><a href="b">B</a></body></html>', 'https://kemp.example/dir/');
  assert.equal(page.title, 'Kemp & Sons');
  assert.match(page.text, /We fix leaks/);
  assert.doesNotMatch(page.text, /Menu item|Footer text|var x/);
  assert.deepEqual(page.links, ['https://kemp.example/a', 'https://kemp.example/dir/b']);
});

test('decodes entities', () => {
  assert.equal(decodeEntities('&pound;80 &#8212; it&#x27;s &unknown;'), "£80 — it's &unknown;");
});

test('splits long text into passages of about the asked size', () => {
  const text = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} talks about something useful.`).join(' ');
  const parts = chunk(`${text}\n\nShort paragraph.`, 300);
  assert.ok(parts.length > 4);
  assert.ok(parts.every((p) => p.length <= 300));
  assert.equal(parts.at(-1), 'Short paragraph.');
});

test('finds the passage that answers a question', () => {
  const idx = new Index([
    { title: 'Emergency', text: 'We take emergency callouts every day, including Sundays.' },
    { title: 'Prices', text: 'Boiler servicing is £80.' },
    { title: 'About', text: 'A family business since 1998.' },
  ]);
  assert.equal(idx.search('Do you do emergency callouts on Sundays?')[0].title, 'Emergency');
  assert.equal(idx.search('How much is a boiler service?')[0].title, 'Prices');
  assert.deepEqual(idx.search('quantum physics'), []);
  assert.deepEqual(words('The Callouts'), ['callout']);
});

test('keeps context within a budget', () => {
  const idx = new Index(Array.from({ length: 10 }, (_, i) => ({ title: `P${i}`, text: `boiler ${'x'.repeat(900)}` })));
  const ctx = contextFor(idx, 'boiler', { budget: 2000 });
  assert.equal(ctx.length, 2);
});
