import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, checkPassword, sessions, readCookie, limiter, newPassword } from '../src/auth.js';

test('checks passwords against their hashes', () => {
  const h = hashPassword('open sesame');
  assert.ok(h.startsWith('scrypt$'));
  assert.ok(checkPassword('open sesame', h));
  assert.ok(!checkPassword('open sesamE', h));
  assert.ok(!checkPassword('x', 'not a hash'));
});

test('new passwords are four groups of four', () => {
  assert.match(newPassword(), /^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/);
  assert.notEqual(newPassword(), newPassword());
});

test('sessions can\'t be forged and run out', () => {
  let t = 1000;
  const s = sessions(Buffer.from('secret'), { days: 1, now: () => t });
  const token = s.make('client:abc', 3);
  assert.deepEqual(s.read(token), { who: 'client:abc', version: 3 });
  const [body] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ w: 'agency', v: 0, e: t + 1e9 })).toString('base64url');
  assert.equal(s.read(`${forged}.${token.split('.')[1]}`), null);
  assert.equal(sessions(Buffer.from('other')).read(token), null);
  assert.equal(s.read(body), null);
  t += 2 * 86400e3;
  assert.equal(s.read(token), null);
});

test('reads cookies and limits attempts', () => {
  assert.equal(readCookie('a=1; understudy_session=x.y; b=2', 'understudy_session'), 'x.y');
  let t = 0;
  const l = limiter({ max: 2, windowMs: 1000, now: () => t });
  assert.ok(l.take('ip'));
  assert.ok(l.take('ip'));
  assert.ok(!l.take('ip'));
  assert.ok(l.take('other'));
  t = 1500;
  assert.ok(l.take('ip'));
});
