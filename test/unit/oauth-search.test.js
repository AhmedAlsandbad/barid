'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { resolveClient, BUILTIN_CLIENTS } = require('../../src/main/oauth');
const { parseSearchQuery } = require('../../src/main/account');

test('sign-in uses the person\'s own app ID when set, else the built-in one', () => {
  assert.strictEqual(resolveClient('microsoft', { clientId: ' mine ' }).clientId, 'mine');
  assert.strictEqual(resolveClient('microsoft', { clientId: '' }).clientId, BUILTIN_CLIENTS.microsoft.clientId);
  assert.strictEqual(resolveClient('google', null).clientId, BUILTIN_CLIENTS.google.clientId);
});

test('search operators become IMAP criteria', () => {
  const q = parseSearchQuery('from:ahmed@x.com has:attachment is:unread after:2026-01-01 invoice');
  assert.strictEqual(q.from, 'ahmed@x.com');
  assert.strictEqual(q.hasAttachment, true);
  assert.strictEqual(q.seen, false);
  assert.ok(q.since instanceof Date);
  assert.deepStrictEqual(q.or[0], { subject: 'invoice' });
  const plain = parseSearchQuery('hello world');
  assert.deepStrictEqual(plain.or[0], { subject: 'hello world' });
});

test('with: finds mail to or from one person', () => {
  const q = parseSearchQuery('with:far@client.test');
  assert.deepStrictEqual(q.or, [{ from: 'far@client.test' }, { to: 'far@client.test' }, { cc: 'far@client.test' }]);
  assert.strictEqual(q.text, undefined);
  const words = parseSearchQuery('with:far@client.test invoice');
  assert.strictEqual(words.text, 'invoice', 'other words still narrow it down');
});

const { muteKey } = require('../../src/main/service');
test('mute key ignores Re:/Fwd: prefixes', () => {
  assert.strictEqual(
    muteKey({ from: { address: 'a@x.com' }, subject: 'Re: Proposal' }),
    muteKey({ from: { address: 'a@x.com' }, subject: 'Proposal' }));
});

const { addTrackingPixel } = require('../../src/main/service');
test('tracking pixel is injected before </body>', () => {
  const out = addTrackingPixel('<p>hi</p></body>', 'https://track.x.com/', 'abc123');
  assert.ok(out.includes('https://track.x.com/p/abc123.gif'));
  assert.ok(out.indexOf('abc123.gif') < out.indexOf('</body>'));
});

const webApps = require('../../src/main/apps');
test('custom apps join the catalog and stay on their host', () => {
  webApps.setCustomApps([{ id: 'custom-1', name: 'CRM', url: 'https://crm.example.com/app' }]);
  const app = webApps.byId('custom-1');
  assert.ok(app && app.custom);
  assert.ok(webApps.belongs(app, 'https://crm.example.com/page'));
  assert.ok(!webApps.belongs(app, 'https://evil.example.com/page'));
  assert.ok(webApps.byId('trello'));
  webApps.setCustomApps([]);
});

const { classify } = require('../../src/main/smart');
test('smart inbox classification', () => {
  assert.equal(classify({ from: { address: 'sara@company.com' }, subject: 'Q3 plan' }), 'people');
  assert.equal(classify({ from: { address: 'no-reply@bank.com' }, subject: 'Statement' }), 'notifications');
  assert.equal(classify({ from: { address: 'hello@shop.com' }, subject: 'Sale', bulk: true }), 'newsletters');
  assert.equal(classify({ from: { address: 'newsletter@site.com' }, subject: 'Weekly' }), 'newsletters');
  assert.equal(classify({ from: { address: 'ahmed@x.com' }, subject: 'Your verification code' }), 'notifications');
});

test('search can leave senders out with -from:', () => {
  const { parseSearchQuery, notExcluded } = require('../../src/main/account');
  const q = parseSearchQuery('-from:news@shop.test -from:"Daily Digest" invoice');
  assert.deepStrictEqual(q.exclude.from, ['news@shop.test', 'daily digest']);
  assert.ok(!('exclude' in JSON.parse(JSON.stringify(q))), 'the server never sees the left-out part');
  assert.ok(q.or, 'the words still search');
  assert.ok(!notExcluded({ from: { address: 'news@shop.test' } }, q.exclude));
  assert.ok(!notExcluded({ from: { name: 'Daily Digest', address: 'x@y.test' } }, q.exclude));
  assert.ok(notExcluded({ from: { name: 'Sara', address: 'sara@client.test' } }, q.exclude));
  const only = parseSearchQuery('-from:news@shop.test');
  assert.deepStrictEqual(Object.keys(only), [], 'nothing else to ask the server, so the search takes everything and leaves them out');
});
