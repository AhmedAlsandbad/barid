'use strict';
// The audit's critical cases: drafts are kept per draft, Send now tells sent from cancelled,
// follow-ups never get lost or doubled, and replies are found by their headers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MailService, isReplyTo } = require('../../src/main/service');

const plainCrypto = { encrypt: s => s, decrypt: s => s };
const service = () => new MailService({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'barid-rel-')), crypto: plainCrypto });

test('sending one email never removes another email\'s saved draft', async () => {
  const svc = service();
  svc.saveComposeDraft({ draftId: 'A', subject: 'first' });
  svc.saveComposeDraft({ draftId: 'B', subject: 'second' });
  svc.clearComposeDraft('A'); // A was sent
  const kept = svc.settings().composeDrafts;
  assert.deepStrictEqual(Object.keys(kept), ['B']);
  assert.strictEqual(kept.B.subject, 'second');
  await svc.close();
});

test('two windows keep two drafts, and a newer save of one replaces only that one', async () => {
  const svc = service();
  svc.saveComposeDraft({ draftId: 'A', subject: 'A1' });
  svc.saveComposeDraft({ draftId: 'B', subject: 'B1' });
  svc.saveComposeDraft({ draftId: 'A', subject: 'A2' });
  const d = svc.settings().composeDrafts;
  assert.strictEqual(d.A.subject, 'A2');
  assert.strictEqual(d.B.subject, 'B1');
  await svc.close();
});

test('Send now on an email cancelled while it waited its turn says it is gone, not sent', async () => {
  const svc = service();
  svc.config.set('accounts', [{ id: 'acc', email: 'me@x.test' }]);
  svc.config.set('outbox', { q1: { id: 'q1', at: Date.now() + 60e3, draft: { accountId: 'acc', to: [{ address: 'a@x.test' }] } } });
  // the runner is busy; while it is, the email is cancelled
  let release;
  svc._outboxRun = new Promise(r => { release = r; });
  const pending = svc.sendScheduledNow('q1');
  svc.cancelScheduled('q1');
  release();
  svc._outboxRun = null;
  const r = await pending;
  assert.strictEqual(r.state, 'gone');
  await svc.close();
});

test('Send now with the sending account removed refuses and keeps the email', async () => {
  const svc = service();
  svc.config.set('accounts', []);
  svc.config.set('outbox', { q2: { id: 'q2', at: Date.now(), stopped: true, error: 'The account this was sending from was removed.', draft: { accountId: 'gone' } } });
  await assert.rejects(svc.sendScheduledNow('q2'), /removed/);
  assert.ok(svc._outbox().q2 && svc._outbox().q2.error);
  await svc.close();
});

test('follow-ups: one check at a time, a reminder added meanwhile survives, offline keeps it', async () => {
  const svc = service();
  const old = { accountId: 'acc', subject: 'Quote', messageId: '<m1@x>', to: ['client@x.test'], sentAt: 1, at: 1 };
  svc.config.set('followUps', { f1: old });
  let calls = 0;
  svc.search = async () => { calls++; svc.config.set('followUps', { ...svc.config.get('followUps'), f2: { ...old, at: Date.now() + 864e5 } }); throw new Error('offline'); };
  const reminders = [];
  svc.on('follow-up', f => reminders.push(f));
  await Promise.all([svc._checkFollowUps(), svc._checkFollowUps()]);
  assert.strictEqual(calls, 1, 'only one check ran');
  const left = svc.config.get('followUps');
  assert.ok(left.f2, 'the new reminder was kept');
  assert.ok(left.f1 && left.f1.at > Date.now(), 'offline: kept and looked at again later');
  assert.strictEqual(reminders.length, 0, 'no "nobody replied" while offline');
  await svc.close();
});

test('a reply is found by In-Reply-To or References first, the sender only without headers', () => {
  const f = { messageId: '<m1@x>', to: ['client@x.test'], sentAt: 100 };
  assert.ok(isReplyTo({ date: 200, inReplyTo: '<m1@x>', from: { address: 'other@y.test' } }, f));
  assert.ok(isReplyTo({ date: 200, references: ['<a@x>', '<m1@x>'], from: { address: 'other@y.test' } }, f));
  assert.ok(!isReplyTo({ date: 200, inReplyTo: '<zz@x>', from: { address: 'client@x.test' } }, f), 'answers another email');
  assert.ok(isReplyTo({ date: 200, from: { address: 'client@x.test' } }, f), 'no headers: the sender counts');
  assert.ok(!isReplyTo({ date: 50, inReplyTo: '<m1@x>' }, f), 'older than the email');
});

test('a missing attachment is named before anything is sent', async () => {
  const svc = service();
  svc.config.set('accounts', [{ id: 'acc', email: 'me@x.test' }]);
  await assert.rejects(svc.send({ accountId: 'acc', to: [{ address: 'a@x.test' }], attachments: [{ path: '/nope/report.pdf', filename: 'report.pdf' }] }), /report\.pdf was moved or deleted/);
  await svc.close();
});
