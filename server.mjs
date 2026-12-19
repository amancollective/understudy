// Runs Understudy.
//   /app/            the dashboard, for your agency and for each client
//   /chat/?c=<id>    the chat window shown inside a client's website
//   /widget.js       the one line clients paste on their site
//   /api/...         the API for all three
// Settings:
//   PORT                   port to listen on (default 8080)
//   HOST                   address to listen on (default 127.0.0.1; set 0.0.0.0 on a server, with UNDERSTUDY_PASSWORD)
//   ANTHROPIC_API_KEY      your Claude API key, used for every client's assistant
//   UNDERSTUDY_PASSWORD    your agency's password for the dashboard (needed when not on your own computer)
//   UNDERSTUDY_MODEL       the Claude model (default claude-opus-5-5)
//   UNDERSTUDY_KEEP_DAYS   days to keep conversations (default 90). Leads are kept until you delete them.
//   UNDERSTUDY_DATA_DIR    where everything is kept (default ./data)
//   UNDERSTUDY_PUBLIC_URL  the address people reach it at, like https://assistants.youragency.com (used in emails)
//   UNDERSTUDY_TRUST_PROXY set to 1 behind a proxy such as Render's
//   UNDERSTUDY_SECRET      signs sign-in cookies (made and kept in the data folder if not set)
//   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM   to email each new lead to the client
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, InputError, originsFor, weekOf } from './src/store.js';
import { crawl, CrawlError, checkSiteUrl } from './src/crawl.js';
import { contextFor } from './src/knowledge.js';
import { answer, claudeFromEnv, AnswerError, DEFAULT_MODEL } from './src/assistant.js';
import { sendMail, mailFromEnv, isEmail } from './src/mail.js';
import { hashPassword, checkPassword, sameText, newPassword, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
const CSP = (ancestors) => `default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors ${ancestors}`;
const MAX_JSON = 1024 * 1024;
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const CLIENT_ID = '([a-f0-9]{10})';
const LEAD_STATUSES = ['new', 'contacted', 'won', 'closed'];

/** The pages' files, or null. */
export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'chat', 'shared', 'fonts', 'widget.js', 'logo.svg', 'favicon.svg'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export function createServer({ env = process.env, dataDir, claude, mailer = sendMail, fetcher, log = console.log, now = () => Date.now(), allowPrivate = false, crawlDelayMs = 200 } = {}) {
  const dir = dataDir ?? env.UNDERSTUDY_DATA_DIR ?? path.join(here, 'data');
  const store = new Store(dir);
  const ai = claude === undefined ? claudeFromEnv(env) : claude;
  const model = env.UNDERSTUDY_MODEL || DEFAULT_MODEL;
  const mail = mailFromEnv(env);
  const password = env.UNDERSTUDY_PASSWORD || '';
  const trustProxy = env.UNDERSTUDY_TRUST_PROXY === '1';
  const keepDays = Math.max(1, Number(env.UNDERSTUDY_KEEP_DAYS) || 90);
  const publicUrl = String(env.UNDERSTUDY_PUBLIC_URL || '').replace(/\/+$/, '');
  const secureCookies = publicUrl.startsWith('https://') || trustProxy;
  const auth = sessions(loadSecret(env, dir), { now });
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const chatLimit = limiter({ max: 20, windowMs: 5 * 60e3, now });
  const crawling = new Set();

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => {
    const fwd = req.headers['x-forwarded-for'];
    return trustProxy ? String(fwd || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress;
  };
  /** Who is asking: { role: 'agency' } or { role: 'client', client }, or null. */
  const whoIs = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'agency' && password && s.version === crypto.createHash('sha256').update(password).digest('hex').slice(0, 12)) return { role: 'agency' };
    if (s?.who?.startsWith('client:')) {
      const c = store.client(s.who.slice(7));
      if (c && c.passwordHash && c.passwordVersion === s.version) return { role: 'client', client: c };
    }
    if (!password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy)) return { role: 'agency' };
    return null;
  };
  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_JSON) throw new InputError('That request is too big.'); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }

  const setup = () => ({ claude: Boolean(ai), mail: Boolean(mail), passwordSet: Boolean(password), keepDays, publicUrl });
  const clientSummary = (c) => {
    const k = store.knowledge(c.id);
    const week = c.stats[weekOf(new Date(now()))] ?? { chats: 0, messages: 0, leads: 0 };
    const month = Object.entries(c.stats).filter(([w]) => w >= weekOf(new Date(now() - 28 * 86400e3))).reduce((a, [, v]) => ({ chats: a.chats + v.chats, leads: a.leads + v.leads }), { chats: 0, leads: 0 });
    const { passwordHash, passwordVersion, usage, stats, ...rest } = c;
    return { ...rest, login: Boolean(passwordHash), sources: k.sources, passages: k.passages.length, week, month, live: !c.paused && k.passages.length > 0 };
  };
  const report = (c) => {
    const weeks = [];
    for (let i = 11; i >= 0; i--) {
      const w = weekOf(new Date(now() - i * 7 * 86400e3));
      if (!weeks.some((x) => x.week === w)) weeks.push({ week: w, ...(c.stats[w] ?? { chats: 0, messages: 0, leads: 0 }) });
    }
    return weeks;
  };

  async function readSite(c, maxPages) {
    crawling.add(c.id);
    store.patch(c.id, (x) => { x.crawl = { status: 'reading', pages: 0, startedAt: new Date(now()).toISOString() }; });
    const pages = [];
    try {
      const out = await crawl(c.website, {
        maxPages, allowPrivate, delayMs: crawlDelayMs, ...(fetcher ? { fetcher } : {}),
        onPage: (p) => pages.push(p),
        onProgress: (n) => { if (n % 5 === 0) store.patch(c.id, (x) => { x.crawl.pages = n; }); },
      });
      const site = checkSiteUrl(c.website);
      store.addSource(c.id, { kind: 'site', key: `site:${site.hostname.replace(/^www\./, '')}`, label: site.hostname, pages });
      store.patch(c.id, (x) => { x.crawl = { status: 'done', pages: out.pages, skipped: out.skipped, at: new Date(now()).toISOString() }; });
    } catch (e) {
      if (!(e instanceof CrawlError) && !(e instanceof InputError)) log(e);
      store.patch(c.id, (x) => { x.crawl = { status: 'failed', pages: pages.length, error: e.message, at: new Date(now()).toISOString() }; });
    } finally {
      crawling.delete(c.id);
    }
  }

  async function emailLead(c, lead, convo, updated = false) {
    const to = c.assistant.leadEmail;
    if (!mail || !to) return;
    const lines = [
      updated ? `${lead.name || 'A visitor'} changed the details they left with the assistant on your website.` : `${lead.name || 'A visitor'} left their details with the assistant on your website.`,
      '',
      `Name: ${lead.name || 'not given'}`,
      `Contact: ${lead.contact}`,
      `Needs: ${lead.need || 'not given'}`,
      '',
      'The conversation:',
      ...convo.messages.slice(-12).map((m) => `${m.role === 'user' ? 'Visitor' : c.assistant.name}: ${m.text}`),
      '',
      ...(publicUrl ? [`See all your leads: ${publicUrl}/app/`] : []),
      `Sent by ${store.brand.name}.`,
    ];
    try {
      await mailer({ ...mail, fromName: store.brand.name }, {
        to, subject: `${updated ? 'Updated lead' : 'New lead'} from your website: ${lead.need || lead.name || lead.contact}`.slice(0, 150),
        replyTo: isEmail(lead.contact) ? lead.contact : undefined, text: lines.join('\n'),
      });
      store.updateLead(c.id, lead.id, (l) => { l.emailed = new Date(now()).toISOString(); l.emailError = null; });
    } catch (e) {
      log(`Understudy: couldn't email a lead for ${c.name}: ${e.message}`);
      store.updateLead(c.id, lead.id, (l) => { l.emailError = e.message; });
    }
  }

  async function chat(req, res, c) {
    if (req.headers['x-understudy'] !== '1') return send(res, 403, { error: 'Messages must come from the chat window.' });
    if (c.paused) return send(res, 503, { error: 'This assistant is resting right now. Please use the contact details on this website.' });
    if (!ai) return send(res, 503, { error: 'This assistant isn\'t switched on yet. Please use the contact details on this website.' });
    const b = await readJson(req);
    const message = String(b.message ?? '').trim();
    if (!message) return send(res, 400, { error: 'Type a message first.' });
    if (message.length > 1000) return send(res, 400, { error: 'That message is too long. Please keep it under 1,000 characters.' });
    if (!chatLimit.take(`${c.id}|${remoteOf(req)}`)) return send(res, 429, { error: 'That\'s a lot of messages at once. Please wait a few minutes.' });
    const today = new Date(now()).toISOString().slice(0, 10);
    if (c.usage.day === today && c.usage.messages >= c.dailyLimit) return send(res, 429, { error: 'The assistant has answered all it can today. Please use the contact details on this website.' });

    const list = store.conversations(c.id);
    let convo = typeof b.conversation === 'string' && /^[A-Za-z0-9_-]{22}$/.test(b.conversation) ? list.find((x) => x.id === b.conversation) : null;
    const isNew = !convo;
    if (!convo) {
      convo = { id: crypto.randomBytes(16).toString('base64url'), startedAt: new Date(now()).toISOString(), lastAt: null, page: String(b.page ?? '').slice(0, 300), messages: [], leadId: null };
      list.unshift(convo);
    }
    if (convo.messages.filter((m) => m.role === 'user').length >= 40) return send(res, 429, { error: 'This chat is very long now. Please use the contact details on this website.' });
    convo.messages.push({ role: 'user', text: message, at: new Date(now()).toISOString() });
    convo.lastAt = new Date(now()).toISOString();

    const question = convo.messages.filter((m) => m.role === 'user').slice(-3).map((m) => m.text).join(' ');
    let out;
    try {
      out = await answer({ claude: ai, model, client: c, passages: contextFor(store.index(c.id), question), history: convo.messages, today: new Date(now()) });
    } catch (e) {
      log(`Understudy: ${c.name}: ${e instanceof AnswerError ? e.message : e.stack || e}`);
      convo.messages.pop();
      if (convo.messages.length) store.saveConversations(c.id, list);
      return send(res, 502, { error: 'Sorry, I couldn\'t answer just now. Please try again in a minute.' });
    }
    convo.messages.push({ role: 'assistant', text: out.reply, at: new Date(now()).toISOString() });
    let lead = null;
    let updated = false;
    if (out.lead) {
      if (convo.leadId) {
        lead = store.leads(c.id).find((l) => l.id === convo.leadId) ?? null;
        if (lead && (lead.contact !== out.lead.contact || lead.need !== out.lead.need)) { lead = store.updateLead(c.id, lead.id, (l) => Object.assign(l, out.lead)); updated = true; }
        else lead = null;
      } else {
        lead = store.addLead(c.id, { ...out.lead, conversation: convo.id, page: convo.page });
        convo.leadId = lead.id;
        store.count(c.id, 'leads', new Date(now()));
      }
    }
    store.saveConversations(c.id, list.slice(0, 20000));
    store.patch(c.id, (x) => { if (x.usage.day !== today) x.usage = { day: today, messages: 0 }; x.usage.messages += 1; });
    store.count(c.id, 'messages', new Date(now()));
    if (isNew) store.count(c.id, 'chats', new Date(now()));
    if (lead) emailLead(c, lead, convo, updated);
    return send(res, 200, { conversation: convo.id, reply: out.reply, lead: Boolean(convo.leadId) });
  }

  async function api(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;

    // ---------- the chat window: open to everyone ----------
    if ((m = new RegExp(`^/api/widget/${CLIENT_ID}$`).exec(route)) && method === 'GET') {
      const c = store.client(m[1]);
      if (!c) return send(res, 404, { error: 'This assistant doesn\'t exist.' });
      return send(res, 200, { name: c.assistant.name, business: c.name, greeting: c.assistant.greeting, colour: c.assistant.colour || store.brand.colour, collectLeads: c.assistant.collectLeads, available: Boolean(ai) && !c.paused }, { 'Access-Control-Allow-Origin': '*' });
    }
    if ((m = new RegExp(`^/api/chat/${CLIENT_ID}$`).exec(route)) && method === 'POST') {
      const c = store.client(m[1]);
      if (!c) return send(res, 404, { error: 'This assistant doesn\'t exist.' });
      return chat(req, res, c);
    }

    // ---------- signing in ----------
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-understudy'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req);
      const pw = String(b.password ?? '');
      if (b.client) {
        const c = typeof b.client === 'string' ? store.client(b.client) : null;
        if (!c || !c.passwordHash || !checkPassword(pw, c.passwordHash)) return send(res, 401, { error: 'That password isn\'t right.' });
        return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make(`client:${c.id}`, c.passwordVersion), { secure: secureCookies }) });
      }
      if (!password || !sameText(pw, password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set UNDERSTUDY_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('agency', crypto.createHash('sha256').update(password).digest('hex').slice(0, 12)), { secure: secureCookies }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', { secure: secureCookies }) });
    if (route === '/api/brand' && method === 'GET') return send(res, 200, { name: store.brand.name, colour: store.brand.colour, logo: store.brand.logo });

    const who = whoIs(req);
    if (!who) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-understudy'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });

    if (route === '/api/me' && method === 'GET') {
      if (who.role === 'client') return send(res, 200, { role: 'client', brand: store.brand, client: clientSummary(who.client), keepDays });
      return send(res, 200, { role: 'agency', brand: store.brand, setup: setup(), clients: store.clients.map(clientSummary), model });
    }

    // Things a client may see about themselves, and the agency about anyone.
    if ((m = new RegExp(`^/api/clients/${CLIENT_ID}/(conversations|leads|report)(?:/([A-Za-z0-9_-]{12,22}))?$`).exec(route))) {
      const c = store.client(m[1]);
      if (!c || (who.role === 'client' && who.client.id !== c.id)) return send(res, 404, { error: 'No such client.' });
      if (m[2] === 'report' && !m[3] && method === 'GET') return send(res, 200, { weeks: report(c) });
      if (m[2] === 'conversations') {
        const list = store.conversations(c.id);
        if (!m[3] && method === 'GET') return send(res, 200, { conversations: list.slice(0, 500).map((x) => ({ id: x.id, startedAt: x.startedAt, lastAt: x.lastAt, page: x.page, messages: x.messages.length, lead: Boolean(x.leadId), first: x.messages.find((y) => y.role === 'user')?.text.slice(0, 140) ?? '' })), total: list.length });
        const convo = list.find((x) => x.id === m[3]);
        if (!convo) return send(res, 404, { error: 'No such conversation.' });
        if (method === 'GET') return send(res, 200, { conversation: convo });
        if (method === 'DELETE') { store.saveConversations(c.id, list.filter((x) => x !== convo)); return send(res, 200, { ok: true }); }
      }
      if (m[2] === 'leads') {
        if (!m[3] && method === 'GET') return send(res, 200, { leads: store.leads(c.id) });
        if (m[3] && method === 'PATCH') {
          const b = await readJson(req);
          if (b.status !== undefined && !LEAD_STATUSES.includes(b.status)) throw new InputError('Unknown status.');
          return send(res, 200, { lead: store.updateLead(c.id, m[3], (l) => { if (b.status !== undefined) l.status = b.status; if (b.note !== undefined) l.note = String(b.note).slice(0, 2000); }) });
        }
        if (m[3] && method === 'DELETE') { store.removeLead(c.id, m[3]); return send(res, 200, { ok: true }); }
      }
      return send(res, 405, { error: 'Not allowed.' });
    }

    if (who.role !== 'agency') return send(res, 403, { error: 'Only the agency can do that.' });

    if (route === '/api/brand' && method === 'PUT') return send(res, 200, { brand: store.setBrand(await readJson(req)) });
    if (route === '/api/clients' && method === 'POST') return send(res, 201, { client: clientSummary(store.addClient(await readJson(req))) });
    if ((m = new RegExp(`^/api/clients/${CLIENT_ID}(?:/(read-site|sources|password)(?:/([a-f0-9]{12}))?)?$`).exec(route))) {
      const c = store.client(m[1]);
      if (!c) return send(res, 404, { error: 'No such client.' });
      const part = m[2];
      if (!part && method === 'PUT') return send(res, 200, { client: clientSummary(store.updateClient(c.id, await readJson(req))) });
      if (!part && method === 'DELETE') { store.removeClient(c.id); return send(res, 200, { ok: true }); }
      if (part === 'read-site' && method === 'POST') {
        const b = await readJson(req);
        if (crawling.has(c.id)) return send(res, 409, { error: 'Already reading this site.' });
        try { checkSiteUrl(c.website); } catch (e) { throw new InputError(e.message); }
        const maxPages = Math.min(100, Math.max(1, Math.round(Number(b.maxPages) || 30)));
        readSite(c, maxPages);
        return send(res, 202, { ok: true });
      }
      if (part === 'sources' && !m[3] && method === 'POST') {
        const b = await readJson(req);
        const body = String(b.text ?? '').trim();
        if (body.length < 20) throw new InputError('Paste at least a sentence or two.');
        if (body.length > 500_000) throw new InputError('That\'s too long. Split it into smaller parts.');
        const label = String(b.label ?? '').trim() || body.slice(0, 40);
        return send(res, 201, { source: store.addSource(c.id, { kind: 'text', label, pages: [{ title: label, text: body }] }) });
      }
      if (part === 'sources' && m[3] && method === 'DELETE') { store.removeSource(c.id, m[3]); return send(res, 200, { ok: true }); }
      if (part === 'password' && method === 'POST') {
        const pw = newPassword();
        store.patch(c.id, (x) => { x.passwordHash = hashPassword(pw); x.passwordVersion = (x.passwordVersion ?? 0) + 1; });
        return send(res, 200, { password: pw, login: `/app/?client=${c.id}` });
      }
      if (part === 'password' && method === 'DELETE') {
        store.patch(c.id, (x) => { x.passwordHash = null; x.passwordVersion = (x.passwordVersion ?? 0) + 1; });
        return send(res, 200, { ok: true });
      }
      return send(res, 405, { error: 'Not allowed.' });
    }
    if (route === '/api/test-email' && method === 'POST') {
      const b = await readJson(req);
      if (!mail) throw new InputError('Mail isn\'t set up. Add SMTP_HOST and MAIL_FROM.');
      if (!isEmail(b.to)) throw new InputError('That email address doesn\'t look right.');
      try { await mailer({ ...mail, fromName: store.brand.name }, { to: b.to, subject: 'Understudy test email', text: 'If you can read this, lead emails will reach this address.' }); } catch (e) { return send(res, 502, { error: e.message }); }
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      if (url.pathname === '/chat') { res.writeHead(302, { Location: `/chat/${url.search}` }); return res.end(); }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      let ancestors = "'none'";
      if (url.pathname.startsWith('/chat/')) {
        // The chat window may only appear inside the client's own website (and the dashboard's preview).
        const c = store.client(String(url.searchParams.get('c') ?? ''));
        ancestors = ["'self'", ...(c ? originsFor(c.website, c.extraSites) : [])].join(' ');
      }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP(ancestors);
      if (url.pathname === '/widget.js') { headers['Cache-Control'] = 'public, max-age=300'; headers['Access-Control-Allow-Origin'] = '*'; headers['Cross-Origin-Resource-Policy'] = 'cross-origin'; }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      if (e instanceof InputError) return send(res, 400, { error: e.message });
      log(e);
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' }); else res.end();
    }
  });
  Object.assign(server, { store, keepDays, password, ai, mail, isCrawling: (id) => crawling.has(id), sweep: () => store.sweep(keepDays, now()) });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Understudy is running at http://localhost:${port}/app/`);
    if (!server.ai) console.log('  No ANTHROPIC_API_KEY set, so assistants can\'t answer yet.');
    if (!server.mail) console.log('  No SMTP_HOST and MAIL_FROM set, so leads show in the dashboard but aren\'t emailed.');
    if (!server.password) console.log('  No UNDERSTUDY_PASSWORD set, so the dashboard only works from this computer.');
  });
  const tidy = () => { try { const n = server.sweep(); if (n) console.log(`Understudy: deleted ${n} conversation(s) older than ${server.keepDays} days.`); } catch (e) { console.error(e); } };
  setTimeout(tidy, 60_000).unref();
  setInterval(tidy, 6 * 3.6e6).unref();
}
