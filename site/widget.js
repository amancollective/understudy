// The one line a client pastes on their website:
//   <script src="https://assistants.youragency.com/widget.js" data-client="abc123def4" async></script>
// It adds a chat button in the corner. The chat itself runs in a frame from your
// Understudy server, so the client's site never sees the conversation and can't change it.
(() => {
  const me = document.currentScript || document.querySelector('script[src*="widget.js"][data-client]');
  if (!me || window.__understudy) return;
  window.__understudy = true;
  const id = String(me.getAttribute('data-client') || '');
  const demo = me.hasAttribute('data-demo');
  if (!demo && !/^[a-f0-9]{10}$/.test(id)) { console.warn('Understudy: data-client is missing or wrong on the widget script.'); return; }
  const base = new URL('.', new URL(me.src, location.href).href);
  const origin = base.origin;
  const side = me.getAttribute('data-position') === 'left' ? 'left' : 'right';
  const label = me.getAttribute('data-label') || 'Chat with us';

  // Dark text on light brand colours, white on dark ones.
  const textOn = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#14101F' : '#FFFFFF';
  };
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;bottom:20px;${side}:20px;z-index:2147483000;`;
  const root = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : host;
  const style = document.createElement('style');
  style.textContent = `
    button{all:unset;box-sizing:border-box;cursor:pointer;display:flex;align-items:center;gap:10px;height:56px;padding:0 20px 0 16px;border-radius:28px;background:var(--c,#7A5CFF);color:#fff;font:600 15px/1 system-ui,-apple-system,Segoe UI,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.22);}
    button:focus-visible{outline:3px solid #000;outline-offset:3px;}
    svg{width:24px;height:24px;flex:none;}
    .frame{position:absolute;bottom:72px;${side}:0;width:min(380px,calc(100vw - 32px));height:min(600px,calc(100vh - 110px));border:0;border-radius:16px;box-shadow:0 12px 48px rgba(0,0,0,.28);background:#fff;}
    @media (max-width:480px){.frame{position:fixed;inset:0;width:100vw;height:100vh;border-radius:0;}}
    [hidden]{display:none!important;}`;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';
  const text = document.createElement('span');
  text.textContent = label;
  btn.append(text);
  let frame = null;
  const toggle = (open) => {
    if (open && !frame) {
      frame = document.createElement('iframe');
      frame.className = 'frame';
      frame.title = label;
      frame.src = new URL(`chat/?c=${encodeURIComponent(id)}&page=${encodeURIComponent(location.pathname)}${demo ? '#demo' : ''}`, base).href;
      frame.setAttribute('allow', '');
      root.append(frame);
    }
    if (frame) frame.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    text.textContent = open ? 'Close chat' : label;
  };
  btn.addEventListener('click', () => toggle(btn.getAttribute('aria-expanded') !== 'true'));
  window.addEventListener('message', (e) => {
    if (e.origin !== origin || !frame || e.source !== frame.contentWindow) return;
    if (e.data && e.data.understudy === 'close') { toggle(false); btn.focus(); }
  });
  const colour = demo ? Promise.resolve({ colour: me.getAttribute('data-colour') }) : fetch(new URL(`api/widget/${id}`, base)).then((r) => (r.ok ? r.json() : null));
  colour.then((w) => {
    if (!w) return;
    if (!/^#[0-9a-fA-F]{6}$/.test(w.colour)) return;
    btn.style.background = w.colour;
    btn.style.color = textOn(w.colour);
  }).catch(() => {});
  root.append(style, btn);
  (document.body || document.documentElement).append(host);
})();
