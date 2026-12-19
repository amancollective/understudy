// The dashboard, for your agency and for each client.
(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const loginClient = /^[a-f0-9]{10}$/.test(params.get('client') || '') ? params.get('client') : null;
  const state = { me: null, current: null, tab: null, conv: null, poll: null };

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
    return e;
  }
  let toastTimer;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500); }
  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(`/api${path}`, { method, headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json', 'X-Understudy': '1' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || `Something went wrong (${res.status}).`); e.status = res.status; e.data = data; throw e; }
    return data;
  }
  const when = (iso) => iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  function textOn(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#160D2C' : '#FFFFFF';
  }
  function showBrand(target, brand) {
    target.replaceChildren(brand.logo ? el('img', { src: brand.logo, alt: brand.name }) : el('span', { class: 'dot', 'aria-hidden': 'true' }), brand.logo ? null : el('span', { text: brand.name }));
    if (/^#[0-9A-F]{6}$/i.test(brand.colour)) {
      document.documentElement.style.setProperty('--acc', brand.colour);
      document.documentElement.style.setProperty('--on-acc', textOn(brand.colour));
    }
    document.title = `${brand.name} · Assistants`;
  }

  // ---------- sign in ----------
  async function showLogin(err) {
    $('dash').hidden = true;
    $('login').hidden = false;
    try { showBrand($('login-brand'), await api('/brand')); } catch { /* fine */ }
    $('login-lead').textContent = loginClient ? 'Sign in to see your assistant\'s conversations, leads and reports.' : 'Sign in to manage your assistants.';
    if (err?.data && err.data.passwordSet === false && !loginClient) {
      $('login-lead').textContent = 'This dashboard only opens on the computer running it until UNDERSTUDY_PASSWORD is set.';
    }
    $('login-password').focus();
  }
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').hidden = true;
    try {
      await api('/login', { method: 'POST', body: { password: $('login-password').value, client: loginClient || undefined } });
      $('login-password').value = '';
      await start();
    } catch (err) { $('login-error').textContent = err.message; $('login-error').hidden = false; }
  });
  $('logout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); location.reload(); });

  // ---------- views ----------
  const views = ['v-home', 'v-brand', 'v-client-form', 'v-client'];
  function view(id) {
    for (const v of views) $(v).hidden = v !== id;
    $('nav-home').setAttribute('aria-current', id === 'v-home' ? 'page' : 'false');
    $('nav-brand').setAttribute('aria-current', id === 'v-brand' ? 'page' : 'false');
    for (const b of document.querySelectorAll('#client-list button')) b.setAttribute('aria-current', id === 'v-client' && b.dataset.id === state.current ? 'page' : 'false');
  }
  const client = () => state.me.role === 'client' ? state.me.client : state.me.clients.find((c) => c.id === state.current);

  async function start() {
    try { state.me = await api('/me'); } catch (e) { if (e.status === 401) return showLogin(e); toast(e.message); return; }
    $('login').hidden = true;
    $('dash').hidden = false;
    showBrand($('brand'), state.me.brand);
    $('logout').hidden = !(state.me.role === 'client' || state.me.setup?.passwordSet);
    if (state.me.role === 'client') {
      $('side').hidden = true;
      document.querySelector('.layout').style.gridTemplateColumns = '1fr';
      $('who').textContent = state.me.client.name;
      state.current = state.me.client.id;
      return openClient(state.current, 'conversations');
    }
    $('who').textContent = '';
    renderList();
    if (state.current && client()) openClient(state.current, state.tab); else home();
  }
  async function refresh() {
    state.me = await api('/me');
    if (state.me.role === 'agency') renderList();
  }

  function renderList() {
    $('client-list').replaceChildren(...state.me.clients.map((c) => el('li', {},
      el('button', { type: 'button', 'data-id': c.id, 'aria-current': c.id === state.current ? 'page' : 'false', onclick: () => openClient(c.id) },
        el('span', { text: c.name }),
        el('span', { class: `pill ${c.live ? 'live' : c.paused ? '' : 'warn'}`, text: c.paused ? 'Paused' : c.live ? 'Live' : 'Set up' })))));
    if (!state.me.clients.length) $('client-list').append(el('li', { class: 'mute', text: 'No clients yet.' }));
  }

  function home() {
    state.current = null;
    const cs = state.me.clients;
    $('t-live').textContent = cs.filter((c) => c.live).length;
    $('t-chats').textContent = cs.reduce((a, c) => a + c.month.chats, 0).toLocaleString();
    $('t-leads').textContent = cs.reduce((a, c) => a + c.month.leads, 0).toLocaleString();
    const s = state.me.setup;
    const item = (ok, title, help) => el('li', {}, el('span', { class: `mark ${ok ? 'ok' : 'error'}`, 'aria-hidden': 'true', text: ok ? '✓' : '!' }), el('div', {}, el('strong', { text: `${ok ? '' : 'To do: '}${title}` }), el('p', { class: 'mute', text: help })));
    $('setup').replaceChildren(
      item(s.claude, 'Claude API key', s.claude ? `Assistants answer with ${state.me.model}.` : 'Set ANTHROPIC_API_KEY so assistants can answer. Get a key at console.anthropic.com.'),
      item(s.passwordSet, 'Dashboard password', s.passwordSet ? 'Set with UNDERSTUDY_PASSWORD.' : 'Set UNDERSTUDY_PASSWORD before putting this on a server. Until then the dashboard only opens on this computer.'),
      item(s.mail, 'Lead emails', s.mail ? 'New leads are emailed to each client.' : 'Optional. Set SMTP_HOST and MAIL_FROM to email leads to clients. Leads always show here.'),
      item(Boolean(s.publicUrl), 'Your address', s.publicUrl ? `People reach this at ${s.publicUrl}.` : 'Optional. Set UNDERSTUDY_PUBLIC_URL, like https://assistants.youragency.com, so emails link back here.'),
      item(cs.length > 0, 'Your first client', cs.length ? plural(cs.length, 'client') + ' added.' : 'Click Add client to make your first assistant.'),
    );
    view('v-home');
  }
  $('nav-home').addEventListener('click', home);

  // ---------- branding ----------
  let logo = null;
  $('nav-brand').addEventListener('click', () => {
    const f = $('v-brand');
    f.elements.namedItem('name').value = state.me.brand.name;
    f.elements.namedItem('colour').value = state.me.brand.colour;
    f.elements.namedItem('logo').value = '';
    logo = state.me.brand.logo || '';
    showLogo();
    $('brand-error').hidden = true;
    state.current = null;
    view('v-brand');
  });
  function showLogo() { $('logo-preview').hidden = !logo; $('logo-remove').hidden = !logo; if (logo) $('logo-preview').src = logo; }
  $('logo-remove').addEventListener('click', () => { logo = ''; $('v-brand').elements.namedItem('logo').value = ''; showLogo(); });
  $('v-brand').elements.namedItem('logo').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 200 * 1024) { $('brand-error').textContent = 'That logo is over 200 KB. Try a smaller file.'; $('brand-error').hidden = false; return; }
    const r = new FileReader();
    r.onload = () => { logo = r.result; showLogo(); };
    r.readAsDataURL(file);
  });
  $('v-brand').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const { brand } = await api('/brand', { method: 'PUT', body: { name: f.elements.namedItem('name').value, colour: f.elements.namedItem('colour').value, logo } });
      state.me.brand = brand;
      showBrand($('brand'), brand);
      toast('Branding saved.');
    } catch (err) { $('brand-error').textContent = err.message; $('brand-error').hidden = false; }
  });

  // ---------- add or edit a client ----------
  let editing = null;
  function clientForm(c) {
    editing = c ?? null;
    const f = $('v-client-form');
    f.reset();
    $('cf-title').textContent = c ? `Edit ${c.name}` : 'Add a client';
    $('cf-delete').hidden = !c;
    $('cf-error').hidden = true;
    const a = c?.assistant ?? {};
    f.elements.namedItem('name').value = c?.name ?? '';
    f.elements.namedItem('website').value = c?.website ?? '';
    f.elements.namedItem('a_name').value = a.name ?? '';
    f.elements.namedItem('a_colour').value = a.colour || state.me.brand.colour;
    f.elements.namedItem('a_own_colour').checked = Boolean(a.colour);
    f.elements.namedItem('a_greeting').value = a.greeting ?? '';
    f.elements.namedItem('a_notes').value = a.notes ?? '';
    f.elements.namedItem('a_leads').checked = a.collectLeads ?? true;
    f.elements.namedItem('a_lead_email').value = a.leadEmail ?? '';
    f.elements.namedItem('extra_sites').value = (c?.extraSites ?? []).join('\n');
    f.elements.namedItem('daily_limit').value = c?.dailyLimit ?? 300;
    f.elements.namedItem('paused').checked = Boolean(c?.paused);
    view('v-client-form');
    f.elements.namedItem('name').focus();
  }
  $('add-client').addEventListener('click', () => { state.current = null; clientForm(); });
  $('cf-cancel').addEventListener('click', () => (editing ? openClient(editing.id) : home()));
  $('v-client-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = {
      name: f.elements.namedItem('name').value, website: f.elements.namedItem('website').value,
      extraSites: f.elements.namedItem('extra_sites').value.split('\n').map((s) => s.trim()).filter(Boolean),
      dailyLimit: Number(f.elements.namedItem('daily_limit').value), paused: f.elements.namedItem('paused').checked,
      assistant: { name: f.elements.namedItem('a_name').value || `${f.elements.namedItem('name').value} Assistant`, greeting: f.elements.namedItem('a_greeting').value, notes: f.elements.namedItem('a_notes').value, collectLeads: f.elements.namedItem('a_leads').checked, leadEmail: f.elements.namedItem('a_lead_email').value, colour: f.elements.namedItem('a_own_colour').checked ? f.elements.namedItem('a_colour').value : '' },
    };
    try {
      const { client: c } = editing ? await api(`/clients/${editing.id}`, { method: 'PUT', body }) : await api('/clients', { method: 'POST', body });
      await refresh();
      toast(editing ? 'Saved.' : `${c.name} added. Next, teach the assistant about them.`);
      openClient(c.id, editing ? null : 'knowledge');
    } catch (err) { $('cf-error').textContent = err.message; $('cf-error').hidden = false; }
  });
  $('cf-delete').addEventListener('click', async () => {
    if (!editing || !confirm(`Delete ${editing.name}? Their assistant stops answering, and its pages, conversations and leads are deleted.`)) return;
    try { await api(`/clients/${editing.id}`, { method: 'DELETE' }); await refresh(); toast('Client deleted.'); home(); } catch (err) { toast(err.message); }
  });

  // ---------- one client ----------
  const TABS = { knowledge: 'What it knows', install: 'Install', conversations: 'Conversations', leads: 'Leads', report: 'Report', login: 'Client login' };
  const CLIENT_TABS = ['conversations', 'leads', 'report', 'install'];

  function openClient(id, tab) {
    state.current = id;
    const c = client();
    if (!c) return home();
    const tabs = state.me.role === 'client' ? CLIENT_TABS : Object.keys(TABS);
    state.tab = tabs.includes(tab) ? tab : (state.me.role === 'client' ? 'conversations' : c.sources.length ? 'conversations' : 'knowledge');
    $('c-name').textContent = state.me.role === 'client' ? c.assistant.name : c.name;
    $('c-meta').textContent = [c.website, c.paused ? 'Paused' : c.live ? 'Live' : 'Not answering yet: add what it knows', `${plural(c.month.chats, 'conversation')} and ${plural(c.month.leads, 'lead')} in the last 4 weeks`].filter(Boolean).join(' · ');
    $('c-edit').hidden = state.me.role === 'client';
    $('c-preview').href = `/chat/?c=${c.id}`;
    $('tabs').replaceChildren(...tabs.map((t) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(t === state.tab), onclick: () => openClient(id, t), text: TABS[t] })));
    $('tabs').setAttribute('role', 'tablist');
    for (const t of Object.keys(TABS)) $(`p-${t}`).hidden = t !== state.tab;
    view('v-client');
    ({ knowledge, install, conversations, leads, report, login })[state.tab](c);
  }
  $('c-edit').addEventListener('click', () => clientForm(client()));

  // What it knows
  function knowledge(c) {
    $('k-site-note').textContent = c.website ? `Understudy reads the public pages of ${c.website}, like a visitor would, and skips pages the site asks robots not to read. Read it again whenever the site changes.` : 'Add the client\'s website (Edit) to read its pages.';
    $('k-read').disabled = !c.website || c.crawl?.status === 'reading';
    const k = c.crawl;
    $('k-status').className = k?.status === 'failed' ? 'error' : 'mute';
    $('k-status').textContent = !k ? '' : k.status === 'reading' ? `Reading… ${plural(k.pages, 'page')} so far.` : k.status === 'done' ? `Read ${plural(k.pages, 'page')} on ${when(k.at)}.` : `Couldn't read the site: ${k.error}`;
    $('k-sources').replaceChildren(...c.sources.map((s) => el('li', {},
      el('div', { class: 'grow' }, el('strong', { text: s.label }), el('span', { class: 'mute', text: `${s.kind === 'site' ? plural(s.pages, 'page') : 'Pasted text'} · ${Math.round(s.chars / 1000)}k characters · added ${day(s.addedAt)}` })),
      el('button', { class: 'btn small danger', type: 'button', onclick: () => removeSource(c, s), text: 'Remove' }))));
    if (!c.sources.length) $('k-sources').append(el('li', { class: 'mute', text: 'Nothing yet. Read the website or add some text, and the assistant can start answering.' }));
    clearInterval(state.poll);
    if (k?.status === 'reading') state.poll = setInterval(async () => {
      await refresh();
      const now = client();
      if (state.tab !== 'knowledge' || now?.id !== c.id) return clearInterval(state.poll);
      if (now.crawl?.status !== 'reading') { clearInterval(state.poll); openClient(c.id, 'knowledge'); if (now.crawl?.status === 'done') toast(`Read ${plural(now.crawl.pages, 'page')}.`); }
      else $('k-status').textContent = `Reading… ${plural(now.crawl.pages, 'page')} so far.`;
    }, 2000);
  }
  $('k-read').addEventListener('click', async () => {
    const c = client();
    try { await api(`/clients/${c.id}/read-site`, { method: 'POST', body: { maxPages: Number($('k-pages').value) } }); await refresh(); openClient(c.id, 'knowledge'); } catch (e) { toast(e.message); }
  });
  $('k-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 500 * 1024) { toast('That file is too big. Split it into smaller parts.'); return; }
    const r = new FileReader();
    r.onload = () => { $('k-text').value = String(r.result); if (!$('k-label').value) $('k-label').value = file.name; };
    r.readAsText(file);
  });
  $('k-add').addEventListener('click', async () => {
    const c = client();
    $('k-error').hidden = true;
    try {
      await api(`/clients/${c.id}/sources`, { method: 'POST', body: { label: $('k-label').value, text: $('k-text').value } });
      $('k-label').value = ''; $('k-text').value = ''; $('k-file').value = '';
      await refresh(); openClient(c.id, 'knowledge'); toast('Added.');
    } catch (e) { $('k-error').textContent = e.message; $('k-error').hidden = false; }
  });
  async function removeSource(c, s) {
    if (!confirm(`Remove "${s.label}"? The assistant will stop using it.`)) return;
    try { await api(`/clients/${c.id}/sources/${s.id}`, { method: 'DELETE' }); await refresh(); openClient(c.id, 'knowledge'); } catch (e) { toast(e.message); }
  }

  // Install
  function install(c) {
    const base = state.me.setup?.publicUrl || location.origin;
    $('snippet').textContent = `<script src="${base}/widget.js" data-client="${c.id}" async></script>`;
    const sites = c.website ? [c.website, ...(c.extraSites ?? [])].join(', ') : 'no website yet';
    $('install-note').textContent = `The chat window only opens on ${sites}. Add other sites under Edit, More settings.`;
  }
  $('copy-snippet').addEventListener('click', () => navigator.clipboard?.writeText($('snippet').textContent).then(() => toast('Copied.'), () => toast('Select the line and copy it.')));

  // Conversations
  async function conversations(c) {
    $('conv-view').hidden = true;
    try {
      const { conversations: list, total } = await api(`/clients/${c.id}/conversations`);
      $('conv-note').textContent = `${plural(total, 'conversation')}. Conversations are deleted after ${state.me.setup?.keepDays ?? state.me.keepDays} days.`;
      $('conv-list').replaceChildren(...list.map((x) => el('li', {},
        el('button', { class: 'open', type: 'button', onclick: () => openConversation(c, x.id) }, el('strong', { text: x.first || '(no messages)' }), el('span', { class: 'mute', text: `${when(x.lastAt || x.startedAt)} · ${plural(x.messages, 'message')}${x.page ? ` · on ${x.page}` : ''}` })),
        x.lead ? el('span', { class: 'pill live', text: 'Lead' }) : null)));
      if (!list.length) $('conv-list').append(el('li', { class: 'mute', text: 'No conversations yet.' }));
    } catch (e) { toast(e.message); }
  }
  async function openConversation(c, id) {
    try {
      const { conversation: x } = await api(`/clients/${c.id}/conversations/${id}`);
      state.conv = x.id;
      $('conv-meta').textContent = `Started ${when(x.startedAt)}${x.page ? ` on ${x.page}` : ''}`;
      $('conv-log').replaceChildren(...x.messages.map((m) => el('li', { class: m.role, text: m.text })));
      $('conv-delete').hidden = state.me.role === 'client';
      $('conv-view').hidden = false;
      $('conv-view').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    } catch (e) { toast(e.message); }
  }
  $('conv-delete').addEventListener('click', async () => {
    const c = client();
    if (!confirm('Delete this conversation?')) return;
    try { await api(`/clients/${c.id}/conversations/${state.conv}`, { method: 'DELETE' }); conversations(c); } catch (e) { toast(e.message); }
  });

  // Leads
  const STATUSES = { new: 'New', contacted: 'Contacted', won: 'Won', closed: 'Closed' };
  async function leads(c) {
    try {
      const { leads: list } = await api(`/clients/${c.id}/leads`);
      $('leads-note').textContent = c.assistant.collectLeads ? (c.assistant.leadEmail && state.me.setup?.mail !== false ? `New leads are emailed to ${c.assistant.leadEmail}.` : 'New leads show here.') : 'This assistant doesn\'t take visitors\' details. Turn it on under Edit.';
      $('leads').replaceChildren(...list.map((l) => el('tr', {},
        el('td', { text: when(l.at) }),
        el('td', { text: l.name || '—' }),
        el('td', { class: 'mono', text: l.contact }),
        el('td', { text: l.need || '—' }),
        el('td', {}, el('select', { 'aria-label': 'Status', onchange: (e) => api(`/clients/${c.id}/leads/${l.id}`, { method: 'PATCH', body: { status: e.target.value } }).then(() => toast('Saved.'), (err) => toast(err.message)) },
          ...Object.entries(STATUSES).map(([v, t]) => el('option', { value: v, selected: v === l.status, text: t })))),
        el('td', {}, l.emailError ? el('span', { class: 'error', title: l.emailError, text: 'Email failed' }) : l.emailed ? el('span', { class: 'mute', text: 'Emailed' }) : null))));
      if (!list.length) $('leads').append(el('tr', {}, el('td', { colspan: '6', class: 'mute', text: 'No leads yet.' })));
    } catch (e) { toast(e.message); }
  }

  // Report
  async function report(c) {
    try {
      const { weeks } = await api(`/clients/${c.id}/report`);
      const max = Math.max(1, ...weeks.map((w) => w.chats));
      $('chart').replaceChildren(...weeks.map((w) => {
        const a = el('span', { class: 'bar' }); a.style.height = `${(w.chats / max) * 100}%`;
        const b = el('span', { class: 'bar leads' }); b.style.height = `${(w.leads / max) * 100}%`;
        return el('div', { class: 'col', title: `${w.week}: ${w.chats} conversations, ${w.leads} leads` }, a, b);
      }));
      $('chart').setAttribute('aria-label', `Conversations and leads for the last 12 weeks. ${weeks.reduce((s, w) => s + w.chats, 0)} conversations and ${weeks.reduce((s, w) => s + w.leads, 0)} leads in all.`);
      $('report').replaceChildren(...weeks.slice().reverse().map((w) => el('tr', {}, el('td', { text: mondayOf(w.week) }), el('td', { class: 'mono', text: w.chats }), el('td', { class: 'mono', text: w.messages }), el('td', { class: 'mono', text: w.leads }))));
    } catch (e) { toast(e.message); }
  }
  function mondayOf(isoWeek) {
    const [y, w] = isoWeek.split('-W').map(Number);
    const jan4 = new Date(Date.UTC(y, 0, 4));
    const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * 86400e3 + (w - 1) * 7 * 86400e3);
    return monday.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }

  // Client login
  function login(c) {
    $('pw-out').hidden = true;
    $('login-state').textContent = c.login ? `${c.name} has a login.` : `${c.name} doesn't have a login yet.`;
    $('pw-make').textContent = c.login ? 'Make a new password' : 'Create a password';
    $('pw-remove').hidden = !c.login;
  }
  $('pw-make').addEventListener('click', async () => {
    const c = client();
    if (c.login && !confirm('Make a new password? The old one stops working, and anyone signed in is signed out.')) return;
    try {
      const out = await api(`/clients/${c.id}/password`, { method: 'POST' });
      await refresh();
      login(client());
      $('pw-link').textContent = `${state.me.setup?.publicUrl || location.origin}${out.login}`;
      $('pw-value').textContent = out.password;
      $('pw-out').hidden = false;
    } catch (e) { toast(e.message); }
  });
  $('pw-remove').addEventListener('click', async () => {
    const c = client();
    if (!confirm(`Turn off ${c.name}'s login? They're signed out straight away.`)) return;
    try { await api(`/clients/${c.id}/password`, { method: 'DELETE' }); await refresh(); login(client()); toast('Login turned off.'); } catch (e) { toast(e.message); }
  });

  start();
})();
