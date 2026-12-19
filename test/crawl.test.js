import test from 'node:test';
import assert from 'node:assert/strict';
import { crawl, fetchPage, isPrivateAddress, robotsRules, checkSiteUrl, CrawlError } from '../src/crawl.js';
import { exampleSite } from './helpers.js';

test('knows private addresses', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111']) assert.ok(!isPrivateAddress(ip), ip);
});

test('reads robots.txt rules for everyone', () => {
  assert.deepEqual(robotsRules('User-agent: Googlebot\nDisallow: /g\n\nUser-agent: *\nDisallow: /private\nDisallow:\n# note\nAllow: /x'), ['/private']);
  assert.deepEqual(robotsRules('User-agent: a\nUser-agent: *\nDisallow: /both'), ['/both']);
});

test('checks website addresses', () => {
  assert.equal(checkSiteUrl('kemp.example').href, 'https://kemp.example/');
  assert.throws(() => checkSiteUrl('ftp://x.example'), CrawlError);
  assert.throws(() => checkSiteUrl('https://user:pw@x.example'), CrawlError);
  assert.throws(() => checkSiteUrl('https://x.example:8080'), CrawlError);
});

test('won\'t fetch private addresses', async () => {
  const site = await exampleSite();
  try {
    await assert.rejects(fetchPage(`${site.url}/`), /private address/);
    await assert.rejects(fetchPage('http://localhost:1/'), /private address/);
    const ok = await fetchPage(`${site.url}/`, { allowPrivate: true });
    assert.equal(ok.status, 200);
  } finally { await site.close(); }
});

test('reads a site: follows its links and sitemap, skips robots.txt rules and other sites', async () => {
  const site = await exampleSite();
  const pages = [];
  try {
    // checkSiteUrl refuses ports, so call with a fetcher that maps the bare host to the test server.
    const fetcher = (url, o) => fetchPage(url.replace('http://kemp.test', site.url).replace('https://kemp.test', site.url), o).then((r) => ({ ...r, url: r.url.replace(site.url, 'https://kemp.test'), body: r.body.replaceAll(site.url, 'https://kemp.test') }));
    const out = await crawl('https://kemp.test', { allowPrivate: true, fetcher, delayMs: 0, onPage: (p) => pages.push(p) });
    const urls = pages.map((p) => p.url).sort();
    assert.deepEqual(urls, ['https://kemp.test/', 'https://kemp.test/emergency', 'https://kemp.test/pricing']);
    assert.equal(out.pages, 3);
    assert.ok(pages.some((p) => p.title === 'Emergency callouts' && /Sundays/.test(p.text)));
    assert.ok(!pages.some((p) => /Secret/.test(p.text)));
  } finally { await site.close(); }
});

test('stops at the page limit', async () => {
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/p${i}`, `<p>Page ${i} has enough words on it to count as a real page.</p>${i < 19 ? `<a href="/p${i + 1}">next</a>` : ''}`]));
  const site = await exampleSite({ '/': '<p>Start page with enough words to count as a page.</p><a href="/p0">p0</a>', ...many });
  try {
    const fetcher = (url, o) => fetchPage(url.replace('https://kemp.test', site.url), o).then((r) => ({ ...r, url: r.url.replace(site.url, 'https://kemp.test'), body: r.body.replaceAll(site.url, 'https://kemp.test') }));
    const out = await crawl('https://kemp.test', { allowPrivate: true, fetcher, delayMs: 0, maxPages: 5 });
    assert.equal(out.pages, 5);
  } finally { await site.close(); }
});
