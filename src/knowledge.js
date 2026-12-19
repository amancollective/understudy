// Turns web pages and pasted text into short passages, and finds the passages
// that best answer a question. Plain JavaScript with no Node imports, so the
// demo page can use it in the browser too.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', hellip: '...', pound: '£', euro: '€', copy: '©' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

/**
 * The readable text of an HTML page, with its title and the links on it.
 * Leaves out scripts, styles, menus, headers and footers, which repeat on every page.
 */
export function readHtml(html, baseUrl) {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';
  const links = [];
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const href = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
    try { if (baseUrl) links.push(new URL(href, baseUrl).href); } catch { /* not a link */ }
  }
  let body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|nav|header|footer|form)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head\s*>/i, ' ');
  const main = /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(body);
  if (main && main[1].replace(/<[^>]+>/g, '').trim().length > 200) body = main[1];
  const text = decodeEntities(body
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/?(p|div|section|article|li|ul|ol|h[1-6]|tr|table|dt|dd|blockquote|pre)\b[^>]*>/gi, '\n')
    .replace(/<(td|th)\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text, links };
}

/** Splits text into passages of about `size` characters, on paragraph and sentence breaks. */
export function chunk(text, size = 900) {
  const paras = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const out = [];
  let cur = '';
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  for (const p of paras) {
    if (p.length > size) {
      push();
      let piece = '';
      for (const s of p.split(/(?<=[.!?])\s+/)) {
        if ((piece + ' ' + s).length > size && piece) { out.push(piece.trim()); piece = ''; }
        piece += (piece ? ' ' : '') + (s.length > size ? s.slice(0, size) : s);
      }
      if (piece.trim()) out.push(piece.trim());
      continue;
    }
    if ((cur + '\n' + p).length > size) push();
    cur += (cur ? '\n' : '') + p;
  }
  push();
  return out;
}

const STOP = new Set('a an and are as at be but by can do does for from have how i if in is it me my of on or our so that the their them there they this to us was we what when where which who why will with you your yours am im ive id dont do did get got any some about just'.split(' '));

/** Lower-case words with simple endings taken off, so "callouts" finds "callout". */
export function words(text) {
  return String(text).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9£$€]+/).filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s)$/, '').replace(/(.{4,})e$/, '$1') : w));
}

/**
 * A searchable set of passages. Each passage is { text, title, url }.
 * Scores with BM25, the ranking most search engines started from.
 */
export class Index {
  constructor(passages = []) {
    this.passages = passages;
    this.docs = passages.map((p) => words(`${p.title ?? ''} ${p.title ?? ''} ${p.text}`));
    this.df = new Map();
    for (const d of this.docs) for (const w of new Set(d)) this.df.set(w, (this.df.get(w) ?? 0) + 1);
    this.avg = this.docs.reduce((a, d) => a + d.length, 0) / (this.docs.length || 1);
  }

  /** The best `limit` passages for a question, most relevant first, each with its score. */
  search(question, limit = 6) {
    const q = [...new Set(words(question))];
    const N = this.docs.length;
    const scored = [];
    this.docs.forEach((d, i) => {
      if (!d.length) return;
      const tf = new Map();
      for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
      let score = 0;
      for (const w of q) {
        const f = tf.get(w);
        if (!f) continue;
        const n = this.df.get(w);
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        score += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.length / this.avg));
      }
      if (score > 0) scored.push({ ...this.passages[i], score });
    });
    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}

/** Passages for a question, joined until `budget` characters. */
export function contextFor(index, question, { limit = 6, budget = 7000 } = {}) {
  const out = [];
  let used = 0;
  for (const p of index.search(question, limit)) {
    if (used + p.text.length > budget) break;
    out.push(p);
    used += p.text.length;
  }
  return out;
}
