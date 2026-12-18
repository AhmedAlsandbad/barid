'use strict';
// End-to-end test of the mail engine against a local practice server (Dovecot + an SMTP sink).
// Run with: npm run test:imap   (needs `dovecot` installed; skipped otherwise)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ImapFlow } = require('imapflow');
const MailComposer = require('nodemailer/lib/mail-composer');
const { startServers, dovecotAvailable } = require('./servers');
const { MailService } = require('../../src/main/service');

const plainCrypto = { encrypt: s => 'plain:' + Buffer.from(s).toString('base64'), decrypt: v => Buffer.from(v.slice(6), 'base64').toString() };
const build = mail => new MailComposer(mail).compile().build();

test('mail engine against a practice server', { skip: !dovecotAvailable() && 'dovecot is not installed', timeout: 120000 }, async t => {
  const srv = await startServers();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-data-'));
  const svc = new MailService({ dataDir, crypto: plainCrypto });
  const seeder = new ImapFlow({ host: '127.0.0.1', port: srv.imapPort, secure: true, tls: { rejectUnauthorized: false }, auth: { user: srv.user, pass: srv.pass }, logger: false });
  t.after(async () => { await svc.close(); await seeder.logout().catch(() => {}); await srv.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  // seed the practice inbox
  await seeder.connect();
  const now = Date.now();
  await seeder.append('INBOX', await build({ from: 'Sara <sara@client.test>', to: srv.user, subject: 'Quote request', messageId: '<q1@client.test>', date: new Date(now - 3600e3), text: 'Could you send the quote?' }));
  await seeder.append('INBOX', await build({ from: 'Sara <sara@client.test>', to: srv.user, subject: 'Re: Quote request', messageId: '<q2@client.test>', inReplyTo: '<q1@client.test>', references: '<q1@client.test>', date: new Date(now - 1800e3), html: '<p>Any update? <img src="https://tracker.test/p.gif"></p>' }));
  await seeder.append('INBOX', await build({ from: 'متجر <shop@store.test>', to: srv.user, subject: 'فاتورة الطلب', messageId: '<inv@store.test>', date: new Date(now - 600e3), text: 'مرفق فاتورة الطلب رقم ٥٥', attachments: [{ filename: 'invoice.pdf', content: Buffer.from('%PDF-1.4 test') }] }));

  const settings = { imap: { host: '127.0.0.1', port: srv.imapPort, secure: true, allowSelfSigned: true }, smtp: { host: '127.0.0.1', port: srv.smtpPort, secure: true, allowSelfSigned: true } };

  await t.test('a wrong password is refused before saving', async () => {
    await assert.rejects(svc.addAccount({ email: srv.user, password: 'nope', provider: 'custom', ...settings }), /Incoming mail/);
    assert.strictEqual(svc.listAccounts().length, 0);
  });

  let account;
  await t.test('adding the account checks IMAP and SMTP', async () => {
    account = await svc.addAccount({ email: srv.user, name: 'Tester', password: srv.pass, provider: 'custom', ...settings });
    assert.strictEqual(account.email, srv.user);
    assert.strictEqual(account.authType, 'password');
    const secrets = fs.readFileSync(path.join(dataDir, 'secrets.json'), 'utf8');
    assert.ok(!secrets.includes(srv.pass), 'password is not stored as plain text');
  });

  let view;
  await t.test('unified inbox loads conversations with previews', async () => {
    view = await svc.loadView({ kind: 'unified', box: 'inbox' });
    assert.deepStrictEqual(view.errors, []);
    assert.strictEqual(view.threads.length, 2, 'the quote and its reply are one conversation');
    const quote = view.threads.find(x => x.count === 2);
    assert.ok(quote, 'quote conversation has 2 messages');
    const inv = view.threads.find(x => x.count === 1);
    assert.ok(inv.hasAttachments);
    assert.match(view.messages[inv.latestId].preview, /فاتورة/);
    assert.strictEqual(view.messages[quote.latestId].preview, 'Any update?');
  });

  await t.test('opening a conversation blocks remote pictures and marks it read', async () => {
    const quote = view.threads.find(x => x.count === 2);
    const msgs = await svc.openThread(quote.messageIds);
    assert.strictEqual(msgs.length, 2);
    const last = msgs[msgs.length - 1];
    assert.strictEqual(last.remoteCount, 1);
    const lock = await seeder.getMailboxLock('INBOX');
    try {
      const flags = [];
      for await (const m of seeder.fetch('1:*', { flags: true, envelope: true })) flags.push([m.envelope.subject, m.flags.has('\\Seen')]);
      assert.ok(flags.filter(([s]) => /Quote/.test(s)).every(([, seen]) => seen), 'opened messages are read on the server');
    } finally { lock.release(); }
  });

  await t.test('attachments can be read', async () => {
    const inv = view.threads.find(x => x.count === 1);
    const m = await svc.openMessage(inv.latestId);
    assert.strictEqual(m.attachments.length, 1);
    const a = await svc.attachment(m.id, m.attachments[0].index);
    assert.strictEqual(a.filename, 'invoice.pdf');
    assert.ok(a.content.toString().startsWith('%PDF'));
  });

  await t.test('search finds mail on the server', async () => {
    const res = await svc.search('quote', account.id);
    assert.ok(res.threads.length >= 1);
    assert.ok(Object.values(res.messages).some(m => /Quote/.test(m.subject)));
  });

  await t.test('checking again only downloads what changed', async () => {
    const acc = svc.accounts.get(account.id);
    const real = acc.fetchSummaries.bind(acc);
    let fetched = [];
    acc.fetchSummaries = async (...args) => { const r = await real(...args); fetched.push(r.fetched); return r; };
    try {
      let inbox = await svc.loadView({ kind: 'unified', box: 'inbox' });
      assert.deepStrictEqual(fetched, [0], 'nothing new means nothing downloaded');
      assert.strictEqual(inbox.threads.length, 2);

      // a change made on another device shows up without downloading the message again
      let lock = await seeder.getMailboxLock('INBOX');
      try { await seeder.messageFlagsAdd({ header: { 'message-id': 'inv@store.test' } }, ['\\Answered']); } finally { lock.release(); }
      fetched = [];
      inbox = await svc.loadView({ kind: 'unified', box: 'inbox' });
      assert.deepStrictEqual(inbox.errors, []);
      assert.deepStrictEqual(fetched, [0]);
      const inv = Object.values(inbox.messages).find(m => m.messageId === '<inv@store.test>');
      assert.ok(inv.flags.answered, 'flag changed elsewhere is picked up');

      // new mail is fetched on its own, and mail deleted elsewhere disappears
      await seeder.append('INBOX', await build({ from: 'news@shop.test', to: srv.user, subject: 'Weekly offers', messageId: '<wk@shop.test>', text: 'Deals inside.' }));
      fetched = [];
      inbox = await svc.loadView({ kind: 'unified', box: 'inbox' });
      assert.deepStrictEqual(fetched, [1]);
      assert.strictEqual(inbox.threads.length, 3);
      assert.match(Object.values(inbox.messages).find(m => m.subject === 'Weekly offers').preview, /Deals inside/);
      lock = await seeder.getMailboxLock('INBOX');
      try { await seeder.messageDelete({ header: { 'message-id': 'wk@shop.test' } }); } finally { lock.release(); }
      inbox = await svc.loadView({ kind: 'unified', box: 'inbox' });
      assert.strictEqual(inbox.threads.length, 2);
      assert.ok(!Object.values(inbox.messages).some(m => m.subject === 'Weekly offers'));
    } finally {
      acc.fetchSummaries = real;
    }
  });

  await t.test('reading ahead makes opening instant', async () => {
    const inv = view.threads.find(x => x.count === 1);
    svc.parsedCache.clear();
    await svc.prefetch([inv.latestId]);
    assert.ok(svc.parsedCache.has(inv.latestId));
  });

  await t.test('star, snooze and archive', async () => {
    const inv = view.threads.find(x => x.count === 1);
    await svc.setFlags([inv.latestId], { flagged: true });
    const starred = await svc.loadView({ kind: 'unified', box: 'flagged' });
    assert.strictEqual(starred.threads.length, 1);

    await svc.snooze([inv.latestId], Date.now() + 3600e3);
    let inbox = await svc.loadView({ kind: 'unified', box: 'inbox' });
    assert.ok(!inbox.threads.some(x => x.messageIds.includes(inv.latestId)), 'snoozed mail leaves the inbox');
    svc.unsnooze([inv.latestId]);

    const quote = view.threads.find(x => x.count === 2);
    await svc.archive(quote.messageIds);
    inbox = await svc.loadView({ kind: 'unified', box: 'inbox' });
    assert.strictEqual(inbox.threads.length, 1);
    const st = await seeder.status('Archive', { messages: true });
    assert.strictEqual(st.messages, 2);
  });

  await t.test('sending goes to the right people and keeps a copy in Sent', async () => {
    const res = await svc.send({ accountId: account.id, to: [{ name: 'Sara', address: 'sara@client.test' }], bcc: [{ address: 'hidden@client.test' }], subject: 'Your quote', html: '<p>Attached.</p>', text: 'Attached.', inReplyTo: '<q2@client.test>', references: ['<q1@client.test>', '<q2@client.test>'] });
    assert.ok(res.ok);
    assert.strictEqual(srv.received.length, 1);
    const got = srv.received[0];
    assert.deepStrictEqual(got.envelope.rcptTo.map(r => r.address).sort(), ['hidden@client.test', 'sara@client.test']);
    assert.ok(!got.raw.toString().includes('hidden@client.test'), 'Bcc is not in the headers');
    assert.strictEqual(got.parsed.inReplyTo, '<q2@client.test>');
    const st = await seeder.status('Sent', { messages: true });
    assert.strictEqual(st.messages, 1);
    const sent = await svc.loadView({ kind: 'unified', box: 'sent' });
    assert.ok(sent.threads.length >= 1);
  });

  await t.test('new mail is noticed while idle', async () => {
    const seen = new Promise(resolve => svc.once('inbox-changed', resolve));
    await svc.startWatching();
    await new Promise(r => setTimeout(r, 1500));
    await seeder.append('INBOX', await build({ from: 'omar@team.test', to: srv.user, subject: 'Meeting moved', text: 'Now at 3.' }));
    const info = await Promise.race([seen, new Promise((_, rej) => setTimeout(() => rej(new Error('no IDLE notice')), 15000))]);
    assert.strictEqual(info.accountId, account.id);
    const inbox = await svc.loadView({ kind: 'unified', box: 'inbox' });
    assert.ok(Object.values(inbox.messages).some(m => m.subject === 'Meeting moved'));
  });

  await t.test('reconnecting after sleep picks up new mail again', async () => {
    await svc.reconnect();
    await new Promise(r => setTimeout(r, 1500));
    const seen = new Promise(resolve => svc.on('inbox-changed', function h(i) { if (i.added) { svc.off('inbox-changed', h); resolve(i); } }));
    await seeder.append('INBOX', await build({ from: 'omar@team.test', to: srv.user, subject: 'After the nap', text: 'Hello again.' }));
    await Promise.race([seen, new Promise((_, rej) => setTimeout(() => rej(new Error('no IDLE notice after reconnect')), 15000))]);
    const inbox = await svc.loadView({ kind: 'unified', box: 'inbox' });
    assert.deepStrictEqual(inbox.errors, []);
    assert.ok(Object.values(inbox.messages).some(m => m.subject === 'After the nap'));
  });

  await t.test('a rule sorts new mail as it arrives, and leaves older mail alone', async () => {
    const older = Object.values((await svc.loadView({ kind: 'unified', box: 'inbox' })).messages).map(m => m.subject).sort();
    const archived = (await seeder.status('Archive', { messages: true })).messages;
    svc.setSettings({ rules: [{ id: 'r1', field: 'from', contains: 'orders@shop.test', action: 'archive', accountId: '', enabled: true }] });
    await seeder.append('INBOX', await build({ from: 'orders@shop.test', to: srv.user, subject: 'Order 77 placed', text: 'Thanks for your order.' }));
    const inbox = await svc.loadView({ kind: 'unified', box: 'inbox' });
    assert.deepStrictEqual(inbox.errors, []);
    assert.deepStrictEqual(Object.values(inbox.messages).map(m => m.subject).sort(), older, 'the order left the inbox and nothing else moved');
    assert.strictEqual((await seeder.status('Archive', { messages: true })).messages, archived + 1, 'the order is in Archive');
    svc.setSettings({ rules: [] });
  });

  await t.test('folders other than the Inbox update by themselves', async () => {
    // the window shows Archive; mail lands there from another device
    const folder = { kind: 'folder', accountId: account.id, path: 'Archive' };
    const before = await svc.loadView(folder);
    svc.setActiveView(folder);
    await svc._checkFolders({ wide: true }); // first look: nothing changed yet
    const unreadBefore = (await seeder.status('Archive', { unseen: true })).unseen;
    await seeder.append('Archive', await build({ from: 'lina@team.test', to: srv.user, subject: 'Filed from my phone', text: 'Archived on the go.' }));
    const changed = await svc._checkFolders();
    const hit = changed.find(c => c.accountId === account.id && c.path === 'Archive');
    assert.ok(hit, 'the Archive change is noticed');
    assert.ok(hit.inView, 'it is the folder on screen, so the window refreshes');
    assert.strictEqual(hit.unseen, unreadBefore + 1, 'its unread count comes along');
    const after = await svc.loadView(folder);
    assert.strictEqual(Object.keys(after.messages).length, Object.keys(before.messages).length + 1);
    assert.ok(Object.values(after.messages).some(m => m.subject === 'Filed from my phone'));

    // a folder that isn't on screen only reports its count, and deletions are noticed too
    svc.setActiveView({ kind: 'unified', box: 'inbox' });
    const lock = await seeder.getMailboxLock('Archive');
    try { await seeder.messageDelete({ subject: 'Filed from my phone' }); } finally { lock.release(); }
    const again = await svc._checkFolders({ wide: true });
    const gone = again.find(c => c.path === 'Archive');
    assert.ok(gone && !gone.inView && gone.unseen === unreadBefore, 'the deletion is noticed without refreshing a view that does not show it');
    assert.deepStrictEqual(await svc._checkFolders({ wide: true }), [], 'nothing reported when nothing changed');
  });

  await t.test('a refresh with nothing new sends nothing back', async () => {
    const inbox = { kind: 'unified', box: 'inbox' };
    const first = await svc.loadView(inbox);
    assert.ok(first.sig && first.threads.length);
    const same = await svc.loadView(inbox, { since: first.sig });
    assert.strictEqual(same.unchanged, true);
    assert.strictEqual(same.threads, undefined, 'no list is sent when nothing changed');
    await seeder.append('INBOX', await build({ from: 'omar@team.test', to: srv.user, subject: 'One more thing', text: 'Bring the slides.' }));
    const changed = await svc.loadView(inbox, { since: first.sig });
    assert.ok(!changed.unchanged && Object.values(changed.messages).some(m => m.subject === 'One more thing'));
  });

  await t.test('opening Barid brings every folder up to date', async () => {
    await seeder.mailboxCreate('Projects').catch(() => {});
    await seeder.append('Projects', await build({ from: 'dana@team.test', to: srv.user, subject: 'Q2 plan', text: 'Draft attached soon.' }));
    await seeder.append('Junk', await build({ from: 'promo@spam.test', to: srv.user, subject: 'You won', text: 'Click.' }));
    const reported = [];
    svc.on('folders-changed', list => reported.push(...list));
    const n = await svc.refreshAllFolders();
    assert.ok(n >= 6, `every folder was looked at (${n})`);
    const cache = svc.cache.get(account.id);
    assert.ok(Object.values(cache.Projects.messages).some(m => m.subject === 'Q2 plan'), 'a folder never opened is loaded');
    assert.ok(Object.values(cache.Junk.messages).some(m => m.subject === 'You won'));
    assert.ok(reported.some(c => c.path === 'Projects' && c.unseen === 1), 'its unread count reaches the sidebar');
    // opening the folder now shows its mail straight from what was loaded, before any server trip
    const quick = await svc.loadView({ kind: 'folder', accountId: account.id, path: 'Projects' }, { cachedOnly: true });
    assert.ok(Object.values(quick.messages).some(m => m.subject === 'Q2 plan'));
    svc.removeAllListeners('folders-changed');
  });

  await t.test('the cache is saved whole, even right before quitting', async () => {
    svc._saveCache(account.id);
    svc._flushCaches();
    const file = svc._cacheFile(account.id);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(saved.INBOX && Object.keys(saved.INBOX.messages).length > 0);
    assert.ok(!fs.existsSync(file + '.tmp'), 'no half-written file is left behind');
  });

  await t.test('archiving can be undone, and the mail goes back where it was', async () => {
    await seeder.append('INBOX', await build({ from: 'Undo <undo@client.test>', to: srv.user, subject: 'Oops archived', text: 'Bring me back.', date: new Date() }));
    const v = await svc.loadView({ kind: 'unified', box: 'inbox' });
    const id = Object.values(v.messages).find(m => m.subject === 'Oops archived').id;
    const token = await svc.archive([id]);
    assert.strictEqual(typeof token, 'string', 'archiving returns something to undo it with');
    const where = async subject => {
      const found = [];
      for (const box of ['INBOX', 'Archive']) {
        const lock = await seeder.getMailboxLock(box);
        try { for await (const m of seeder.fetch('1:*', { envelope: true })) if (m.envelope.subject === subject) found.push(box); } finally { lock.release(); }
      }
      return found;
    };
    assert.deepStrictEqual(await where('Oops archived'), ['Archive']);
    await svc.undoMove(token);
    assert.deepStrictEqual(await where('Oops archived'), ['INBOX']);
    await assert.rejects(svc.undoMove(token), /no longer/, 'the same undo only works once');
  });

  await t.test('search looks in every folder when there is no All Mail', async () => {
    await seeder.append('Projects', await build({ from: 'Far <far@client.test>', to: srv.user, subject: 'Tucked away', text: 'zebracrossing is the word', date: new Date() }));
    const res = await svc.search('zebracrossing');
    assert.ok(Object.values(res.messages).some(m => m.subject === 'Tucked away'), 'a message in your own folder is found');
  });

  await t.test('one person\'s mail: everything to and from them, in every folder', async () => {
    await seeder.append('Projects', await build({ from: 'Far <far@client.test>', to: srv.user, subject: 'Second from Far', text: 'hello again', date: new Date() }));
    await seeder.append('INBOX', await build({ from: 'Someone Else <else@client.test>', to: srv.user, subject: 'Not Far', text: 'far@client.test is mentioned only in the text', date: new Date() }));
    const res = await svc.search('with:far@client.test');
    const subjects = Object.values(res.messages).map(m => m.subject).sort();
    assert.deepStrictEqual(subjects, ['Second from Far', 'Tucked away']);
  });

  await t.test('search can leave a sender out', async () => {
    const res = await svc.search('-from:far@client.test');
    const all = Object.values(res.messages);
    assert.ok(all.length > 0, 'everyone else is still found');
    assert.ok(!all.some(m => m.from.address === 'far@client.test'), 'nothing from the sender you left out');
    assert.ok(all.some(m => m.from.address === 'else@client.test'));
  });

  await t.test('automatic replies answer people once, and never lists, robots or copies', async () => {
    await svc.setSettings({ autoReply: { on: true, message: 'Away until Sunday.\nشكراً.' } });
    assert.ok(svc.settings().autoReply.since, 'it remembers when it was switched on');
    const before = srv.received.length;
    const t0 = Date.now() + 1000;
    await new Promise(r => setTimeout(r, 1200));
    const at = new Date(t0 + 500);
    await seeder.append('INBOX', await build({ from: 'Friend <friend@client.test>', to: srv.user, subject: 'Lunch?', messageId: '<lunch@client.test>', date: at, text: 'Free on Monday?' }));
    await seeder.append('INBOX', await build({ from: 'Friend <friend@client.test>', to: srv.user, subject: 'Also', messageId: '<also@client.test>', date: at, text: 'And Tuesday?' }));
    await seeder.append('INBOX', await build({ from: 'News <news@letters.test>', to: srv.user, subject: 'Weekly', date: at, text: 'Hi', headers: { 'List-Unsubscribe': '<mailto:u@letters.test>' } }));
    await seeder.append('INBOX', await build({ from: 'noreply@shop.test', to: srv.user, subject: 'Your order', date: at, text: 'Shipped' }));
    await seeder.append('INBOX', await build({ from: 'away@client.test', to: srv.user, subject: 'Out of office', date: at, text: 'Away', headers: { 'Auto-Submitted': 'auto-replied' } }));
    await seeder.append('INBOX', await build({ from: 'boss@work.test', to: 'someone@work.test', subject: 'Forwarded to you', date: at, text: 'FYI' }));
    await svc.loadView({ kind: 'unified', box: 'inbox' });
    const deadline = Date.now() + 8000;
    while (srv.received.length === before && Date.now() < deadline) await new Promise(r => setTimeout(r, 200));
    await new Promise(r => setTimeout(r, 800));
    const replies = srv.received.slice(before);
    assert.deepStrictEqual(replies.map(r => r.envelope.rcptTo.map(x => x.address).join()), ['friend@client.test'], 'only the friend gets one, and only once');
    const got = replies[0].parsed;
    assert.strictEqual(got.subject, 'Automatic reply: Lunch?');
    assert.strictEqual(got.headers.get('auto-submitted'), 'auto-replied');
    assert.match(got.inReplyTo, /lunch@client.test/);
    assert.match(got.text, /Away until Sunday/);
    // writing again soon gets no second reply
    await seeder.append('INBOX', await build({ from: 'friend@client.test', to: srv.user, subject: 'Hello again', date: new Date(), text: '?' }));
    await svc.loadView({ kind: 'unified', box: 'inbox' });
    await new Promise(r => setTimeout(r, 1500));
    assert.strictEqual(srv.received.length, before + 1, 'no second reply within a few days');
    await svc.setSettings({ autoReply: { on: false } });
    assert.strictEqual(svc.settings().autoReply.since, null);
  });

  await t.test('important emails, read receipts, forward as attachment and Show original', async () => {
    await seeder.append('INBOX', await build({ from: 'Boss <boss@client.test>', to: srv.user, subject: 'Urgent: contract', messageId: '<urgent@client.test>', date: new Date(), text: 'Sign today please.',
      headers: { Importance: 'High', 'X-Priority': '1 (Highest)', 'Disposition-Notification-To': 'boss@client.test',
        'Authentication-Results': 'mx.test; spf=pass smtp.mailfrom=client.test; dkim=pass header.d=client.test; dmarc=pass' } }));
    const v = await svc.loadView({ kind: 'unified', box: 'inbox' });
    const th = v.threads.find(x => v.messages[x.latestId].subject === 'Urgent: contract');
    assert.ok(th && th.important, 'the list knows the sender marked it important');
    const id = th.latestId;
    const [m] = await svc.openThread([id]);
    assert.strictEqual(m.important, true);
    assert.strictEqual(m.receiptTo, 'boss@client.test', 'Barid offers to send the read receipt');
    // nothing goes out until you choose to send it
    let before = srv.received.length;
    const r = await svc.answerReceipt(id, true);
    assert.strictEqual(r.sent, true);
    const receipt = srv.received[before].parsed;
    assert.strictEqual(receipt.subject, 'Read: Urgent: contract');
    assert.deepStrictEqual(srv.received[before].envelope.rcptTo.map(x => x.address), ['boss@client.test']);
    svc.parsedCache.delete(id);
    const [again] = await svc.openThread([id]);
    assert.strictEqual(again.receiptTo, null, 'answered once, it isn\u2019t asked again');

    const o = await svc.showOriginal(id);
    assert.deepStrictEqual(o.checks, { spf: 'pass', dkim: 'pass', dmarc: 'pass' });
    assert.match(o.source, /Subject: Urgent: contract/);

    // send one marked important, asking for a receipt, with the boss's email forwarded as an attachment
    before = srv.received.length;
    await svc.send({ accountId: account.id, to: [{ name: '', address: 'lawyer@firm.test' }], subject: 'Fwd: Urgent: contract', html: '<p>See attached</p>', text: 'See attached',
      important: true, readReceipt: true, forwardMessages: [{ id, filename: 'Urgent contract.eml' }], noLearn: true });
    const out = srv.received[before];
    assert.strictEqual(out.parsed.headers.get('priority'), 'high', 'it goes out marked important');
    assert.strictEqual(out.parsed.headers.get('disposition-notification-to').value[0].address, srv.user);
    assert.match(out.raw.toString(), /Content-Type: message\/rfc822/i, 'the whole email travels as an attachment');
    assert.match(out.raw.toString(), /Urgent contract\.eml/);
    assert.match(out.raw.toString(), /Sign today please/);
  });

  await t.test('Empty Junk deletes only what is in Junk', async () => {
    await seeder.append('Junk', await build({ from: 'promo@spam.test', to: srv.user, subject: 'Win big', text: 'Click.' }));
    const junk = await svc.accounts.get(account.id).folderFor('\\Junk');
    await assert.rejects(svc.emptyFolder(account.id, 'INBOX'), /Only Trash and Junk/);
    const n = await svc.emptyFolder(account.id, junk);
    assert.ok(n >= 1);
    const st = await seeder.status(junk, { messages: true });
    assert.strictEqual(st.messages, 0);
    const inbox = await seeder.status('INBOX', { messages: true });
    assert.ok(inbox.messages > 0, 'the inbox is untouched');
  });

  await t.test('contacts: save your own, edit, remove for good', async () => {
    const list = svc.listContacts();
    assert.ok(list.some(c => c.address === 'sara@client.test'), 'people you email are already there');
    svc.saveContact({ address: 'Sara@client.test', name: 'Sara Haddad', company: 'Client Co', phone: '+971 50 000 0000' });
    let sara = svc.listContacts('haddad')[0];
    assert.strictEqual(sara.address, 'sara@client.test');
    assert.strictEqual(sara.saved, true);
    assert.strictEqual(svc.person('sara@client.test').company, 'Client Co');
    // a new email under another name doesn't overwrite the name you gave her
    svc._learnContacts([{ from: { name: 'S.', address: 'sara@client.test' }, to: [], cc: [], date: Date.now() }]);
    assert.strictEqual(svc.listContacts('sara@')[0].name, 'Sara Haddad');
    assert.throws(() => svc.saveContact({ address: 'not-an-email' }), /valid email/);
    svc.saveContact({ address: 'new@person.test', name: 'New Person' });
    assert.ok(svc.suggestContacts('new').some(c => c.address === 'new@person.test'));
    svc.deleteContact('new@person.test');
    assert.ok(!svc.listContacts().some(c => c.address === 'new@person.test'));
    svc._learnContacts([{ from: { name: 'New', address: 'new@person.test' }, to: [], cc: [], date: Date.now() }]);
    assert.ok(!svc.suggestContacts('new').some(c => c.address === 'new@person.test'), 'a removed contact stays removed');
  });

  await t.test('an email found by search opens, even from a folder that was never loaded', async () => {
    const res = await svc.search('with:far@client.test');
    const t1 = res.threads.find(x => res.messages[x.latestId].subject === 'Tucked away');
    const msgs = await svc.openThread(t1.messageIds);
    assert.strictEqual(msgs.length, 1, 'the message is there, not an empty reader');
    assert.ok(!msgs[0].error, msgs[0].error);
    assert.match(msgs[0].text || msgs[0].html, /zebracrossing/);
  });

  await t.test('pictures load by themselves from people you have written to', async () => {
    assert.strictEqual(svc.person('sara@client.test').wrote, true, 'Sara got the quote earlier');
    assert.strictEqual(svc.person('sara@client.test').picturesAllowed, true);
    assert.strictEqual(svc.person('stranger@nowhere.test').picturesAllowed, false, 'strangers stay blocked');
    await svc.setSettings({ picturesFromPeopleYouWrite: false });
    assert.strictEqual(svc.person('sara@client.test').picturesAllowed, false, 'the setting turns it off');
    await svc.setSettings({ picturesFromPeopleYouWrite: true });
  });

  await t.test('subscriptions: list the newsletters, unsubscribe in one click, filter the rest', async () => {
    // the sender's one-click page is played by a stand-in, so nothing leaves this computer
    const hits = [];
    const realFetch = global.fetch;
    global.fetch = async (u, opts = {}) => { hits.push({ url: String(u), method: opts.method, body: opts.body }); return { ok: true, status: 200 }; };
    t.after(() => { global.fetch = realFetch; });
    const url = 'https://unsubscribe.shop.test/stop?u=1';
    for (let i = 0; i < 3; i++) {
      await seeder.append('INBOX', await build({ from: 'Deals <deals@shop.test>', to: srv.user, subject: `Sale ${i}`, text: 'Big sale', date: new Date(Date.now() - i * 86400e3),
        headers: { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }));
    }
    for (let i = 0; i < 2; i++) {
      await seeder.append('INBOX', await build({ from: 'Paper <news@paper.test>', to: srv.user, subject: `Issue ${i}`, text: 'Read all about it', date: new Date(Date.now() - i * 3600e3), headers: { Precedence: 'bulk', 'List-Unsubscribe': '<mailto:leave@paper.test?subject=stop>' } }));
    }
    await svc.loadView({ kind: 'unified', box: 'inbox' });
    let subs = svc.subscriptions();
    const deals = subs.find(x => x.address === 'deals@shop.test');
    assert.ok(deals, 'the shop newsletter is listed');
    assert.strictEqual(deals.count, 3);
    assert.strictEqual(deals.neverOpened, true);
    assert.ok(deals.canUnsubscribe);
    assert.ok(!subs.some(x => x.address === 'sara@client.test'), 'people are not newsletters');

    const res = await svc.unsubscribe(deals.unsubscribeId);
    assert.strictEqual(res.done, 'one-click');
    assert.strictEqual(hits.length, 1);
    assert.strictEqual(hits[0].url, url);
    assert.strictEqual(hits[0].method, 'POST');
    assert.strictEqual(hits[0].body, 'List-Unsubscribe=One-Click');
    subs = svc.subscriptions();
    assert.ok(subs.find(x => x.address === 'deals@shop.test').unsubscribedAt, 'Barid remembers it unsubscribed');

    const out = await svc.filterSender('news@paper.test', 'folder');
    assert.strictEqual(out.moved, 2, 'both issues left the inbox');
    const boxes = (await svc.folders(account.id)).map(f => f.path);
    assert.ok(boxes.some(p => /Newsletters$/.test(p)), 'a Newsletters folder was made');
    const st = await seeder.status(boxes.find(p => /Newsletters$/.test(p)), { messages: true });
    assert.strictEqual(st.messages, 2);
    assert.deepStrictEqual(svc.subscriptions().find(x => x.address === 'news@paper.test').filter.action, 'move');
    assert.strictEqual(svc.settings().rules.filter(r => r.contains === 'news@paper.test').length, 1, 'one rule, not a pile of them');
    await svc.filterSender('news@paper.test', 'none');
    assert.strictEqual(svc.settings().rules.filter(r => r.contains === 'news@paper.test').length, 0, 'filtering can be stopped');
  });

  await t.test('a meeting invite shows its details and can be answered', async () => {
    const ical = ['BEGIN:VCALENDAR', 'METHOD:REQUEST', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:kickoff-1@client.test', 'SEQUENCE:0',
      'DTSTART:20270110T060000Z', 'DTEND:20270110T070000Z', 'SUMMARY:Kick-off', 'LOCATION:Room 2',
      'ORGANIZER;CN=Sara:mailto:sara@client.test', `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Tester:mailto:${srv.user}`,
      'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    await seeder.append('INBOX', await build({ from: 'Sara <sara@client.test>', to: srv.user, subject: 'Invitation: Kick-off', messageId: '<kick@client.test>', text: 'Join us.', icalEvent: { method: 'REQUEST', content: ical }, date: new Date() }));
    const v = await svc.loadView({ kind: 'unified', box: 'inbox' });
    const id = Object.values(v.messages).find(m => m.subject === 'Invitation: Kick-off').id;
    const m = await svc.openMessage(id);
    assert.ok(m.invite, 'the invite is read');
    assert.strictEqual(m.invite.summary, 'Kick-off');
    assert.strictEqual(m.invite.start, Date.UTC(2027, 0, 10, 6));
    assert.strictEqual(m.invite.location, 'Room 2');
    assert.strictEqual(m.invite.organizer.address, 'sara@client.test');
    assert.ok(m.invite.canAnswer);
    assert.strictEqual(m.invite.answer, null);
    assert.ok(!m.attachments.some(a => /calendar/.test(a.contentType)), 'the calendar part is not listed as a file, the card covers it');

    const before = srv.received.length;
    const res = await svc.respondInvite(id, 'yes');
    assert.ok(res.ok);
    assert.strictEqual(srv.received.length, before + 1);
    const got = srv.received[before];
    assert.deepStrictEqual(got.envelope.rcptTo.map(r => r.address), ['sara@client.test'], 'the answer goes to the organizer only');
    assert.match(got.parsed.subject, /^Accepted: Kick-off/);
    const raw = got.raw.toString();
    assert.match(raw, /text\/calendar; charset=utf-8; method=REPLY/i);
    const cal = got.parsed.attachments.find(a => /calendar/.test(a.contentType)) ;
    const body = cal ? cal.content.toString() : raw;
    assert.match(body, /METHOD:REPLY/);
    assert.match(body.replace(/\r?\n[ \t]/g, ''), new RegExp(`PARTSTAT=ACCEPTED;CN="Tester":mailto:${srv.user.replace('.', '\\.')}`));
    const again = await svc.openMessage(id);
    assert.strictEqual(again.invite.answer, 'yes', 'Barid remembers the answer');
    await assert.rejects(svc.respondInvite(id, 'sure'));
  });

  await t.test('removing the account forgets it locally only', async () => {
    const before = await seeder.status('INBOX', { messages: true });
    await svc.removeAccount(account.id);
    assert.strictEqual(svc.listAccounts().length, 0);
    const st = await seeder.status('INBOX', { messages: true });
    assert.strictEqual(st.messages, before.messages, 'mail stays on the server');
  });
});
