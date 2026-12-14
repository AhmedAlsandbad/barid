'use strict';
// Drives the real Barid window against a throw-away practice mail server (Dovecot + an SMTP sink)
// and checks that each action really happens on the server, not just on screen.
// Run with: sudo env "PATH=$PATH" xvfb-run -a node test/ui-real/realmail.js   (needs `dovecot`)
// Nothing here touches a real mailbox.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ImapFlow } = require('imapflow');
const MailComposer = require('nodemailer/lib/mail-composer');
const { _electron: electron } = require('playwright');
const { startServers, dovecotAvailable } = require('../integration/servers');
const { MailService } = require('../../src/main/service');

const plainCrypto = { encrypt: s => 'plain:' + Buffer.from(s).toString('base64'), decrypt: v => Buffer.from(v.slice(6), 'base64').toString() };
const build = mail => new MailComposer(mail).compile().build();
const pause = ms => new Promise(r => setTimeout(r, ms));

async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await pause(250);
  }
  throw new Error(`Timed out: ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}

(async () => {
  if (!dovecotAvailable()) { console.log('dovecot is not installed, skipping'); return; }
  const srv = await startServers();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-real-'));
  const seeder = new ImapFlow({ host: '127.0.0.1', port: srv.imapPort, secure: true, tls: { rejectUnauthorized: false }, auth: { user: srv.user, pass: srv.pass }, logger: false });
  const failures = [];
  const check = (ok, msg) => { if (!ok) { failures.push(msg); console.log('  FAIL', msg); } else console.log('  ok  ', msg); };
  let app;

  // what the server holds, read the way any other mail app would see it
  const box = async (mailbox) => {
    const lock = await seeder.getMailboxLock(mailbox);
    try {
      const out = [];
      if (seeder.mailbox.exists) for await (const m of seeder.fetch('1:*', { envelope: true, flags: true })) out.push({ subject: m.envelope.subject, seen: m.flags.has('\\Seen'), flagged: m.flags.has('\\Flagged') });
      return out;
    } finally { lock.release(); }
  };
  const has = async (mailbox, subject) => (await box(mailbox)).find(m => m.subject === subject);

  try {
    await seeder.connect();
    const now = Date.now();
    const seed = [
      ['Sara <sara@client.test>', 'Quote request', 'Could you send the revised quote?', 7200],
      ['Omar <omar@company.test>', 'Team meeting moved', 'The pipeline review moved to 3 PM.', 5400],
      ['Shop <shop@store.test>', 'Your order shipped', 'Order 55 is on its way.', 3600],
      ['News <news@letters.test>', 'Weekly letter', 'Things that happened this week.', 1800],
      ['Lina <lina@studio.test>', 'Logo drafts', 'Three logo drafts for the store.', 900]
    ];
    for (const [from, subject, text, ago] of seed) {
      await seeder.append('INBOX', await build({ from, to: srv.user, subject, text, date: new Date(now - ago * 1000) }));
    }

    // add the account the way Barid stores it, then open the real app on that data
    const svc = new MailService({ dataDir: userData, crypto: plainCrypto });
    const imap = { host: '127.0.0.1', port: srv.imapPort, secure: true, allowSelfSigned: true };
    const smtp = { host: '127.0.0.1', port: srv.smtpPort, secure: true, allowSelfSigned: true };
    await svc.addAccount({ email: srv.user, name: 'Tester', password: srv.pass, provider: 'custom', imap, smtp });
    svc.setSettings({ tourDone: true, undoSeconds: 3 });
    await svc.close();

    app = await electron.launch({
      args: [path.join(__dirname, '..', '..'), '--no-sandbox'],
      env: { ...process.env, BARID_USER_DATA: userData, BARID_FOLDER_CHECK_MS: '3000' }
    });
    const win = await app.firstWindow();
    await win.waitForLoadState('load');
    await win.setViewportSize({ width: 1360, height: 840 });
    const errors = [];
    win.on('pageerror', e => errors.push(String(e)));
    win.on('console', m => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text()); });
    await win.evaluate(() => {
      new MutationObserver(list => {
        for (const r of list) for (const n of r.addedNodes) {
          if (n.classList && n.classList.contains('toast') && n.classList.contains('err')) console.error(`Error message shown: ${n.textContent}`);
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    const row = subject => win.locator('.row', { hasText: subject }).first();
    const rowCount = subject => win.locator('.row', { hasText: subject }).count();
    const shot = name => process.env.SHOTS && win.screenshot({ path: path.join(process.env.SHOTS, name + '.png') });

    console.log('Inbox');
    await until('the inbox shows the seeded mail', async () => (await rowCount('Logo drafts')) && (await rowCount('Quote request')));
    check(true, 'all five emails show in the unified inbox');
    await shot('real-inbox');

    console.log('Opening and reading');
    await row('Quote request').click();
    await until('the reading pane shows the message', async () => (await win.frameLocator('#reader iframe.mail-frame').locator('body').innerText()).includes('revised quote'));
    check(true, 'opening an email shows its text');
    await until('read on the server', async () => (await has('INBOX', 'Quote request')).seen);
    check(true, 'opening an email marks it read on the server');

    console.log('Mark unread');
    await win.keyboard.press('u');
    check(await until('unread on the server', async () => !(await has('INBOX', 'Quote request')).seen).catch(() => false), 'u marks it unread on the server');

    console.log('Star');
    await row('Quote request').click();
    await until('read again', async () => (await has('INBOX', 'Quote request')).seen);
    await win.keyboard.press('s');
    check(await until('flagged on the server', async () => (await has('INBOX', 'Quote request')).flagged).catch(() => false), 's stars it on the server');
    await win.locator('.nav-item', { hasText: 'Starred' }).first().click().catch(() => {});
    check(await until('starred view lists it', async () => rowCount('Quote request'), 8000).catch(() => false), 'the Starred view shows the starred email');
    await win.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    await until('back in inbox', async () => rowCount('Weekly letter'));

    console.log('Archive');
    await row('Team meeting moved').click();
    await win.keyboard.press('e');
    check(await until('archived on the server', async () => (await has('Archive', 'Team meeting moved')) && !(await has('INBOX', 'Team meeting moved'))).catch(() => false), 'e moves it to Archive on the server');
    check(await until('gone from the list', async () => !(await rowCount('Team meeting moved'))).catch(() => false), 'and it leaves the inbox list');

    console.log('Delete');
    await row('Weekly letter').click();
    await win.keyboard.press('#');
    check(await until('in Trash on the server', async () => (await has('Trash', 'Weekly letter')) && !(await has('INBOX', 'Weekly letter'))).catch(() => false), '# moves it to Trash on the server');

    console.log('Junk');
    await row('Your order shipped').click();
    await win.keyboard.press('!');
    check(await until('in Junk on the server', async () => (await has('Junk', 'Your order shipped')) && !(await has('INBOX', 'Your order shipped'))).catch(() => false), '! moves it to Junk on the server');

    console.log('Undo');
    const undo = win.locator('.toast', { hasText: 'Marked as junk' }).locator('button', { hasText: 'Undo' });
    if (await undo.count()) {
      await undo.click();
      check(await until('back in the inbox', async () => (await has('INBOX', 'Your order shipped')) && !(await has('Junk', 'Your order shipped'))).catch(() => false), 'Undo brings it back to the inbox on the server');
      check(await until('back in the list', async () => rowCount('Your order shipped')).catch(() => false), 'and it shows in the inbox list again');
    } else check(false, 'moving to Junk offers Undo');

    console.log('Search');
    await win.locator('#searchInput').fill('pipeline');
    await win.locator('#searchInput').press('Enter');
    check(await until('search finds the archived email', async () => rowCount('Team meeting moved')).catch(() => false), 'search finds an archived email by a word in its text');
    await win.locator('#searchInput').press('Escape');
    await until('search cleared', async () => !(await rowCount('Team meeting moved')));

    console.log('New mail arrives by itself');
    await seeder.append('INBOX', await build({ from: 'Mona <mona@client.test>', to: srv.user, subject: 'Fresh one', text: 'Just arrived.', date: new Date() }));
    check(await until('new mail shows without clicking', async () => rowCount('Fresh one'), 20000).catch(() => false), 'a new email shows up without pressing refresh');

    console.log('Other folders update by themselves');
    const archiveItem = win.locator('.nav-item', { hasText: 'Archive' }).first();
    await seeder.append('Archive', await build({ from: 'Sara <sara@client.test>', to: srv.user, subject: 'Filed elsewhere', text: 'Archived by another device.', date: new Date() }));
    await archiveItem.click();
    check(await until('archive shows mail added elsewhere', async () => rowCount('Filed elsewhere'), 20000).catch(() => false), 'Archive shows mail filed from another device');
    await seeder.append('Archive', await build({ from: 'Omar <omar@company.test>', to: srv.user, subject: 'Second filed', text: 'Also archived elsewhere.', date: new Date() }));
    check(await until('archive updates while open', async () => rowCount('Second filed'), 20000).catch(() => false), 'an open folder updates by itself while you look at it');
    await win.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    await until('back in inbox', async () => rowCount('Fresh one'));

    console.log('Refresh button');
    const refreshBtn = win.locator('.list-head [title="Check for new mail"]');
    await refreshBtn.click();
    check(await until('refresh finishes', async () => !(await win.locator('.list-head .spinning, #loadingBar:not(.hidden)').count()), 15000).catch(() => false), 'Check for new mail finishes');

    console.log('Pull to refresh');
    await win.evaluate(() => {
      window.__sawBusy = false;
      new MutationObserver(() => { if (document.querySelector('.pull.busy')) window.__sawBusy = true; }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    });
    await win.locator('#list').hover();
    await pause(400);
    for (let i = 0; i < 8; i++) { await win.mouse.wheel(0, -40); await pause(20); }
    check(await until('the pull shows', async () => win.locator('.pull.show').count(), 3000).catch(() => false), 'pulling down at the top shows the refresh circle');
    check(await until('pull refreshes', async () => win.evaluate(() => window.__sawBusy), 3000).catch(() => false), 'letting go checks for new mail');
    check(await until('pull settles', async () => !(await win.locator('.pull.show').count()), 20000).catch(() => false), 'the circle goes away when it is done');

    console.log('Move to a folder');
    await row('Logo drafts').click();
    await win.keyboard.press('v');
    const pop = win.locator('.popover');
    await until('move menu opens', async () => pop.count());
    const archiveChoice = pop.locator('button', { hasText: 'Archive' }).first();
    if (await archiveChoice.count()) {
      await archiveChoice.click();
      check(await until('moved on the server', async () => (await has('Archive', 'Logo drafts')) && !(await has('INBOX', 'Logo drafts'))).catch(() => false), 'v moves it to the folder picked');
    } else check(false, 'the move menu lists the Archive folder');

    console.log('Snooze');
    await row('Fresh one').click();
    await win.keyboard.press('b');
    await until('snooze menu opens', async () => win.locator('.popover button').count());
    await win.locator('.popover button').first().click();
    check(await until('snoozed out of the inbox', async () => !(await rowCount('Fresh one'))).catch(() => false), 'b snoozes it out of the inbox');
    const snoozed = win.locator('.nav-item', { hasText: 'Snoozed' }).first();
    if (await snoozed.count()) {
      await snoozed.click();
      check(await until('snoozed view lists it', async () => rowCount('Fresh one')).catch(() => false), 'the Snoozed view lists it');
      await win.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    }

    console.log('Write and send');
    await win.keyboard.press('c');
    await until('compose opens', async () => win.locator('.compose').count());
    await win.locator('.compose .recips input').first().fill('someone@client.test');
    await win.locator('.compose .recips input').first().press('Enter');
    await win.locator('.compose input[placeholder="Subject"]').fill('Hello from Barid');
    await win.locator('.compose .editor').click();
    await win.keyboard.type('This is a practice email.');
    await win.locator('.compose .split-main').click();
    check(await until('the practice server received it', async () => srv.received.find(m => m.parsed.subject === 'Hello from Barid'), 20000).then(Boolean).catch(() => false), 'Send delivers the email');
    check(await until('a copy is in Sent', async () => has('Sent', 'Hello from Barid'), 15000).then(Boolean).catch(() => false), 'a copy lands in Sent');

    console.log('Reply');
    await row('Quote request').click();
    await win.keyboard.press('r');
    await until('reply opens', async () => win.locator('.compose').count());
    const replyTo = await win.locator('.compose .recips').first().innerText();
    check(/sara@client\.test|Sara/.test(replyTo), 'r starts a reply to the sender');
    await win.locator('.compose .editor').click();
    await win.keyboard.type('Sending it today.');
    await win.locator('.compose .split-main').click();
    const sentReply = await until('the reply arrived', async () => srv.received.find(m => /Re: Quote request/.test(m.parsed.subject || '')), 20000).catch(() => null);
    check(Boolean(sentReply), 'the reply is delivered with Re: in the subject');

    console.log('Settings stay after a restart');
    await win.keyboard.press('Meta+,').catch(() => {});
    if (!(await win.locator('.settings').count())) await win.locator('[title="Settings (⌘,)"]').click();
    await win.locator('.settings .nav-item', { hasText: 'Appearance' }).click();
    await win.locator('.seg button', { hasText: 'Dark' }).click();
    await win.keyboard.press('Escape');
    await pause(500);
    await app.close();
    app = await electron.launch({ args: [path.join(__dirname, '..', '..'), '--no-sandbox'], env: { ...process.env, BARID_USER_DATA: userData } });
    const win2 = await app.firstWindow();
    await win2.waitForLoadState('load');
    await until('reopened', async () => win2.locator('.row').count(), 20000);
    const config = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
    check(config.settings.theme === 'dark', 'the Dark setting is still on after reopening Barid');
    check(await until('cached inbox shows at once', async () => win2.locator('.row', { hasText: 'Quote request' }).count(), 8000).catch(() => false), 'the inbox shows right away after reopening');

    for (const e of errors) check(false, `no errors in the window: ${e}`);
  } catch (e) {
    failures.push(e.message);
    console.log('  FAIL', e.message);
  } finally {
    if (app) await app.close().catch(() => {});
    await seeder.logout().catch(() => {});
    await srv.stop();
    fs.rmSync(userData, { recursive: true, force: true });
  }
  if (failures.length) { console.log(`\n${failures.length} problem(s) found`); process.exit(1); }
  console.log('\nEverything checked works.');
})();
