import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { sendMail, buildMessage, encodeHeader, isEmail } from '../src/mail.js';

/** A pretend mail server that records what it's sent. */
async function fakeSmtp() {
  const got = { lines: [], data: '' };
  const server = net.createServer((s) => {
    let inData = false;
    let buf = '';
    s.write('220 fake ESMTP\r\n');
    s.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; s.write('250 queued\r\n'); } else got.data += `${line}\n`;
          continue;
        }
        got.lines.push(line);
        if (/^EHLO/.test(line)) s.write('250-fake\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH PLAIN/.test(line)) s.write(Buffer.from(line.slice(11), 'base64').toString() === '\0user\0pass' ? '235 ok\r\n' : '535 no\r\n');
        else if (/^MAIL FROM|^RCPT TO/.test(line)) s.write('250 ok\r\n');
        else if (line === 'DATA') { inData = true; s.write('354 go\r\n'); }
        else if (line === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { got, port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

test('sends a message', async () => {
  const smtp = await fakeSmtp();
  try {
    await sendMail({ host: '127.0.0.1', port: smtp.port, user: 'user', pass: 'pass', from: 'leads@agency.example', fromName: 'Northlight Digital', secure: 'none' },
      { to: 'office@kemp.example', subject: 'New lead: leaking pipe', text: 'Name: Sam\n.dot line', replyTo: 'sam@visitor.example' });
    assert.ok(smtp.got.lines.includes('MAIL FROM:<leads@agency.example>'));
    assert.ok(smtp.got.lines.includes('RCPT TO:<office@kemp.example>'));
    assert.match(smtp.got.data, /^Subject: New lead: leaking pipe$/m);
    assert.match(smtp.got.data, /^Reply-To: <sam@visitor.example>$/m);
    const body = smtp.got.data.split('\n\n')[1].replace(/\n/g, '');
    assert.equal(Buffer.from(body, 'base64').toString(), 'Name: Sam\r\n.dot line');
  } finally { await smtp.close(); }
});

test('reports a refused password', async () => {
  const smtp = await fakeSmtp();
  try {
    await assert.rejects(sendMail({ host: '127.0.0.1', port: smtp.port, user: 'user', pass: 'wrong', from: 'a@b.example', secure: 'none' }, { to: 'c@d.example', subject: 's', text: 't' }), /user name and password/);
  } finally { await smtp.close(); }
});

test('refuses STARTTLS-less servers unless told otherwise', async () => {
  const smtp = await fakeSmtp();
  try {
    await assert.rejects(sendMail({ host: '127.0.0.1', port: smtp.port, from: 'a@b.example' }, { to: 'c@d.example', subject: 's', text: 't' }), /STARTTLS/);
  } finally { await smtp.close(); }
});

test('keeps headers on one line', () => {
  const m = buildMessage({ from: 'a@b.example', to: 'c@d.example', subject: 'Hi\r\nBcc: evil@x.example', text: 'x' });
  assert.doesNotMatch(m, /^Bcc:/m);
  assert.equal(encodeHeader('Café'), '=?UTF-8?B?Q2Fmw6k=?=');
  assert.ok(isEmail('a@b.co'));
  assert.ok(!isEmail('a@b'));
  assert.ok(!isEmail('a b@c.d'));
});
