// Keeps everything as JSON files in one folder:
//   data/brand.json                 your agency's name, colour and logo
//   data/clients.json               each client and their assistant's settings
//   data/knowledge/<client>.json    the passages each assistant answers from
//   data/conversations/<client>.json  chats with visitors (deleted after UNDERSTUDY_KEEP_DAYS)
//   data/leads/<client>.json        details visitors left for the client
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Index, chunk } from './knowledge.js';
import { isEmail } from './mail.js';

export class InputError extends Error {}

export const newId = (n = 8) => crypto.randomBytes(n).toString('hex');
const text = (v, max) => String(v ?? '').trim().slice(0, max);
const HEX = /^#[0-9a-f]{6}$/i;
const LOGO = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

/** The ISO week a date falls in, like 2026-W51. */
export function weekOf(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const start = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - start) / 86400e3 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Turns a website address into the origin allowed to show the chat window, or null. */
export function originOf(site) {
  const s = String(site ?? '').trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
    return u.origin;
  } catch { return null; }
}

/** The origins a client's chat window may appear on: their site, with and without www. */
export function originsFor(website, extra = []) {
  const out = new Set();
  for (const site of [website, ...extra]) {
    const o = originOf(site);
    if (!o) continue;
    const u = new URL(o);
    out.add(u.origin);
    const other = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`;
    if (u.hostname.split('.').length >= 2 && !/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) && u.hostname !== 'localhost') out.add(`${u.protocol}//${other}${u.port ? `:${u.port}` : ''}`);
  }
  return [...out];
}

export function checkBrand(input, old = {}) {
  const name = text(input.name ?? old.name, 80);
  const colour = text(input.colour ?? old.colour ?? '#7A5CFF', 7);
  const logo = input.logo === undefined ? old.logo ?? '' : String(input.logo ?? '');
  const problems = [];
  if (!name) problems.push('Add your agency\'s name.');
  if (!HEX.test(colour)) problems.push('Pick a colour like #7A5CFF.');
  if (logo && (!LOGO.test(logo) || logo.length > 300_000)) problems.push('Use a PNG, JPEG, WebP or SVG logo under 200 KB.');
  if (problems.length) throw new InputError(problems.join(' '));
  return { name, colour: colour.toUpperCase(), logo };
}

export function checkClient(input, old = {}) {
  const a = { ...(old.assistant ?? {}), ...(input.assistant ?? {}) };
  const name = text(input.name ?? old.name, 120);
  const website = text(input.website ?? old.website, 300);
  const extraSites = (Array.isArray(input.extraSites) ? input.extraSites : old.extraSites ?? []).map((s) => text(s, 300)).filter(Boolean).slice(0, 10);
  const assistant = {
    name: text(a.name ?? 'Assistant', 60) || 'Assistant',
    greeting: text(a.greeting, 300) || `Hi! I'm the ${name || 'website'} assistant. How can I help?`,
    notes: text(a.notes, 4000),
    collectLeads: a.collectLeads === undefined ? true : Boolean(a.collectLeads),
    leadEmail: text(a.leadEmail, 254),
    colour: text(a.colour, 7),
  };
  const dailyLimit = Math.round(Number(input.dailyLimit ?? old.dailyLimit ?? 300));
  const problems = [];
  if (!name) problems.push('Add the client\'s name.');
  if (website && !originOf(website)) problems.push('The website address doesn\'t look right.');
  if (extraSites.some((s) => !originOf(s))) problems.push('One of the other sites doesn\'t look like a web address.');
  if (assistant.colour && !HEX.test(assistant.colour)) problems.push('Pick a colour like #7A5CFF, or leave it empty to use your brand colour.');
  if (assistant.leadEmail && !isEmail(assistant.leadEmail)) problems.push('The email for leads doesn\'t look right.');
  if (!(dailyLimit >= 10 && dailyLimit <= 100000)) problems.push('Set a daily message limit between 10 and 100,000.');
  if (problems.length) throw new InputError(problems.join(' '));
  return {
    id: old.id ?? newId(5),
    createdAt: old.createdAt ?? new Date().toISOString(),
    name, website, extraSites, assistant, dailyLimit,
    paused: input.paused === undefined ? Boolean(old.paused) : Boolean(input.paused),
    passwordHash: old.passwordHash ?? null,
    passwordVersion: old.passwordVersion ?? 0,
    crawl: old.crawl ?? null,
    usage: old.usage ?? { day: '', messages: 0 },
    stats: old.stats ?? {},
  };
}

