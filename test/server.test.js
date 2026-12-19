import test from 'node:test';
import assert from 'node:assert/strict';
import { start, fakeClaude, exampleSite } from './helpers.js';
import { staticFile } from '../server.mjs';
import { fetchPage } from '../src/crawl.js';

const CLIENT = { name: 'Kemp Plumbing', website: 'https://kempplumbing.example', assistant: { name: 'Kemp Assistant', leadEmail: 'office@kempplumbing.example', notes: 'We do not do commercial work.' } };
const json = (r) => r.json();

async function addClient(call, body = CLIENT) {
  const r = await call('/api/clients', { method: 'POST', body });
  assert.equal(r.status, 201);
  return (await r.json()).client;
}

test('the dashboard only opens on this computer until a password is set', async () => {
  const s = await start();
  try {
    assert.equal((await s.call('/api/me')).status, 200);
    assert.equal((await s.call('/api/me', { headers: { 'X-Forwarded-For': '203.0.113.9' } })).status, 401);
    const me = await (await s.call('/api/me')).json();
    assert.equal(me.role, 'agency');
    assert.equal(me.setup.claude, true);
    assert.equal(me.setup.passwordSet, false);
  } finally { await s.close(); }
});

test('signs the agency in with the password', async () => {
  const s = await start({ UNDERSTUDY_PASSWORD: 'correct horse' });
  try {
    assert.equal((await s.call('/api/me')).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { password: 'wrong' } })).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { password: 'correct horse' }, headers: { 'X-Understudy': '' } })).status, 403);
    const r = await s.call('/api/login', { method: 'POST', body: { password: 'correct horse' } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    assert.equal((await (await s.call('/api/me')).json()).role, 'agency');
    assert.equal((await s.call('/api/clients', { method: 'POST', body: CLIENT, headers: { 'X-Understudy': '' } })).status, 403);
    await s.call('/api/logout', { method: 'POST' });
    assert.equal((await s.call('/api/me')).status, 401);
  } finally { await s.close(); }
});

test('limits password guesses', async () => {
  const s = await start({ UNDERSTUDY_PASSWORD: 'pw' });
  try {
    for (let i = 0; i < 10; i++) await s.call('/api/login', { method: 'POST', body: { password: 'nope' } });
    assert.equal((await s.call('/api/login', { method: 'POST', body: { password: 'pw' } })).status, 429);
  } finally { await s.close(); }
});

test('saves branding and checks it', async () => {
  const s = await start();
  try {
    let r = await s.call('/api/brand', { method: 'PUT', body: { name: 'Northlight Digital', colour: '#ff7a59', logo: 'data:image/png;base64,iVBORw0KGgo=' } });
    assert.equal(r.status, 200);
    assert.deepEqual(await (await s.call('/api/brand')).json(), { name: 'Northlight Digital', colour: '#FF7A59', logo: 'data:image/png;base64,iVBORw0KGgo=' });
    r = await s.call('/api/brand', { method: 'PUT', body: { colour: 'red', logo: 'javascript:alert(1)' } });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /colour.*logo/s);
  } finally { await s.close(); }
});

test('answers visitors from the client\'s own text, and keeps the conversation', async () => {
  const claude = fakeClaude(() => ({ reply: 'Yes, we come out on Sundays. Emergency callouts cost £95 for the first hour.', lead_ready: false, lead_name: '', lead_contact: '', lead_need: '' }));
  const s = await start({}, { claude });
  try {
    const c = await addClient(s.call);
    assert.equal(c.live, false);
    let r = await s.call(`/api/clients/${c.id}/sources`, { method: 'POST', body: { label: 'Callouts', text: 'We take emergency callouts every day, including Sundays. Emergency callouts cost £95 for the first hour.' } });
    assert.equal(r.status, 201);
    await s.call(`/api/clients/${c.id}/sources`, { method: 'POST', body: { label: 'Boilers', text: 'We service Worcester Bosch, Vaillant and Baxi boilers. A service costs £80.' } });

    const w = await (await s.call(`/api/widget/${c.id}`, { jar: false })).json();
    assert.equal(w.name, 'Kemp Assistant');
    assert.equal(w.available, true);

    r = await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'Do you come out on Sundays?', page: '/emergency' }, jar: false });
    assert.equal(r.status, 200);
    const first = await r.json();
    assert.match(first.reply, /Sundays/);
    assert.match(first.conversation, /^[A-Za-z0-9_-]{22}$/);
    const req = claude.calls[0];
    assert.equal(req.model, 'claude-opus-5-5');
    assert.deepEqual(req.output_config.format.type, 'json_schema');
    assert.match(req.system, /Kemp Plumbing/);
    assert.match(req.system, /including Sundays/);
    assert.match(req.system, /We do not do commercial work/);
    assert.ok(req.system.indexOf('including Sundays') < req.system.indexOf('Worcester') || !/Worcester/.test(req.system));

    r = await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'And how much is it?', conversation: first.conversation }, jar: false });
    assert.equal(r.status, 200);
    assert.deepEqual(claude.calls[1].messages.map((m) => m.role), ['user', 'assistant', 'user']);

    const list = await (await s.call(`/api/clients/${c.id}/conversations`)).json();
    assert.equal(list.total, 1);
    assert.equal(list.conversations[0].messages, 4);
    assert.equal(list.conversations[0].page, '/emergency');
    const me = await (await s.call('/api/me')).json();
    assert.equal(me.clients[0].week.chats, 1);
    assert.equal(me.clients[0].week.messages, 2);
    assert.equal(me.clients[0].live, true);
  } finally { await s.close(); }
});

