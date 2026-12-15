'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MailService } = require('../../src/main/service');

const plainCrypto = { encrypt: s => s, decrypt: s => s };

function service() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-cache-'));
  return { svc: new MailService({ dataDir, crypto: plainCrypto }), dataDir };
}

test('saved message bodies are trimmed to the newest ones', async () => {
  const { svc, dataDir } = service();
  const dir = path.join(dataDir, 'bodies');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 8; i++) {
    const f = path.join(dir, `b${i}.json`);
    fs.writeFileSync(f, '{}');
    fs.utimesSync(f, new Date(1000 * i), new Date(1000 * i));
  }
  assert.strictEqual(await svc._trimBodies(5), 3);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['b3.json', 'b4.json', 'b5.json', 'b6.json', 'b7.json']);
  assert.strictEqual(await svc._trimBodies(5), 0, 'nothing more to trim');
  await svc.close();
});

test('the mail cache is written in one piece', async () => {
  const { svc } = service();
  svc.cache.set('a1', { INBOX: { uidValidity: 1, messages: { 1: { uid: 1, subject: 'Hi' } } } });
  svc._saveCache('a1');
  svc._saveCache('a1'); // a burst of changes is written once
  await svc.close(); // quitting writes what was still waiting
  const file = svc._cacheFile('a1');
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).INBOX.messages[1].subject, 'Hi');
  assert.ok(!fs.existsSync(`${file}.tmp`));
});

test('the folders a view shows are the ones checked most often', async () => {
  const { svc } = service();
  svc.accounts.set('a1', { folders: [{ path: 'INBOX', specialUse: '\\Inbox' }, { path: '[Gmail]/Sent Mail', specialUse: '\\Sent' }, { path: '[Gmail]/Trash', specialUse: '\\Trash' }] });
  svc.accounts.set('a2', { folders: [{ path: 'Sent', specialUse: '\\Sent' }] });
  assert.deepStrictEqual(svc._viewFolders({ kind: 'unified', box: 'sent' }), [['a1', '[Gmail]/Sent Mail'], ['a2', 'Sent']]);
  assert.deepStrictEqual(svc._viewFolders({ kind: 'unified', box: 'trash' }), [['a1', '[Gmail]/Trash']]);
  assert.deepStrictEqual(svc._viewFolders({ kind: 'folder', accountId: 'a2', path: 'Work' }), [['a2', 'Work']]);
  assert.deepStrictEqual(svc._viewFolders({ kind: 'unified', box: 'inbox' }), [], 'the Inbox has its own instant watcher');
  svc.accounts.clear();
  await svc.close();
});

test('a view that did not change answers with a tiny "unchanged"', async () => {
  const { viewSignature } = require('../../src/main/service');
  const a = { id: 'x|INBOX|1', flags: { seen: false }, preview: 'Hi' };
  const b = { id: 'x|INBOX|2', flags: { seen: true }, preview: '' };
  const base = viewSignature([a, b], [], null, true);
  assert.strictEqual(viewSignature([b, a], [], null, true), base, 'order does not matter');
  assert.notStrictEqual(viewSignature([{ ...a, flags: { seen: true } }, b], [], null, true), base, 'reading one counts');
  assert.notStrictEqual(viewSignature([a], [], null, true), base, 'one leaving counts');
  assert.notStrictEqual(viewSignature([a, b], [{ accountId: 'x', error: 'offline' }], null, true), base, 'an error counts');
  assert.notStrictEqual(viewSignature([a, b], [], null, false), base, 'switching conversations off counts');
});

test('Slack is taken off once for people who had it on by default, and can be added back', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-apps-'));
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ accounts: [], settings: { apps: ['whatsapp', 'slack', 'gcal'] } }));
  let svc = new MailService({ dataDir, crypto: plainCrypto });
  assert.deepStrictEqual(svc.config.data.settings.apps, ['whatsapp', 'gcal']);
  svc.config.data.settings.apps.push('slack');
  svc.config.save();
  await svc.close();
  svc = new MailService({ dataDir, crypto: plainCrypto });
  assert.deepStrictEqual(svc.config.data.settings.apps, ['whatsapp', 'gcal', 'slack'], 'adding Slack back by hand sticks');
  await svc.close();
});
