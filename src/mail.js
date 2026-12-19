// Sends email through your own mail server (SMTP), with nothing but Node.
// Used to send each new lead to the client.
//   SMTP_HOST, SMTP_PORT (465 for TLS, 587 for STARTTLS), SMTP_USER, SMTP_PASS, MAIL_FROM
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import os from 'node:os';

export class MailError extends Error {}

const oneLine = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
export const isEmail = (s) => /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/.test(String(s ?? '')) && String(s).length <= 254;

/** A header value, encoded if it isn't plain ASCII. */
export function encodeHeader(s) {
  s = oneLine(s);
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`;
}

/** The whole message, ready for DATA. Lines starting with a dot are doubled. */
export function buildMessage({ from, fromName, to, replyTo, subject, text, date = new Date(), id }) {
  const domain = from.split('@')[1] || 'localhost';
  const headers = [
    `From: ${fromName ? `${encodeHeader(fromName)} ` : ''}<${from}>`,
    `To: <${to}>`,
    ...(replyTo ? [`Reply-To: <${replyTo}>`] : []),
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${id ?? crypto.randomBytes(12).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ];
  const body = Buffer.from(String(text).replace(/\r?\n/g, '\r\n')).toString('base64').replace(/.{76}/g, '$&\r\n');
  return `${headers.join('\r\n')}\r\n\r\n${body}`.replace(/^\./gm, '..');
}

/** Reads SMTP replies line by line from a socket. */
function replies(socket) {
  let buf = '';
  let cur = [];
  const waiting = [];
  const ready = [];
  let failed = null;
  const flush = () => {
    let i;
    while ((i = buf.indexOf('\r\n')) !== -1 || (i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + (buf[i] === '\r' ? 2 : 1));
      cur.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        const done = { code: Number(line.slice(0, 3)), text: cur.join('\n') };
        cur = [];
        if (waiting.length) waiting.shift().resolve(done); else ready.push(done);
      }
    }
  };
  const onData = (d) => { buf += d.toString('utf8'); flush(); };
  const onErr = (e) => { failed = e; while (waiting.length) waiting.shift().reject(e); };
  socket.on('data', onData);
  socket.on('error', onErr);
  socket.on('close', () => onErr(new MailError('The mail server closed the connection.')));
  return {
    next: () => ready.length ? Promise.resolve(ready.shift()) : failed ? Promise.reject(failed) : new Promise((resolve, reject) => waiting.push({ resolve, reject })),
    detach: () => { socket.off('data', onData); socket.off('error', onErr); },
  };
}

/**
 * Sends one email. `config` is { host, port, user, pass, from, fromName, secure }.
 * secure: 'tls' (port 465), 'starttls' (587, the default) or 'none' (testing only).
 */
export async function sendMail(config, message, { timeout = 20000 } = {}) {
  const { host, port = 587, user, pass, from } = config;
  const secure = config.secure ?? (Number(port) === 465 ? 'tls' : 'starttls');
  if (!host || !isEmail(from) || !isEmail(message.to)) throw new MailError('Mail isn\'t set up: check SMTP_HOST and MAIL_FROM, and the client\'s email.');
  let socket = await new Promise((resolve, reject) => {
    const s = secure === 'tls' ? tls.connect({ host, port: Number(port), servername: host }) : net.connect({ host, port: Number(port) });
    s.setTimeout(timeout, () => s.destroy(new MailError('The mail server took too long to answer.')));
    s.once(secure === 'tls' ? 'secureConnect' : 'connect', () => resolve(s));
    s.once('error', (e) => reject(new MailError(`Couldn't connect to the mail server: ${e.message}`)));
  });
  let r = replies(socket);
  const expect = async (codes, what) => {
    const res = await r.next();
    if (!codes.includes(res.code)) throw new MailError(`The mail server refused ${what}: ${res.text.split('\n').pop()}`);
    return res;
  };
  const cmd = (line, codes, what) => { socket.write(`${line}\r\n`); return expect(codes, what); };
  const me = oneLine(os.hostname()).replace(/[^A-Za-z0-9.-]/g, '') || 'understudy';
  try {
    await expect([220], 'the connection');
    let ehlo = await cmd(`EHLO ${me}`, [250], 'EHLO');
    if (secure === 'starttls') {
      if (!/STARTTLS/i.test(ehlo.text)) throw new MailError('The mail server doesn\'t offer STARTTLS. Use port 465, or a server that encrypts mail.');
      await cmd('STARTTLS', [220], 'STARTTLS');
      r.detach();
      socket = await new Promise((resolve, reject) => {
        const s = tls.connect({ socket, servername: host }, () => resolve(s));
        s.once('error', (e) => reject(new MailError(`Couldn't encrypt the connection: ${e.message}`)));
      });
      socket.setTimeout(timeout, () => socket.destroy(new MailError('The mail server took too long to answer.')));
      r = replies(socket);
      ehlo = await cmd(`EHLO ${me}`, [250], 'EHLO');
    }
    if (user) {
      const token = Buffer.from(`\0${user}\0${pass ?? ''}`).toString('base64');
      await cmd(`AUTH PLAIN ${token}`, [235], 'the user name and password');
    }
    await cmd(`MAIL FROM:<${from}>`, [250], 'the sender');
    await cmd(`RCPT TO:<${message.to}>`, [250, 251], 'the recipient');
    await cmd('DATA', [354], 'the message');
    socket.write(buildMessage({ ...message, from, fromName: config.fromName }) + '\r\n.\r\n');
    await expect([250], 'the message');
    socket.write('QUIT\r\n');
  } finally {
    setTimeout(() => socket.destroy(), 200).unref();
  }
}

/** Mail settings from the environment, or null if mail isn't set up. */
export function mailFromEnv(env) {
  if (!env.SMTP_HOST || !env.MAIL_FROM) return null;
  return { host: env.SMTP_HOST, port: Number(env.SMTP_PORT) || 587, user: env.SMTP_USER || '', pass: env.SMTP_PASS || '', from: env.MAIL_FROM, secure: env.SMTP_SECURE || undefined };
}
