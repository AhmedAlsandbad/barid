'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ar = require('../../src/main/autoreply');

const me = 'me@home.test';
const base = { on: true, since: 1000, message: 'Away' };
const msg = (over = {}) => ({ from: { name: 'Sara', address: 'sara@client.test' }, to: [{ address: me }], cc: [], date: 5000, subject: 'Hi', messageId: '<m1@x>', ...over });
const why = (m, over = {}) => ar.skipReason(m, { ar: base, accountId: 'a1', own: [me], contacts: {}, now: 10000, ...over });

test('automatic replies: who gets one', () => {
  assert.strictEqual(why(msg()), '');
  assert.strictEqual(why(msg(), { ar: { ...base, on: false } }), 'off');
  assert.strictEqual(why(msg(), { ar: { ...base, message: '  ' } }), 'off');
  assert.strictEqual(why(msg({ bulk: true })), 'list');
  assert.strictEqual(why(msg({ auto: true })), 'automatic');
  assert.strictEqual(why(msg({ from: { address: 'no-reply@shop.test' } })), 'robot');
  assert.strictEqual(why(msg({ from: { address: 'MAILER-DAEMON@x.test' } })), 'robot');
  assert.strictEqual(why(msg({ from: { address: me } })), 'from me');
  assert.strictEqual(why(msg({ to: [{ address: 'other@x.test' }] })), 'not to me');
  assert.strictEqual(why(msg({ to: [], cc: [{ address: me }] })), '', 'cc counts');
  assert.strictEqual(why(msg({ date: 500 })), 'older');
  assert.strictEqual(why(msg(), { last: 10000 - 864e5 }), 'recent');
  assert.strictEqual(why(msg(), { last: 10000 - 5 * 864e5 }), '');
  assert.strictEqual(why(msg(), { ar: { ...base, onlyContacts: true } }), 'not a contact');
  assert.strictEqual(why(msg(), { ar: { ...base, onlyContacts: true }, contacts: { 'sara@client.test': {} } }), '');
  assert.strictEqual(why(msg(), { ar: { ...base, accountIds: ['a2'] } }), 'account');
  assert.strictEqual(why(msg(), { ar: { ...base, end: 9000 } }), 'off', 'after the end date');
  assert.strictEqual(why(msg(), { ar: { ...base, start: 20000 } }), 'off', 'before the start date');
});

test('automatic replies: the reply itself', () => {
  const r = ar.buildReply(msg({ subject: 'Automatic reply: Quote', references: ['<m0@x>'] }), { ...base, message: 'Away\n<soon>' }, { name: 'Me', address: me });
  assert.strictEqual(r.subject, 'Automatic reply: Quote', 'no double prefix');
  assert.deepStrictEqual(r.references, ['<m0@x>', '<m1@x>']);
  assert.strictEqual(r.inReplyTo, '<m1@x>');
  assert.strictEqual(r.headers['Auto-Submitted'], 'auto-replied');
  assert.match(r.html, /Away<br>&lt;soon&gt;/);
  assert.strictEqual(ar.buildReply(msg(), { ...base, subject: 'Away' }, { address: me }).subject, 'Away');
  assert.deepStrictEqual(Object.keys(ar.prune({ a: 1, b: Date.now() })), ['b']);
});
