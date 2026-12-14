'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { listSubscriptions } = require('../../src/main/subscriptions');

const DAY = 24 * 3600 * 1000;
const now = Date.UTC(2026, 11, 14);
let uid = 0;
const msg = (from, { bulk = true, seen = false, daysAgo = 1, account = 'a', messageId, subject = 'Hi' } = {}) => {
  uid += 1;
  return { id: `${account}|INBOX|${uid}`, messageId: messageId || `m${uid}@x`, from: { name: from.split('@')[0], address: from }, subject, bulk, flags: { seen }, date: now - daysAgo * DAY };
};

test('groups newsletters by sender, most mail first, and skips people and yourself', () => {
  const list = listSubscriptions([
    msg('deals@shop.test', { daysAgo: 1 }), msg('deals@shop.test', { daysAgo: 10 }), msg('Deals@Shop.test', { daysAgo: 20, seen: true }),
    msg('news@paper.test', { daysAgo: 2 }),
    msg('sara@client.test', { bulk: false }),
    msg('me@mine.test', { bulk: true })
  ], { mine: ['me@mine.test'], now });
  assert.deepStrictEqual(list.map(x => x.address), ['deals@shop.test', 'news@paper.test']);
  const d = list[0];
  assert.strictEqual(d.count, 3);
  assert.strictEqual(d.opened, 1);
  assert.strictEqual(d.neverOpened, false);
  assert.strictEqual(d.canUnsubscribe, true);
  assert.strictEqual(d.perMonth, 3);
  assert.ok(d.unsubscribeId.startsWith('a|INBOX|'));
});

test('a message in two folders counts once, and unread-only senders are "never opened"', () => {
  const a = msg('list@club.test', { messageId: 'same@x' });
  const b = { ...a, id: 'a|[Gmail]/All Mail|900' };
  const c = msg('list@club.test');
  const [x] = listSubscriptions([a, b, c], { now });
  assert.strictEqual(x.count, 2);
  assert.strictEqual(x.neverOpened, true);
});

test('shows what was done: unsubscribed, still sending after it, blocked, filtered', () => {
  const at = now - 10 * DAY;
  const list = listSubscriptions([
    msg('old@one.test', { daysAgo: 12 }),
    msg('stubborn@two.test', { daysAgo: 1 }),
    msg('noisy@three.test'),
    msg('promo@four.test')
  ], {
    now,
    unsubscribed: { 'old@one.test': { at, how: 'one-click' }, 'stubborn@two.test': { at, how: 'email' } },
    blocked: ['noisy@three.test'],
    rules: [{ field: 'from', contains: 'promo@four.test', action: 'move', folder: 'Newsletters', enabled: true }]
  });
  const by = Object.fromEntries(list.map(x => [x.address, x]));
  assert.strictEqual(by['old@one.test'].stillSending, false);
  assert.strictEqual(by['stubborn@two.test'].stillSending, true);
  assert.strictEqual(by['noisy@three.test'].blocked, true);
  assert.deepStrictEqual(by['promo@four.test'].filter, { action: 'move', folder: 'Newsletters' });
});

test('a sender that only looks like a newsletter is listed but has no unsubscribe link', () => {
  const [x] = listSubscriptions([msg('newsletter@brand.test', { bulk: false })], { now });
  assert.strictEqual(x.canUnsubscribe, false);
  assert.strictEqual(x.unsubscribeId, null);
});
