import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createServer } from '../server.mjs';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'understudy-'));

/** A pretend Claude: records each request and answers with what `reply` returns. */
export function fakeClaude(reply = () => ({ reply: 'We take callouts every day.', lead_ready: false, lead_name: '', lead_contact: '', lead_need: '' })) {
  const calls = [];
  return {
    calls,
    beta: { messages: { create: async (req) => { calls.push(req); const out = await reply(req); return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(out) }] }; } } },
  };
}

export async function start(env = {}, opts = {}) {
  const dataDir = tmpDir();
  const mails = [];
  const server = createServer({ env, dataDir, log: () => {}, claude: fakeClaude(), mailer: async (cfg, msg) => { mails.push({ cfg, msg }); }, allowPrivate: true, crawlDelayMs: 0, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, { method = 'GET', body, headers = {}, jar = true } = {}) => {
    const res = await fetch(base + p, {
      method, redirect: 'manual',
      headers: { ...(method !== 'GET' ? { 'X-Understudy': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(jar && cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set && jar) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    return res;
  };
  return { server, base, call, dataDir, mails, setCookie: (c) => { cookie = c; }, close: () => new Promise((r) => server.close(r)) };
}

/** A small website to read: a few linked pages, a sitemap and robots.txt. */
export async function exampleSite(pages = {}) {
  const site = {
    '/robots.txt': 'User-agent: *\nDisallow: /private\n',
    '/sitemap.xml': '<urlset><url><loc>http://HOST/pricing</loc></url></urlset>',
    '/': '<html><head><title>Kemp Plumbing</title></head><body><nav><a href="/emergency">Emergency</a> <a href="/private/admin">Admin</a> <a href="https://elsewhere.example/x">Other</a></nav><main><h1>Kemp Plumbing</h1><p>Family plumbers in Northfield since 1998, with a 12 month guarantee on all our work.</p></main></body></html>',
    '/emergency': '<html><head><title>Emergency callouts</title></head><body><p>We take emergency callouts every day, including Sundays. Callouts cost £95 for the first hour.</p><a href="/">Home</a></body></html>',
    '/pricing': '<html><head><title>Prices</title></head><body><p>Boiler servicing is £80. Standard visits are £65 for the first hour on weekdays.</p></body></html>',
    '/private/admin': '<html><body><p>Secret admin page that must never be read by the crawler at all.</p></body></html>',
    ...pages,
  };
  const server = http.createServer((req, res) => {
    const body = site[req.url];
    if (body === undefined) { res.writeHead(404); return res.end('nope'); }
    const type = req.url.endsWith('.txt') ? 'text/plain' : req.url.endsWith('.xml') ? 'application/xml' : 'text/html; charset=utf-8';
    res.writeHead(200, { 'Content-Type': type });
    res.end(body.replace('HOST', req.headers.host));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, requested: () => [], close: () => new Promise((r) => server.close(r)), server };
}