test('takes a lead, emails it to the client, and emails again only if the details change', async () => {
  let n = 0;
  const claude = fakeClaude(() => {
    n += 1;
    if (n === 1) return { reply: 'I can pass your details on. What\'s your name and number?', lead_ready: false, lead_name: '', lead_contact: '', lead_need: '' };
    return { reply: 'Thanks Sam, the team will call you.', lead_ready: true, lead_name: 'Sam', lead_contact: n === 2 ? '07700 900123' : 'sam@visitor.example', lead_need: 'Leaking pipe' };
  });
  const s = await start({ SMTP_HOST: 'smtp.agency.example', MAIL_FROM: 'leads@agency.example' }, { claude });
  try {
    const c = await addClient(s.call);
    await s.call(`/api/clients/${c.id}/sources`, { method: 'POST', body: { text: 'We fix leaking pipes across Northfield.' } });
    const a = await (await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'Can someone call me about a leak?' }, jar: false })).json();
    assert.equal(a.lead, false);
    const b = await (await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'Sam, 07700 900123', conversation: a.conversation }, jar: false })).json();
    assert.equal(b.lead, true);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.mails.length, 1);
    assert.equal(s.mails[0].msg.to, 'office@kempplumbing.example');
    assert.match(s.mails[0].msg.subject, /Leaking pipe/);
    assert.match(s.mails[0].msg.text, /07700 900123/);
    assert.equal(s.mails[0].cfg.fromName, 'Your agency');
    await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'Actually email me: sam@visitor.example', conversation: a.conversation }, jar: false });
    const { leads } = await (await s.call(`/api/clients/${c.id}/leads`)).json();
    assert.equal(leads.length, 1);
    assert.equal(leads[0].contact, 'sam@visitor.example');
    assert.ok(leads[0].emailed);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.mails.length, 2);
    assert.match(s.mails[1].msg.subject, /^Updated lead/);
    // The same details again send nothing new.
    await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'Thanks!', conversation: a.conversation }, jar: false });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.mails.length, 2);
    const r = await s.call(`/api/clients/${c.id}/leads/${leads[0].id}`, { method: 'PATCH', body: { status: 'contacted' } });
    assert.equal((await r.json()).lead.status, 'contacted');
    const rep = await (await s.call(`/api/clients/${c.id}/report`)).json();
    assert.equal(rep.weeks.at(-1).leads, 1);
    assert.equal(rep.weeks.length, 12);
  } finally { await s.close(); }
});

test('never takes a lead when the client turned that off', async () => {
  const claude = fakeClaude(() => ({ reply: 'Call us on the number on this page.', lead_ready: true, lead_name: 'Sam', lead_contact: '07700 900123', lead_need: 'x' }));
  const s = await start({}, { claude });
  try {
    const c = await addClient(s.call, { ...CLIENT, assistant: { ...CLIENT.assistant, collectLeads: false } });
    const out = await (await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'hi' }, jar: false })).json();
    assert.equal(out.lead, false);
    assert.match(claude.calls[0].system, /does not take contact details/);
  } finally { await s.close(); }
});

