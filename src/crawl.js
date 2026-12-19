// Reads a client's website, one page at a time, the way a polite visitor would:
// only the client's own site, only pages robots.txt allows, a few pages at a time.
// It never fetches private or internal addresses, so nobody can point Understudy
// at your own network.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { readHtml } from './knowledge.js';

export class CrawlError extends Error {}

const AGENT = 'Understudy/1.0 (website assistant; reads public pages only)';
const MAX_BYTES = 2 * 1024 * 1024;
const SKIP = /\.(jpe?g|png|gif|webp|avif|svg|ico|css|js|mjs|json|xml|zip|gz|mp4|webm|mp3|wav|woff2?|ttf|eot|exe|dmg|docx?|xlsx?|pptx?)$/i;

/** True for addresses on a private, local or reserved network. */
export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff') || v.startsWith('64:ff9b');
}

/** A dns lookup that refuses private addresses, checked at connect time so a name can't change in between. */
function guardedLookup(allowPrivate) {
  return (hostname, options, cb) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return cb(err);
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options.family }];
      const bad = !allowPrivate && list.find((a) => isPrivateAddress(a.address));
      if (bad) return cb(Object.assign(new Error(`${hostname} is a private address`), { code: 'PRIVATE_ADDRESS' }));
      if (options.all) return cb(null, list);
      cb(null, list[0].address, list[0].family);
    });
  };
}

/** Checks a website address someone typed and returns it as a URL. */
export function checkSiteUrl(input) {
  let s = String(input ?? '').trim();
  if (!s) throw new CrawlError('Add the client\'s website address first.');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^https?:\/\//i.test(s)) throw new CrawlError('Use a plain web address, like https://example.com.');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { throw new CrawlError('That website address doesn\'t look right.'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new CrawlError('Use a plain web address, like https://example.com.');
  if (u.port && !['80', '443'].includes(u.port)) throw new CrawlError('Use the site\'s normal address, without a port number.');
  u.hash = '';
  return u;
}

/** Fetches one URL. Follows up to 5 redirects, each checked again. Resolves { url, status, type, body }. */
export function fetchPage(url, { allowPrivate = false, timeout = 10000, maxBytes = MAX_BYTES, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return reject(new CrawlError('Only web pages can be read.'));
    if (!allowPrivate && net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && isPrivateAddress(u.hostname.replace(/^\[|\]$/g, ''))) return reject(new CrawlError(`${u.hostname} is a private address.`));
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, { headers: { 'User-Agent': AGENT, Accept: 'text/html,text/plain;q=0.9,*/*;q=0.1' }, lookup: guardedLookup(allowPrivate), timeout }, (res) => {
      const loc = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && loc) {
        res.resume();
        if (redirects <= 0) return reject(new CrawlError('Too many redirects.'));
        let next;
        try { next = new URL(loc, u).href; } catch { return reject(new CrawlError('A page redirected somewhere odd.')); }
        return fetchPage(next, { allowPrivate, timeout, maxBytes, redirects: redirects - 1 }).then(resolve, reject);
      }
      const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { res.destroy(); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ url: u.href, status: res.statusCode, type, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('close', () => { if (size > maxBytes) resolve({ url: u.href, status: res.statusCode, type, body: Buffer.concat(chunks).toString('utf8') }); });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new CrawlError(`${u.hostname} took too long to answer.`)));
    req.on('error', (e) => reject(e.code === 'PRIVATE_ADDRESS' ? new CrawlError(`${u.hostname} is a private address, so Understudy won't read it.`) : e instanceof CrawlError ? e : new CrawlError(`Couldn't reach ${u.hostname} (${e.code || e.message}).`)));
  });
}

/** The Disallow rules for all robots in a robots.txt file. */
export function robotsRules(txt) {
  const rules = [];
  let applies = false;
  let lastWasAgent = false;
  for (const raw of String(txt).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === 'user-agent') {
      const agent = m[2].trim().toLowerCase();
      applies = lastWasAgent ? applies || agent === '*' || agent.startsWith('understudy') : agent === '*' || agent.startsWith('understudy');
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (applies && key === 'disallow' && m[2].trim()) rules.push(m[2].trim());
  }
  return rules;
}

const allowed = (pathname, rules) => !rules.some((r) => {
  const re = new RegExp('^' + r.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*').replace(/\\\$$/, '$'));
  return re.test(pathname);
});

const sameSite = (a, b) => a.replace(/^www\./, '') === b.replace(/^www\./, '');

/**
 * Reads up to `maxPages` pages of a site, starting at `start` and its sitemap.
 * Calls onPage({ url, title, text }) for each page with words on it.
 * Resolves { pages, skipped }.
 */
export async function crawl(start, { maxPages = 30, allowPrivate = false, fetcher = fetchPage, onPage = () => {}, onProgress = () => {}, delayMs = 200 } = {}) {
  const root = checkSiteUrl(start);
  const host = root.hostname;
  let rules = [];
  try {
    const r = await fetcher(new URL('/robots.txt', root).href, { allowPrivate });
    if (r.status === 200) rules = robotsRules(r.body);
  } catch (e) {
    if (e instanceof CrawlError && /private address/.test(e.message)) throw e;
  }
  const queue = [root.href];
  const seen = new Set([normal(root.href)]);
  try {
    const sm = await fetcher(new URL('/sitemap.xml', root).href, { allowPrivate });
    if (sm.status === 200) for (const m of sm.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) add(m[1]);
  } catch { /* no sitemap */ }

  function normal(href) { const u = new URL(href); u.hash = ''; u.search = ''; return u.href.replace(/\/$/, ''); }
  function add(href) {
    let u;
    try { u = new URL(href); } catch { return; }
    if (!['http:', 'https:'].includes(u.protocol) || !sameSite(u.hostname, host) || SKIP.test(u.pathname)) return;
    if (!allowed(u.pathname, rules)) return;
    const n = normal(u.href);
    if (seen.has(n)) return;
    seen.add(n);
    u.hash = '';
    queue.push(u.href);
  }

  let pages = 0;
  let skipped = 0;
  let firstError = null;
  while (queue.length && pages < maxPages) {
    const url = queue.shift();
    if (!allowed(new URL(url).pathname, rules)) { skipped++; continue; }
    let r;
    try { r = await fetcher(url, { allowPrivate }); } catch (e) { firstError ??= e; skipped++; continue; }
    if (r.status !== 200 || !/^text\/(html|plain)$|^application\/xhtml\+xml$/.test(r.type || 'text/html')) { skipped++; continue; }
    if (!sameSite(new URL(r.url).hostname, host)) { skipped++; continue; }
    const page = r.type === 'text/plain' ? { title: '', text: r.body, links: [] } : readHtml(r.body, r.url);
    if (/<meta[^>]+name=["']robots["'][^>]+noindex/i.test(r.body)) { skipped++; continue; }
    for (const l of page.links) add(l);
    if (page.text.length >= 40) { pages++; onPage({ url: r.url, title: page.title, text: page.text }); onProgress(pages); }
    if (delayMs) await new Promise((res) => setTimeout(res, delayMs));
  }
  if (!pages && firstError) throw firstError instanceof CrawlError ? firstError : new CrawlError(firstError.message);
  if (!pages) throw new CrawlError('No readable pages were found on that site.');
  return { pages, skipped };
}
