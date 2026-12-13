'use strict';
const test = require('node:test');
const assert = require('node:assert');
const rules = require('../../src/main/rules');

const msg = (id, from, subject, extra = {}) => ({ id, from: { name: from.split('@')[0], address: from }, to: [{ address: 'me@x.com' }], subject, flags: {}, ...extra });

test('a rule cleans itself up', () => {
  const r = rules.clean({ field: 'nonsense', action: 'move', contains: '  salla ' });
  assert.equal(r.field, 'from');
  assert.equal(r.action, 'archive', 'a move with no folder becomes archive');
  assert.equal(r.contains, 'salla');
  assert.ok(r.id);
});

test('rules match sender, subject and recipients without caring about case', () => {
  const m = msg('a', 'orders@Salla.sa', 'New ORDER #4');
  assert.ok(rules.matches(rules.clean({ field: 'from', contains: 'salla.sa' }), m, 'p'));
  assert.ok(rules.matches(rules.clean({ field: 'subject', contains: 'new order' }), m, 'p'));
  assert.ok(rules.matches(rules.clean({ field: 'to', contains: 'me@x' }), m, 'p'));
  assert.ok(!rules.matches(rules.clean({ field: 'from', contains: 'zoho' }), m, 'p'));
  assert.ok(!rules.matches(rules.clean({ field: 'from', contains: 'salla', accountId: 'w' }), m, 'p'), 'a rule for another account');
  assert.ok(!rules.matches(rules.clean({ field: 'from', contains: 'salla', enabled: false }), m, 'p'), 'a rule that is off');
});

test('the first rule that moves a message wins; read and star add up', () => {
  const list = [
    rules.clean({ id: '1', field: 'from', contains: 'salla', action: 'move', folder: 'Store' }),
    rules.clean({ id: '2', field: 'subject', contains: 'order', action: 'trash' }),
    rules.clean({ id: '3', field: 'subject', contains: 'order', action: 'read' })
  ];
  const p = rules.plan(list, [msg('a', 'orders@salla.sa', 'New order'), msg('b', 'x@y.com', 'Your order', { flags: { seen: true } }), msg('c', 'z@y.com', 'Hello')], 'p');
  assert.deepEqual(p.moves.get('Store'), ['a']);
  assert.deepEqual(p.moves.get('\\Trash'), ['b']);
  assert.deepEqual(p.read, ['a'], 'b is already read');
  assert.equal(p.star.length, 0);
});

test('a Delete rule that would catch almost anything counts as too broad', () => {
  const t = (field, contains) => rules.tooBroad(rules.clean({ field, contains, action: 'trash' }), ['me@x.com']);
  assert.ok(t('from', 'a'), 'one letter');
  assert.ok(t('from', '.com'), 'a piece of every address');
  assert.ok(t('from', 'gmail.com'));
  assert.ok(t('to', 'me@x'), 'your own address on a "to" rule');
  assert.ok(!t('from', 'news@shop.example'), 'a real sender is fine');
  assert.ok(!t('subject', 'weekly digest'));
  assert.ok(!rules.tooBroad(rules.clean({ field: 'from', contains: 'a', action: 'archive' })), 'only Delete rules are checked');
});

test('a Delete rule that caught every one of many new emails is flagged', () => {
  const r = rules.clean({ field: 'subject', contains: 'e', action: 'trash' });
  const many = ['a', 'b', 'c', 'd', 'e'].map(id => msg(id, `${id}@site${id}.com`, 'hello there'));
  assert.ok(rules.caughtEverything(r, many, 'p'));
  assert.ok(!rules.caughtEverything(r, many.slice(0, 3), 'p'), 'too few emails to tell');
  const narrow = rules.clean({ field: 'from', contains: 'a@sitea.com', action: 'trash' });
  assert.ok(!rules.caughtEverything(narrow, many, 'p'));
  const oneSender = ['a', 'b', 'c', 'd', 'e'].map(id => msg(id, 'deals@shop.example', 'sale'));
  assert.ok(!rules.caughtEverything(rules.clean({ field: 'from', contains: 'shop.example', action: 'trash' }), oneSender, 'p'), 'a real rule for one noisy sender');
});

test('a paused rule keeps its note until it is turned back on', () => {
  assert.equal(rules.clean({ contains: 'x', enabled: false, pausedReason: 'too-broad' }).pausedReason, 'too-broad');
  assert.equal(rules.clean({ contains: 'x', enabled: true, pausedReason: 'too-broad' }).pausedReason, undefined);
});