test('the chat refuses odd requests and keeps to limits', async () => {
  const s = await start();
  try {
    const c = await addClient(s.call, { ...CLIENT, dailyLimit: 10 });
    assert.equal((await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'hi' }, headers: { 'X-Understudy': '' }, jar: false })).status, 403);
    assert.equal((await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: '' }, jar: false })).status, 400);
    assert.equal((await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'x'.repeat(1001) }, jar: false })).status, 400);
    assert.equal((await s.call('/api/chat/0000000000', { method: 'POST', body: { message: 'hi' }, jar: false })).status, 404);
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: `question ${i}` }, jar: false })).status);
    assert.deepEqual(codes.slice(0, 10), Array(10).fill(200));
    assert.equal(codes[10], 429);
  } finally { await s.close(); }
});

test('a paused assistant, or one without a key, says so instead of answering', async () => {
  const s = await start({}, { claude: null });
  try {
    const c = await addClient(s.call);
    assert.equal((await (await s.call(`/api/widget/${c.id}`)).json()).available, false);
    assert.equal((await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'hi' }, jar: false })).status, 503);
  } finally { await s.close(); }
  const t = await start();
  try {
    const c = await addClient(t.call, { ...CLIENT, paused: true });
    assert.equal((await t.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'hi' }, jar: false })).status, 503);
  } finally { await t.close(); }
});

test('clients sign in and see only their own assistant', async () => {
  const s = await start({ UNDERSTUDY_PASSWORD: 'agency-pw' });
  try {
    await s.call('/api/login', { method: 'POST', body: { password: 'agency-pw' } });
    const kemp = await addClient(s.call);
    const rosa = await addClient(s.call, { name: "Rosa's Bakery", website: 'rosasbakery.example' });
    await s.call(`/api/chat/${rosa.id}`, { method: 'POST', body: { message: 'Do you make wedding cakes?' }, jar: false });
    const { password, login } = await (await s.call(`/api/clients/${kemp.id}/password`, { method: 'POST' })).json();
    assert.equal(login, `/app/?client=${kemp.id}`);
    const agencyCookie = s.setCookie('');

    assert.equal((await s.call('/api/login', { method: 'POST', body: { password, client: rosa.id } })).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { password: 'agency-pw', client: kemp.id } })).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { password, client: kemp.id } })).status, 200);
    const me = await (await s.call('/api/me')).json();
    assert.equal(me.role, 'client');
    assert.equal(me.client.name, 'Kemp Plumbing');
    assert.equal(me.client.passwordHash, undefined);
    assert.equal(me.clients, undefined);
    assert.equal((await s.call(`/api/clients/${kemp.id}/conversations`)).status, 200);
    assert.equal((await s.call(`/api/clients/${rosa.id}/conversations`)).status, 404);
    assert.equal((await s.call(`/api/clients/${rosa.id}/leads`)).status, 404);
    assert.equal((await s.call(`/api/clients/${kemp.id}`, { method: 'PUT', body: { name: 'Hacked' } })).status, 403);
    assert.equal((await s.call('/api/brand', { method: 'PUT', body: { name: 'x' } })).status, 403);
    assert.equal((await s.call(`/api/clients/${kemp.id}/sources`, { method: 'POST', body: { text: 'Injected text for the assistant to say.' } })).status, 403);
    void agencyCookie;
  } finally { await s.close(); }
});

