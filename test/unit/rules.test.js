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