export class Store {
  constructor(dir) {
    this.dir = dir;
    for (const d of ['', 'knowledge', 'conversations', 'leads']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    this.brand = this.#read('brand.json', { name: 'Your agency', colour: '#7A5CFF', logo: '' });
    this.clients = this.#read('clients.json', []);
    this.indexes = new Map();
  }

  #read(rel, fallback) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, rel), 'utf8')); } catch (e) {
      if (e.code === 'ENOENT') return structuredClone(fallback);
      throw new Error(`Understudy couldn't read ${rel}: ${e.message}`);
    }
  }
  #write(rel, data) {
    const file = path.join(this.dir, rel);
    const tmp = `${file}.${process.pid}.${newId(4)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  }
  #file(kind, id) {
    if (!/^[a-f0-9]{10}$/.test(id)) throw new InputError('No such client.');
    return `${kind}/${id}.json`;
  }

  setBrand(input) { this.brand = checkBrand(input, this.brand); this.#write('brand.json', this.brand); return this.brand; }

  client(id) { return this.clients.find((c) => c.id === id) ?? null; }
  addClient(input) {
    if (this.clients.length >= 500) throw new InputError('Understudy holds up to 500 clients per install.');
    const c = checkClient(input);
    this.clients.push(c);
    this.#write('clients.json', this.clients);
    return c;
  }
  updateClient(id, input) {
    const i = this.clients.findIndex((c) => c.id === id);
    if (i < 0) throw new InputError('No such client.');
    this.clients[i] = checkClient(input, this.clients[i]);
    this.#write('clients.json', this.clients);
    return this.clients[i];
  }
  /** Changes fields the forms don't touch: password, crawl status, usage, stats. */
  patch(id, fn) {
    const c = this.client(id);
    if (!c) throw new InputError('No such client.');
    fn(c);
    this.#write('clients.json', this.clients);
    return c;
  }
  removeClient(id) {
    this.clients = this.clients.filter((c) => c.id !== id);
    this.#write('clients.json', this.clients);
    for (const kind of ['knowledge', 'conversations', 'leads']) fs.rmSync(path.join(this.dir, this.#file(kind, id)), { force: true });
    this.indexes.delete(id);
  }

  // ---------- knowledge ----------
  knowledge(id) { return this.#read(this.#file('knowledge', id), { sources: [], passages: [] }); }
  index(id) {
    if (!this.indexes.has(id)) this.indexes.set(id, new Index(this.knowledge(id).passages));
    return this.indexes.get(id);
  }
  /** Adds a source made of pages ([{ url, title, text }]). Replaces an older source with the same key. */
  addSource(id, { kind, label, key, pages }) {
    const k = this.knowledge(id);
    const old = k.sources.find((s) => s.key === key && key);
    if (old) { k.sources = k.sources.filter((s) => s !== old); k.passages = k.passages.filter((p) => p.sourceId !== old.id); }
    const sourceId = newId(6);
    let chars = 0;
    for (const page of pages) {
      for (const t of chunk(page.text)) { k.passages.push({ sourceId, url: page.url ?? '', title: text(page.title, 200), text: t }); chars += t.length; }
    }
    if (k.passages.length > 20000) throw new InputError('That\'s more than one assistant can hold. Read fewer pages.');
    const source = { id: sourceId, kind, key: key ?? null, label: text(label, 200), pages: pages.length, chars, addedAt: new Date().toISOString() };
    k.sources.push(source);
    this.#write(this.#file('knowledge', id), k);
    this.indexes.delete(id);
    return source;
  }
  removeSource(id, sourceId) {
    const k = this.knowledge(id);
    k.sources = k.sources.filter((s) => s.id !== sourceId);
    k.passages = k.passages.filter((p) => p.sourceId !== sourceId);
    this.#write(this.#file('knowledge', id), k);
    this.indexes.delete(id);
  }

  // ---------- conversations and leads ----------
  conversations(id) { return this.#read(this.#file('conversations', id), []); }
  saveConversations(id, list) { this.#write(this.#file('conversations', id), list); }
  leads(id) { return this.#read(this.#file('leads', id), []); }
  addLead(id, lead) {
    const list = this.leads(id);
    const l = { id: newId(6), at: new Date().toISOString(), status: 'new', emailed: null, ...lead };
    list.unshift(l);
    this.#write(this.#file('leads', id), list.slice(0, 5000));
    return l;
  }
  updateLead(id, leadId, fn) {
    const list = this.leads(id);
    const l = list.find((x) => x.id === leadId);
    if (!l) throw new InputError('No such lead.');
    fn(l);
    this.#write(this.#file('leads', id), list);
    return l;
  }
  removeLead(id, leadId) { this.#write(this.#file('leads', id), this.leads(id).filter((l) => l.id !== leadId)); }

  /** Adds to this week's counts for a client. */
  count(id, what, date = new Date()) {
    this.patch(id, (c) => {
      const w = weekOf(date);
      c.stats[w] ??= { chats: 0, messages: 0, leads: 0 };
      c.stats[w][what] += 1;
      const keys = Object.keys(c.stats).sort();
      for (const k of keys.slice(0, Math.max(0, keys.length - 104))) delete c.stats[k];
    });
  }

  /** Deletes conversations last active more than `keepDays` ago. Returns how many. */
  sweep(keepDays, now = Date.now()) {
    let n = 0;
    const cutoff = now - keepDays * 86400e3;
    for (const c of this.clients) {
      const list = this.conversations(c.id);
      const kept = list.filter((x) => Date.parse(x.lastAt) >= cutoff);
      if (kept.length !== list.length) { n += list.length - kept.length; this.saveConversations(c.id, kept); }
    }
    return n;
  }
}