test('a new client password signs out the old one', async () => {
  const s = await start({ UNDERSTUDY_PASSWORD: 'agency-pw' });
  try {
    await s.call('/api/login', { method: 'POST', body: { password: 'agency-pw' } });
    const agency = s.server; void agency;
    const c = await addClient(s.call);
    const { password } = await (await s.call(`/api/clients/${c.id}/password`, { method: 'POST' })).json();
    const login = await fetch(`${s.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Understudy': '1' }, body: JSON.stringify({ password, client: c.id }) });
    const clientCookie = login.headers.get('set-cookie').split(';')[0];
    const asClient = (p) => fetch(`${s.base}${p}`, { headers: { Cookie: clientCookie } });
    assert.equal((await asClient('/api/me')).status, 200);
    await s.call(`/api/clients/${c.id}/password`, { method: 'POST' });
    assert.equal((await asClient('/api/me')).status, 401);
  } finally { await s.close(); }
});

test('reads a client\'s website into what the assistant knows', async () => {
  const site = await exampleSite();
  const fetcher = (url, o) => fetchPage(url.replace('https://kemp.test', site.url), o).then((r) => ({ ...r, url: r.url.replace(site.url, 'https://kemp.test'), body: r.body.replaceAll(site.url, 'https://kemp.test') }));
  const s = await start({}, { fetcher });
  try {
    const c = await addClient(s.call, { ...CLIENT, website: 'https://kemp.test' });
    assert.equal((await s.call(`/api/clients/${c.id}/read-site`, { method: 'POST', body: { maxPages: 10 } })).status, 202);
    let me;
    for (let i = 0; i < 50; i++) {
      me = await (await s.call('/api/me')).json();
      if (me.clients[0].crawl?.status !== 'reading') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const k = me.clients[0];
    assert.equal(k.crawl.status, 'done');
    assert.equal(k.crawl.pages, 3);
    assert.equal(k.sources.length, 1);
    assert.equal(k.sources[0].label, 'kemp.test');
    // Reading again replaces the old pages instead of adding a second copy.
    await s.call(`/api/clients/${c.id}/read-site`, { method: 'POST', body: {} });
    for (let i = 0; i < 50; i++) { me = await (await s.call('/api/me')).json(); if (me.clients[0].crawl?.status !== 'reading') break; await new Promise((r) => setTimeout(r, 20)); }
    assert.equal(me.clients[0].sources.length, 1);
    const sid = me.clients[0].sources[0].id;
    assert.equal((await s.call(`/api/clients/${c.id}/sources/${sid}`, { method: 'DELETE' })).status, 200);
    assert.equal((await (await s.call('/api/me')).json()).clients[0].passages, 0);
  } finally { await s.close(); await site.close(); }
});

test('the chat window may only appear on the client\'s own site', async () => {
  const s = await start();
  try {
    const c = await addClient(s.call, { ...CLIENT, extraSites: ['https://book.kemp.example'] });
    const r = await s.call(`/chat/?c=${c.id}`);
    assert.equal(r.status, 200);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /frame-ancestors 'self' https:\/\/kempplumbing\.example https:\/\/www\.kempplumbing\.example https:\/\/book\.kemp\.example/);
    assert.match((await s.call('/chat/?c=nobody')).headers.get('content-security-policy'), /frame-ancestors 'self'$/);
    assert.match((await s.call('/app/')).headers.get('content-security-policy'), /frame-ancestors 'none'/);
    const w = await s.call('/widget.js');
    assert.equal(w.headers.get('access-control-allow-origin'), '*');
    assert.match(await w.text(), /data-client/);
  } finally { await s.close(); }
});

test('deletes old conversations but keeps the counts', async () => {
  let t = Date.parse('2026-10-01T12:00:00Z');
  const s = await start({ UNDERSTUDY_KEEP_DAYS: '30' }, { now: () => t });
  try {
    const c = await addClient(s.call);
    await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'hi' }, jar: false });
    t += 31 * 86400e3;
    await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'hello again' }, jar: false });
    assert.equal(s.server.sweep(), 1);
    const list = await (await s.call(`/api/clients/${c.id}/conversations`)).json();
    assert.equal(list.total, 1);
    const rep = await (await s.call(`/api/clients/${c.id}/report`)).json();
    assert.equal(rep.weeks.reduce((a, w) => a + w.chats, 0), 2);
  } finally { await s.close(); }
});

test('deleting a client deletes everything about it', async () => {
  const s = await start();
  try {
    const c = await addClient(s.call);
    await s.call(`/api/clients/${c.id}/sources`, { method: 'POST', body: { text: 'Some text about the business and what it does.' } });
    await s.call(`/api/chat/${c.id}`, { method: 'POST', body: { message: 'hi' }, jar: false });
    assert.equal((await s.call(`/api/clients/${c.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await s.call(`/api/widget/${c.id}`)).status, 404);
    const fs = await import('node:fs');
    for (const d of ['knowledge', 'conversations', 'leads']) assert.ok(!fs.existsSync(`${s.dataDir}/${d}/${c.id}.json`));
  } finally { await s.close(); }
});

test('serves only the site\'s own files', () => {
  assert.ok(staticFile('/app/').endsWith('site/app/index.html'));
  assert.ok(staticFile('/widget.js').endsWith('site/widget.js'));
  assert.equal(staticFile('/../server.mjs'), null);
  assert.equal(staticFile('/app/%2e%2e/%2e%2e/package.json'), null);
  assert.equal(staticFile('/data/clients.json'), null);
  assert.equal(staticFile('/demo/index.html'), null);
});
