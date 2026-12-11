'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { groupThreads, normalizeSubject } = require('../../src/main/threads');

const msg = (id, extra) => ({ id, accountId: 'a', subject: 'Hello', date: 0, flags: {}, from: { address: 'x@y.z' }, ...extra });

test('normalizeSubject drops reply and forward prefixes, English and Arabic', () => {
  assert.strictEqual(normalizeSubject('Re: RE: Fwd: Quote'), 'quote');
  assert.strictEqual(normalizeSubject('رد: عرض السعر'), 'عرض السعر');
  assert.strictEqual(normalizeSubject('[team] Re: Plan'), 'plan');
});

test('messages joined by References become one conversation', () => {
  const t = groupThreads([
    msg('1', { messageId: '<a@x>', date: 1 }),
    msg('2', { messageId: '<b@x>', inReplyTo: '<a@x>', subject: 'Re: Hello', date: 2, flags: { seen: false } }),
    msg('3', { messageId: '<c@x>', references: ['<a@x>', '<b@x>'], subject: 'Re: Hello', date: 3, flags: { seen: true } })
  ]);
  assert.strictEqual(t.length, 1);
  assert.strictEqual(t[0].count, 3);
  assert.strictEqual(t[0].latestId, '3');
  assert.strictEqual(t[0].unread, 2, 'two of the three are unread');
});

test('Gmail thread ids group messages even without headers', () => {
  const t = groupThreads([msg('1', { gmThreadId: '99', date: 1 }), msg('2', { gmThreadId: '99', subject: 'Other', date: 2 })]);
  assert.strictEqual(t.length, 1);
});

test('different accounts never share a conversation', () => {
  const t = groupThreads([msg('1', { messageId: '<a@x>' }), msg('2', { accountId: 'b', inReplyTo: '<a@x>', subject: 'Re: Hello' })]);
  assert.strictEqual(t.length, 2);
});

test('same subject without Re: stays separate', () => {
  const t = groupThreads([msg('1', { date: 1 }), msg('2', { date: 2 })]);
  assert.strictEqual(t.length, 2);
  assert.strictEqual(t[0].latestId, '2', 'newest first');
});
