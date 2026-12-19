// The chat window visitors see inside a client's website.
(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const id = String(params.get('c') || '');
  const page = String(params.get('page') || '').slice(0, 300);
  const demo = location.hash === '#demo';
  const key = `understudy:${id}`;
  let conversation = null;
  let busy = false;
  let reply = null; // sends a message, resolves { reply, conversation }

  try { conversation = sessionStorage.getItem(key); } catch { /* storage blocked */ }

  function add(kind, text) {
    const li = document.createElement('li');
    li.className = `msg ${kind}`;
    li.textContent = text;
    $('log').append(li);
    $('log').scrollTop = $('log').scrollHeight;
    return li;
  }
  function typing() {
    const li = document.createElement('li');
    li.className = 'msg bot';
    li.setAttribute('aria-label', 'Typing');
    const dots = document.createElement('span');
    dots.className = 'typing';
    dots.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
    li.append(dots);
    $('log').append(li);
    $('log').scrollTop = $('log').scrollHeight;
    return li;
  }
  function textOn(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#14101F' : '#FFFFFF';
  }
  function look(w) {
    $('name').textContent = w.name;
    $('business').textContent = w.business;
    $('avatar').textContent = (w.name || '?').trim().charAt(0).toUpperCase();
    document.title = `Chat with ${w.business}`;
    if (/^#[0-9a-fA-F]{6}$/.test(w.colour)) {
      document.documentElement.style.setProperty('--c', w.colour);
      document.documentElement.style.setProperty('--on-c', textOn(w.colour));
    }
  }

  $('close').addEventListener('click', () => {
    if (window.parent !== window) window.parent.postMessage({ understudy: 'close' }, '*');
  });
  $('text').addEventListener('input', () => {
    const t = $('text');
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight, 120)}px`;
  });
  $('text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); }
  });
  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const message = $('text').value.trim();
    if (!message || busy || !reply) return;
    busy = true;
    $('send').disabled = true;
    add('you', message);
    $('text').value = '';
    $('text').style.height = 'auto';
    const dots = typing();
    try {
      const out = await reply(message);
      conversation = out.conversation;
      try { sessionStorage.setItem(key, conversation); } catch { /* fine */ }
      dots.remove();
      add('bot', out.reply);
    } catch (err) {
      dots.remove();
      add('error', err.message);
    } finally {
      busy = false;
      $('send').disabled = false;
      $('text').focus();
    }
  });

  async function startLive() {
    if (!/^[a-f0-9]{10}$/.test(id)) { add('error', 'This chat window is missing its assistant.'); return; }
    let w;
    try {
      const res = await fetch(`/api/widget/${id}`);
      w = await res.json();
      if (!res.ok) throw new Error(w.error || 'This assistant isn\'t available.');
    } catch (e) { add('error', e.message || 'Couldn\'t load the assistant. Please try again.'); return; }
    look(w);
    add('bot', w.greeting);
    if (!w.available) { add('note', 'The assistant isn\'t answering right now. Please use the contact details on this website.'); $('send').disabled = true; return; }
    reply = async (message) => {
      const res = await fetch(`/api/chat/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Understudy': '1' }, body: JSON.stringify({ conversation, message, page }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Sorry, something went wrong. Please try again.');
      return data;
    };
  }

  async function startDemo() {
    $('demo-note').hidden = false;
    const [{ Index }, example] = await Promise.all([import('../shared/knowledge.js'), import('../demo/example.js')]);
    look(example.WIDGET);
    add('bot', example.WIDGET.greeting);
    const index = new Index(example.PASSAGES);
    const state = { askedForDetails: false };
    reply = async (message) => {
      await new Promise((r) => setTimeout(r, 500));
      return { conversation: 'demo', reply: example.demoReply(index, message, state) };
    };
  }

  (demo ? startDemo() : startLive()).catch((e) => add('error', e.message));
})();
