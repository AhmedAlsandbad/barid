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
// a one-page PDF with a line of text, built by hand so the test needs no extra tools
function tinyPdf(text) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const stream = `BT /F1 18 Tf 24 72 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n'; const at = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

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
    // open the folder afresh each time, so the look is never an old one
    if (seeder.mailbox && seeder.mailbox.path === mailbox) await seeder.mailboxClose().catch(() => {});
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
    win.on('pageerror', e => { errors.push(String(e)); console.log('  window error:', e.stack || String(e)); });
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
    const shot = async name => { if (!process.env.SHOTS) return; await win.waitForTimeout(450); await win.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };

    console.log('Inbox');
    await until('the inbox shows the seeded mail', async () => (await rowCount('Logo drafts')) && (await rowCount('Quote request')));
    check(true, 'all five emails show in the unified inbox');
    check(await until('Today panel', async () => /unread/i.test(await win.locator('#reader .today').innerText().catch(() => '')), 8000).catch(() => false), 'before an email is opened, the reading pane shows Today with unread mail per account');
    check(await win.locator('#reader .today .today-acct').count() >= 1, 'and each account has its own line there');
    await shot('real-inbox');

    console.log('Opening and reading');
    await row('Quote request').click();
    await until('the reading pane shows the message', async () => (await win.frameLocator('#reader iframe.mail-frame').locator('body').innerText()).includes('revised quote'));
    check(true, 'opening an email shows its text');
    const fits = await win.evaluate(() => {
      const nav = document.querySelector('#sidebar .nav'), tb = document.querySelector('#reader .toolbar');
      return { nav: !nav || nav.scrollWidth <= nav.clientWidth + 1, tb: !tb || tb.scrollWidth <= tb.clientWidth + 1 };
    });
    check(fits.nav, 'the sidebar has no sideways scrollbar');
    check(fits.tb, 'every reading toolbar button fits on screen, More included');
    const icons = await win.evaluate(() => {
      const svg = box => document.querySelector(`#sidebar [data-box="${box}"] svg`)?.innerHTML || '';
      return { toread: svg('toread'), contacts: svg('contacts') };
    });
    check(!icons.toread || icons.toread !== icons.contacts, 'To Read and Contacts have different icons');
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
      check(await until('spoken', async () => /Marked as junk.*Command Z/.test(await win.locator('#srPolite').textContent()), 3000).catch(() => false), 'VoiceOver hears the message and how to undo it');
      await win.evaluate(() => document.activeElement && document.activeElement.blur());
      await win.keyboard.press('Control+z');
      check(await until('back in the inbox', async () => (await has('INBOX', 'Your order shipped')) && !(await has('Junk', 'Your order shipped'))).catch(() => false), '⌘Z (Undo) brings it back to the inbox on the server');
      check(await until('back in the list', async () => rowCount('Your order shipped')).catch(() => false), 'and it shows in the inbox list again');
    } else check(false, 'moving to Junk offers Undo');

    console.log('Search while typing');
    await win.locator('#searchInput').fill('from:sara');
    check(await until('from:sara narrows the list', async () => (await rowCount('Quote request')) && !(await rowCount('Your order shipped')), 5000).catch(() => false), 'typing from:sara shows only Sara\'s mail, before pressing Enter');
    check(!(await win.locator('.empty', { hasText: 'Nothing found' }).count()), 'and it never says Nothing found while typing a filter');
    await win.locator('#searchInput').fill('pipeline');
    check(await until('typing hint', async () => win.locator('.empty', { hasText: 'Press Enter to search all your mail' }).count(), 5000).catch(() => false), 'a word not in the loaded mail asks to press Enter instead of saying nothing was found');

    console.log('Search');
    await win.locator('#searchInput').fill('pipeline');
    await win.locator('#searchInput').press('Enter');
    check(await until('search finds the archived email', async () => rowCount('Team meeting moved')).catch(() => false), 'search finds an archived email by a word in its text');
    check(await win.locator('#list .row', { hasText: 'Team meeting moved' }).locator('mark.hit').count() > 0, 'the word searched for is lit up in the results');
    console.log('Search scope');
    const onlyHere = win.locator('.scope-switch button', { hasText: 'Inbox' });
    if (await onlyHere.count()) {
      await onlyHere.click();
      check(await until('inbox only', async () => !(await rowCount('Team meeting moved')), 15000).catch(() => false), 'Only Inbox leaves out the archived email, like Outlook\'s Current folder');
      await win.locator('.scope-switch button', { hasText: 'All folders' }).click();
      check(await until('all folders again', async () => rowCount('Team meeting moved'), 15000).catch(() => false), 'All folders finds it again');
    } else check(false, 'search offers All folders / Only Inbox');

    console.log('Saved searches');
    await win.locator('.save-search').click();
    check(await until('saved in the sidebar', async () => win.locator('.nav-item.saved-search', { hasText: 'pipeline' }).count(), 5000).catch(() => false), 'Save search puts the search in the sidebar');
    check(await win.locator('.saved-chip').count() === 1, 'and the results say it is saved');
    await win.locator('#searchInput').press('Escape');
    await until('search cleared', async () => !(await rowCount('Team meeting moved')));
    console.log('Recent searches and ⌘F');
    await win.evaluate(() => document.activeElement && document.activeElement.blur());
    await win.keyboard.press('Control+f');
    check(await win.evaluate(() => document.activeElement && document.activeElement.id === 'searchInput'), '⌘F jumps to the search box');
    check(await until('recent', async () => win.locator('.search-suggest.recent .sg-recent', { hasText: 'pipeline' }).count(), 3000).catch(() => false), 'clicking into an empty search box shows recent searches');
    await win.evaluate(() => document.activeElement && document.activeElement.blur());
    await win.locator('.nav-item.saved-search', { hasText: 'pipeline' }).click();
    check(await until('saved search runs', async () => rowCount('Team meeting moved'), 15000).catch(() => false), 'clicking a saved search shows its results again');
    check(await win.locator('.nav-item.saved-search.active').count() === 1 && await win.locator('.nav .nav-item.active').count() === 1, 'and only it is marked as the open one');
    await shot('saved-search');
    await win.locator('.nav-item.saved-search', { hasText: 'pipeline' }).click({ button: 'right' });
    await win.locator('.popover button', { hasText: 'Rename' }).click();
    await win.locator('.saved-sheet input.input').fill('Pipeline mail');
    await win.locator('.saved-sheet button[type=submit]').click();
    check(await until('renamed', async () => win.locator('.nav-item.saved-search', { hasText: 'Pipeline mail' }).count(), 3000).catch(() => false), 'a saved search can be renamed');
    await pause(400);
    const keptSearch = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8')).settings.savedSearches || [];
    check(keptSearch.length === 1 && keptSearch[0].query === 'pipeline' && keptSearch[0].name === 'Pipeline mail', 'it is kept in Barid\'s settings');
    await win.locator('.nav-item.saved-search').click({ button: 'right' });
    await win.locator('.popover button', { hasText: 'Remove saved search' }).click();
    check(await until('removed', async () => !(await win.locator('.nav-item.saved-search').count()), 3000).catch(() => false), 'and removed');
    await win.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    await until('back to the inbox', async () => !(await rowCount('Team meeting moved')));

    console.log('New mail arrives by itself');
    await seeder.append('INBOX', await build({ from: 'Mona <mona@client.test>', to: srv.user, subject: 'Fresh one', text: 'Just arrived.', date: new Date() }));
    check(await until('new mail shows without clicking', async () => rowCount('Fresh one'), 20000).catch(() => false), 'a new email shows up without pressing refresh');

    console.log('Other folders update by themselves');
    if (!(await win.locator('.nav-item', { hasText: 'Archive' }).count())) await win.locator('.nav-more').click().catch(() => {});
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

    check(await until('account folders shown open', async () => win.locator('.nav-item.sub', { hasText: 'Archive' }).count()).catch(() => false), 'every folder of the account shows in the sidebar without clicking, like Outlook');
    check(await until('all folders updated', async () => win.locator('#sidebarFoot .sync-note', { hasText: /All folders are up to date|Updating/ }).count(), 20000).catch(() => false), 'the bottom of the sidebar shows folders updating, then up to date');
    await shot('real-folders');

    console.log('Pull to refresh');
    await win.evaluate(() => {
      window.__sawBusy = false;
      window.__pullSaid = '';
      new MutationObserver(() => {
        if (document.querySelector('.pull.busy')) window.__sawBusy = true;
        const done = document.querySelector('.pull.done .pull-text');
        if (done) window.__pullSaid = done.textContent;
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    });
    await win.locator('#list').hover();
    await pause(400);
    for (let i = 0; i < 8; i++) { await win.mouse.wheel(0, -40); await pause(20); }
    check(await until('the pull shows', async () => win.locator('.pull.show').count(), 3000).catch(() => false), 'pulling down at the top brings down the envelope');
    await shot('real-pull');
    check(await until('pull refreshes', async () => win.evaluate(() => window.__sawBusy), 3000).catch(() => false), 'letting go checks for new mail');
    check(await until('pull reports', async () => win.evaluate(() => /caught up|new email/.test(window.__pullSaid)), 20000).catch(() => false), 'when it is done it says what it found');
    check(await until('pull settles', async () => !(await win.locator('.pull.show').count()), 20000).catch(() => false), 'the envelope goes away when it is done');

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
    await win.locator('.compose .fmt [title="Emoji"]').click();
    await win.locator('.popover .emoji-grid button').nth(8).click();
    check(/\u{1F44D}/u.test(await win.locator('.compose .editor').innerText()), 'the emoji button puts an emoji in the message');
    await win.locator('.compose .fmt [title="Text colour"]').click();
    check(await win.locator('.popover .swatch').count() >= 9, 'text colour and highlight swatches are there');
    await win.keyboard.press('Escape');
    check(await win.locator('.compose .fmt [title="Numbered list"]').count() && await win.locator('.compose .fmt [title="Text size"]').count() && await win.locator('.compose .fmt [title="Insert a picture"]').count(), 'numbered list, text size and picture buttons are in the toolbar');
    // a pasted picture (a tiny red square) goes inside the email
    await win.locator('.compose .editor').click();
    await win.keyboard.press('End');
    await win.evaluate(() => document.execCommand('insertHTML', false, '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP4z8DwHwyhJBgYADm3B/m1yHUuAAAAAElFTkSuQmCC" alt="">'));
    await shot('compose-tools');
    await win.locator('.compose .split-main').click();
    check(await until('the practice server received it', async () => srv.received.find(m => m.parsed.subject === 'Hello from Barid'), 20000).then(Boolean).catch(() => false), 'Send delivers the email');
    const hello = srv.received.find(m => m.parsed.subject === 'Hello from Barid');
    const helloRaw = hello ? hello.raw.toString() : '';
    check(hello && /src="?cid:pic1\./.test(helloRaw.replace(/=\r?\n/g, '').replace(/=3D/g, '=')) && !/data:image/.test(helloRaw) && hello.parsed.attachments.some(a => a.contentType === 'image/png' && a.cid), 'a pasted picture travels inside the email, so it shows in any mail app');
    check(await until('a copy is in Sent', async () => has('Sent', 'Hello from Barid'), 15000).then(Boolean).catch(() => false), 'a copy lands in Sent');

    console.log('Reply');
    await row('Quote request').click();
    await until('the email is open', async () => win.locator('#reader .msg-actions [title="Reply"]').count());
    await win.locator('#reader .msg-actions [title="Reply"]').first().click();
    check(await until('reply box opens', async () => win.locator('.compose').count(), 5000).catch(() => false), 'the Reply button inside the email opens the reply box');
    await win.keyboard.press('Escape');
    await until('reply box closed', async () => !(await win.locator('.compose').count()), 5000).catch(() => {});
    await win.locator('#reader .quick-reply').first().focus();
    await win.keyboard.press('Enter');
    check(await until('reply box opens from the keyboard', async () => win.locator('.compose').count(), 5000).catch(() => false), 'the Reply to… bar opens the reply box with Enter too');
    await win.keyboard.press('Escape');
    await until('reply box closed', async () => !(await win.locator('.compose').count()), 5000).catch(() => {});
    if (await win.locator('#reader .qr-open').count()) {
      await win.locator('#reader .qr-open').first().click();
      const qr = await until('inline reply opens', async () => win.locator('#reader .qr-editor').count(), 5000).then(() => win.evaluate(() => {
        const ed = document.querySelector('#reader .qr-editor');
        return { focused: document.activeElement === ed, placeholder: ed.dataset.placeholder || '' };
      })).catch(() => ({}));
      check(qr.focused && /reply/i.test(qr.placeholder), 'the inline reply opens ready to type, with a hint in the empty box');
      await win.keyboard.press('Escape');
      check(await until('inline reply closes', async () => !(await win.locator('#reader .qr-editor').count()), 3000).catch(() => false), 'Esc puts an empty inline reply away');
    }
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

    console.log('Row buttons and right-click');
    await win.keyboard.press('Escape').catch(() => {});
    await until('compose closed', async () => !(await win.locator('.compose').count()), 8000).catch(() => {});
    await until('order row is back', async () => rowCount('Your order shipped'));
    await row('Your order shipped').hover();
    const boxes = await win.locator('.row', { hasText: 'Your order shipped' }).first().locator('.hover-actions .icon-btn').evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return [r.left, r.right]; }));
    check(boxes.length >= 4 && boxes.every((b, i) => i === 0 || b[0] >= boxes[i - 1][1] - 0.5), 'the buttons on a row sit side by side without covering each other');
    const cover = await win.locator('.row', { hasText: 'Your order shipped' }).first().evaluate(r => {
      const a = r.querySelector('.hover-actions').getBoundingClientRect(), p = r.querySelector('.prev').getBoundingClientRect();
      return { clear: a.bottom <= p.top + 0.5, timeHidden: getComputedStyle(r.querySelector('.when')).display === 'none' };
    });
    check(cover.clear && cover.timeHidden, 'the row buttons sit on the name line, where the time was, and leave the preview line readable');
    await shot('real-hover');
    const seenNow = (await has('INBOX', 'Your order shipped')).seen;
    await win.locator('.row', { hasText: 'Your order shipped' }).first().locator('.hover-actions [data-act="unread"]').click();
    check(await until('read state flipped on the server', async () => (await has('INBOX', 'Your order shipped')).seen === !seenNow).catch(() => false), 'the read / unread button on a row changes it on the server');

    await row('Your order shipped').click({ button: 'right' });
    await until('row menu opens', async () => win.locator('.popover button', { hasText: 'Rules' }).count());
    await shot('real-row-menu');
    await win.locator('.popover button').filter({ has: win.locator('span', { hasText: /^Star$/ }) }).click();
    check(await until('starred from the menu', async () => (await has('INBOX', 'Your order shipped')).flagged).catch(() => false), 'Star from the right-click menu stars it on the server');
    await row('Your order shipped').click({ button: 'right' });
    await win.locator('.popover button', { hasText: 'Move to' }).click();
    await until('folder list opens', async () => win.locator('.popover .pop-title', { hasText: 'Move to' }).count());
    await win.locator('.popover button', { hasText: 'Archive' }).first().click();
    check(await until('moved from the menu', async () => (await has('Archive', 'Your order shipped')) && !(await has('INBOX', 'Your order shipped'))).catch(() => false), 'Move to… from the right-click menu moves it on the server');

    console.log('Make a rule from an email');
    await row('Quote request').click({ button: 'right' });
    await win.locator('.popover button', { hasText: 'Rules' }).click();
    check(await until('rules submenu', async () => win.locator('.popover button', { hasText: 'Always move messages from' }).count()).catch(() => false), 'right-click › Rules offers Always move messages from…, like Outlook');
    await shot('real-rules-menu');
    await win.locator('.popover button', { hasText: 'Create rule' }).click();
    await until('rules open', async () => win.locator('.settings .rule-form').count());
    const ruleText = await win.locator('.settings .rule-form input.input').first().inputValue();
    check(ruleText === 'sara@client.test', 'Rules › Create rule opens Rules with the sender already filled in');
    await shot('real-rule');
    await win.keyboard.press('Escape');
    await until('settings closed', async () => !(await win.locator('.settings').count()), 5000).catch(() => {});

    console.log('Reading view');
    await row('Quote request').click();
    await until('message open', async () => win.locator('#reader .msg-actions').count());
    check((await win.locator('#reader .msg:not(.collapsed) .msg-actions .icon-btn').count()) >= 3, 'each open message has its own reply, forward and more buttons');
    const frameH = await win.locator('#reader iframe.mail-frame').last().evaluate(f => f.getBoundingClientRect().height);
    check(frameH < 110, `a one-line email leaves no big empty space under it (${Math.round(frameH)}px)`);
    await win.locator('#reader .to-line').last().click();
    check(await until('details show', async () => win.locator('#reader .msg-details').count(), 3000).catch(() => false), 'clicking "to …" shows who it was sent to and when');
    await shot('real-reader');

    console.log('Everything with one person');
    await win.locator('#reader .msg-head .sender-link.name', { hasText: 'Sara' }).first().click();
    check(await until('person card shows', async () => win.locator('.person-card', { hasText: 'sara@client.test' }).count()).catch(() => false), 'clicking the sender shows their card');
    check(await until('their mail in every folder', async () => (await rowCount('Filed elsewhere')) && (await rowCount('Quote request'))).catch(() => false), 'it lists their mail from every folder, not only the inbox');
    check(!(await rowCount('Fresh one')), 'and nobody else\'s mail');
    await row('Filed elsewhere').click();
    check(await until('found email opens', async () => (await win.locator('#reader .msg .msg-body').count()) && /Archived by another device/.test(await win.locator('#reader iframe.mail-frame').first().contentFrame().locator('body').innerText().catch(() => ''))).catch(() => false), 'an email opened from their card shows its message, not an empty reader');
    await shot('real-person');
    await win.locator('.person-card [title="Close"]').click();
    check(await until('back to the inbox', async () => !(await win.locator('.person-card').count()) && (await rowCount('Quote request'))).catch(() => false), 'closing the card goes back to the inbox');

    console.log('Subscriptions and quick filters');
    for (let i = 0; i < 2; i++) {
      await seeder.append('INBOX', await build({ from: 'Deals <deals@shop.test>', to: srv.user, subject: `Weekend sale ${i}`, text: 'Big sale', date: new Date(Date.now() - i * 3600e3),
        headers: { 'List-Unsubscribe': '<https://unsubscribe.shop.test/stop>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }));
    }
    await win.locator('#listHead .refresh-btn').click();
    check(await until('newsletter arrives', async () => rowCount('Weekend sale')).catch(() => false), 'the newsletter shows in the inbox');
    await win.locator('.filters.quick .chip[data-filter="newsletters"]').click();
    check(await until('only newsletters', async () => (await rowCount('Weekend sale')) && !(await rowCount('Quote request'))).catch(() => false), 'the Newsletters filter shows only newsletters');
    await win.locator('.filters.quick .chip[data-filter="newsletters"]').click();
    check(await until('filter off', async () => rowCount('Quote request')).catch(() => false), 'tapping it again shows everything');
    if (!(await win.locator('.nav-item', { hasText: 'Subscriptions' }).count())) await win.locator('.nav-more').click();
    await win.locator('.nav-item', { hasText: 'Subscriptions' }).click();
    const subRow = win.locator('.sub-row[data-address="deals@shop.test"]');
    check(await until('subscriptions page', async () => subRow.count()).catch(() => false), 'Subscriptions lists the newsletter');
    check(/2 emails/.test(await subRow.innerText()) && /never opened/.test(await subRow.innerText()), 'it says how many came and that none were opened');
    check(!(await win.locator('.sub-row[data-address="sara@client.test"]').count()), 'people are not listed as newsletters');
    await shot('real-subscriptions');
    await subRow.locator('[data-act="filter"]').click();
    await win.locator('.popover button', { hasText: 'Newsletters folder' }).click();
    check(await until('filtered', async () => /Goes to Newsletters/.test(await subRow.innerText())).catch(() => false), 'filtering moves them to a Newsletters folder and says so');
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
    check((cfg.settings.rules || []).some(r => r.contains === 'deals@shop.test' && r.action === 'move'), 'a rule keeps filtering new ones');
    const inNews = await seeder.status('Newsletters', { messages: true }).catch(() => ({ messages: 0 }));
    check(inNews.messages === 2, 'both emails are in the Newsletters folder on the server');
    await shot('real-subscriptions-filtered');
    await win.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    check(await until('inbox back', async () => (await rowCount('Quote request')) && !(await rowCount('Weekend sale'))).catch(() => false), 'the inbox no longer has them');

    console.log('Make folders');
    check(!(await win.locator('.nav-item', { hasText: /^VIP/ }).count()), 'there is no VIP in the sidebar any more');
    check(!(await win.locator('.nav-item.app-item', { hasText: 'Slack' }).count()), 'Slack is not in the apps list');
    check(!(await win.locator('.nav-item.new-folder').count()), 'New folder is not a button in the sidebar any more');
    const sidebarNewFolder = async () => {
      await win.locator('.nav-item', { hasText: 'Inbox' }).first().click({ button: 'right' });
      await win.locator('.popover button', { hasText: 'New folder' }).click();
    };
    await sidebarNewFolder();
    await until('new folder window', async () => win.locator('.folder-sheet input.input').count(), 5000);
    await win.locator('.folder-sheet input.input').fill('Clients');
    await shot('real-new-folder');
    await win.locator('.folder-sheet button[type=submit]').click();
    const folderOnServer = async name => (await seeder.list()).some(f => f.path === name || f.name === name);
    check(await until('folder made on the server', async () => folderOnServer('Clients')).catch(() => false), 'New folder makes the folder on the server');
    check(await until('folder in favourites', async () => win.locator('.nav-item', { hasText: 'Clients' }).count()).catch(() => false), 'and it shows in the sidebar straight away');
    await sidebarNewFolder();
    await until('new folder window again', async () => win.locator('.folder-sheet input.input').count(), 5000);
    await win.locator('.folder-sheet input.input').fill('clients');
    await win.locator('.folder-sheet button[type=submit]').click();
    check(await until('same name refused', async () => /already a folder/.test(await win.locator('.folder-sheet .field-err').innerText())).catch(() => false), 'a second folder with the same name is refused with a clear message');
    await win.keyboard.press('Escape');
    check(await until('window closes', async () => !(await win.locator('.folder-sheet').count()), 3000).catch(() => false), 'Escape closes the New folder window');
    await seeder.append('INBOX', await build({ from: 'Billing <billing@shop.test>', to: srv.user, subject: 'Invoice 42', text: 'Your invoice.', date: new Date() }));
    await until('invoice arrives', async () => rowCount('Invoice 42'), 20000);
    await row('Invoice 42').click();
    await win.keyboard.press('v');
    await until('move menu opens again', async () => win.locator('.popover').count());
    await win.locator('.popover button', { hasText: 'New folder' }).click();
    await until('new folder from move', async () => win.locator('.folder-sheet input.input').count(), 5000);
    await win.locator('.folder-sheet input.input').fill('Receipts');
    await win.locator('.folder-sheet button[type=submit]').click();
    check(await until('moved into the new folder', async () => (await folderOnServer('Receipts')) && (await has('Receipts', 'Invoice 42')) && !(await has('INBOX', 'Invoice 42'))).catch(() => false), 'Move to › New folder makes the folder and moves the email into it');

    console.log('Right-click a folder: rename, mark all read, delete');
    await seeder.mailboxCreate('Old projects');
    await seeder.append('Old projects', await build({ from: 'pm@client.test', to: srv.user, subject: 'Phase one', text: 'Done.', date: new Date() }));
    await win.locator('[title="Check for new mail"]').first().click();
    const acctFolder = name => win.locator('.nav-item.sub', { hasText: name }).first();
    await until('folder listed', async () => acctFolder('Old projects').count(), 20000).catch(() => {});
    await win.evaluate(() => window.barid.call('refreshAllFolders')).catch(() => {});
    await until('folder unread count', async () => /1/.test(await acctFolder('Old projects').innerText()), 20000).catch(() => {});
    await acctFolder('Old projects').click({ button: 'right' });
    await shot('real-folder-menu');
    check(await win.locator('.popover button', { hasText: 'Rename' }).count() && await win.locator('.popover button', { hasText: 'Delete folder' }).count(), 'right-clicking a folder offers Rename and Delete, like Outlook');
    if (await win.locator('.popover button', { hasText: 'Mark all as read' }).count()) {
      await win.locator('.popover button', { hasText: 'Mark all as read' }).click();
      const st = async () => (await seeder.status('Old projects', { unseen: true })).unseen;
      check(await until('all read on server', async () => (await st()) === 0, 8000).catch(() => false), 'Mark all as read marks the whole folder read on the server');
      await acctFolder('Old projects').click({ button: 'right' });
    }
    await win.locator('.popover button', { hasText: 'Rename' }).click();
    await until('rename window', async () => win.locator('.folder-sheet input.input').count(), 5000);
    await win.locator('.folder-sheet input.input').fill('Archive 2025');
    await win.locator('.folder-sheet button[type=submit]').click();
    check(await until('renamed on server', async () => (await folderOnServer('Archive 2025')) && !(await folderOnServer('Old projects')), 8000).catch(() => false), 'Rename changes the folder name on the server');
    check(await until('renamed in sidebar', async () => acctFolder('Archive 2025').count(), 8000).catch(() => false), 'and in the sidebar');
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
    await acctFolder('Archive 2025').click({ button: 'right' });
    await win.locator('.popover button', { hasText: 'Delete folder' }).click();
    check(await until('deleted on server', async () => !(await folderOnServer('Archive 2025')), 8000).catch(() => false), 'Delete folder removes it from the server after you confirm');

    console.log('Important, read receipts, Show original, forward as attachment');
    await seeder.append('INBOX', await build({ from: 'Boss <boss@client.test>', to: srv.user, subject: 'Urgent: contract', messageId: '<urgent-ui@client.test>', date: new Date(), text: 'Please sign today.',
      headers: { Importance: 'High', 'X-Priority': '1 (Highest)', 'Disposition-Notification-To': 'boss@client.test',
        'Authentication-Results': 'mx.barid.test; spf=pass smtp.mailfrom=client.test; dkim=pass header.d=client.test; dmarc=pass' } }));
    await win.locator('.nav-item[data-box="inbox"]').click();
    await win.locator('[title="Check for new mail"]').first().click();
    await until('urgent email listed', async () => rowCount('Urgent: contract'), 20000);
    check(await row('Urgent: contract').locator('.badges .imp').count(), 'an email the sender marked important shows a red ! in the list');
    await row('Urgent: contract').click();
    await until('urgent open', async () => win.locator('#reader .imp-chip').count(), 15000).catch(() => {});
    check(await win.locator('#reader .imp-chip').count(), 'and says Important when you open it');
    check(await win.locator('#reader .receipt-bar').count(), 'Barid asks before sending the read receipt the sender wanted');
    await shot('important-receipt');
    const sentBefore = srv.received.length;
    await win.locator('#reader .receipt-bar button', { hasText: 'Send receipt' }).click();
    check(await until('receipt arrived', async () => srv.received.slice(sentBefore).find(m => /^Read: Urgent: contract/.test(m.parsed.subject || '')), 15000).then(Boolean).catch(() => false), 'Send receipt tells the sender you read it');
    check(!(await win.locator('#reader .receipt-bar').count()), 'and the bar goes away');
    await win.locator('#reader .msg:not(.collapsed) .msg-actions [title="More"]').first().click();
    await win.locator('.popover button', { hasText: 'Show original' }).click();
    check(await until('original open', async () => win.locator('.orig-sheet .orig-source').count(), 8000).catch(() => false), 'Show original opens the email as it arrived');
    check((await win.locator('.orig-sheet .orig-pill.ok').count()) === 3, 'with the sender checks (SPF, DKIM, DMARC) shown as passed');
    await shot('show-original');
    await win.keyboard.press('Escape');
    await until('original closed', async () => !(await win.locator('.orig-sheet').count()), 5000).catch(() => {});
    await win.locator('#reader .msg:not(.collapsed) .msg-actions [title="More"]').first().click();
    await win.locator('.popover button', { hasText: 'Forward as attachment' }).click();
    await until('compose opens', async () => win.locator('.compose').count());
    check(await win.locator('.compose .rchip.eml').count(), 'Forward as attachment puts the whole email in as a file');
    await win.locator('.compose .recips input').first().fill('lawyer@firm.test');
    await win.locator('.compose .recips input').first().press('Enter');
    await win.locator('.compose [data-opt="important"]').click();
    await win.locator('.compose [data-opt="readReceipt"]').click();
    check(await win.locator('.compose [data-opt="important"].on').count() && await win.locator('.compose [data-opt="readReceipt"].on').count(), 'Important and Receipt switch on in the new message');
    await shot('forward-attachment');
    await win.locator('.compose .split-main').click();
    const fwd = await until('forward arrived', async () => srv.received.find(m => m.parsed.subject === 'Fwd: Urgent: contract'), 25000).catch(() => null);
    check(fwd && /message\/rfc822/i.test(fwd.raw.toString()) && /Please sign today/.test(fwd.raw.toString()), 'the forwarded email arrives as an attachment');
    check(fwd && fwd.parsed.headers.get('priority') === 'high' && fwd.parsed.headers.get('disposition-notification-to'), 'marked important, asking for a read receipt');

    console.log('Empty Junk');
    await seeder.append('Junk', await build({ from: 'promo@spam.test', to: srv.user, subject: 'You won a prize', text: 'Click.' }));
    await win.evaluate(() => window.barid.call('refreshAllFolders')).catch(() => {});
    await acctFolder('Junk').click({ button: 'right' });
    check(await win.locator('.popover button', { hasText: 'Empty Junk' }).count(), 'right-clicking Junk offers Empty Junk');
    await win.locator('.popover button', { hasText: 'Empty Junk' }).click();
    check(await until('junk empty', async () => (await seeder.status('Junk', { messages: true })).messages === 0, 8000).catch(() => false), 'Empty Junk deletes what is in Junk, after you confirm');

    console.log('Contacts');
    await win.locator('.nav-item[data-box="contacts"]').click();
    await until('contacts open', async () => win.locator('.contacts-sheet').count(), 5000);
    check(await until('people listed', async () => win.locator('.contacts-sheet .ct-row', { hasText: 'boss@client.test' }).count(), 5000).catch(() => false), 'Contacts lists the people you email');
    await win.locator('.contacts-sheet .ct-row', { hasText: 'boss@client.test' }).click();
    await win.locator('.ct-form [name=name]').fill('Omar Khalil');
    await win.locator('.ct-form [name=company]').fill('Client Co');
    await win.locator('.ct-form [name=phone]').fill('+971 50 123 4567');
    await win.locator('.ct-form button[type=submit]').click();
    check(await until('saved', async () => win.locator('.contacts-sheet .ct-row', { hasText: 'Omar Khalil' }).count(), 5000).catch(() => false), 'you can give a contact a name, company and phone');
    await win.locator('.contacts-sheet .ct-tools button').click();
    await win.locator('.ct-form [name=name]').fill('Lina Mostafa');
    await win.locator('.ct-form [name=address]').fill('lina@studio.test');
    await win.locator('.ct-form button[type=submit]').click();
    const added = await until('added', async () => win.locator('.contacts-sheet .ct-row', { hasText: 'Lina Mostafa' }).count(), 5000).catch(() => false);
    if (!added) console.log('    contacts now:', JSON.stringify(await win.evaluate(() => ({ err: document.querySelector('.ct-form .err-text')?.textContent, head: document.querySelector('.ct-form h3')?.textContent, name: document.querySelector('.ct-form [name=name]')?.value, rows: [...document.querySelectorAll('.contacts-sheet .ct-row b')].map(b => b.textContent) }))));
    check(added, 'and add a new contact by hand');
    await win.locator('.contacts-sheet .ct-row', { hasText: 'Omar Khalil' }).click();
    await shot('contacts');
    const saved = await win.evaluate(() => window.barid.call('person', 'boss@client.test'));
    check(saved.name === 'Omar Khalil' && saved.company === 'Client Co', 'the contact is saved in Barid');
    await win.keyboard.press('Escape');
    await until('contacts closed', async () => !(await win.locator('.contacts-sheet').count()), 5000).catch(() => {});

    console.log('Add account from the sidebar');
    await win.locator('.nav-item', { hasText: 'Add account' }).click();
    check(await until('provider picker', async () => win.locator('.picker-sheet .provider[data-provider="gmail"]').count(), 5000).catch(() => false), 'Add account opens the provider picker, not a bare form');
    check(/browser/i.test(await win.locator('.picker-sheet .provider[data-provider="gmail"]').innerText()), 'Gmail offers to sign in with the browser');
    check(await win.locator('.picker-sheet .provider[data-provider="yahoo"]').count() && await win.locator('.picker-sheet .provider[data-provider="outlook"]').count(), 'and so do Outlook / Hotmail and Yahoo');
    await shot('real-add-account');
    await win.locator('.picker-sheet .picker-foot .link-btn').click();
    check(await until('password form', async () => win.locator('.sheet input[type=password], .sheet input[type=email]').count(), 5000).catch(() => false), 'the email and password form is still there for other mail');
    await win.keyboard.press('Escape');
    await until('sheet closed', async () => !(await win.locator('.overlay .sheet').count()), 5000).catch(() => {});

    console.log('Newest on top, invites, previews, own window');
    const t0 = Date.now();
    await seeder.append('INBOX', await build({ from: 'Dana <dana@team.test>', to: srv.user, subject: 'Budget plan', messageId: '<bp1@team.test>', text: 'First version of the budget.', date: new Date(t0 - 120e3) }));
    await seeder.append('INBOX', await build({ from: 'Dana <dana@team.test>', to: srv.user, subject: 'Re: Budget plan', messageId: '<bp2@team.test>', inReplyTo: '<bp1@team.test>', references: '<bp1@team.test>', text: 'Second version, with the changes.', date: new Date(t0 - 60e3) }));
    const ical = ['BEGIN:VCALENDAR', 'METHOD:REQUEST', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:review-9@client.test', 'SEQUENCE:0',
      'DTSTART:20270110T060000Z', 'DTEND:20270110T070000Z', 'SUMMARY:Contract review', 'LOCATION:Room 2',
      'ORGANIZER;CN=Sara:mailto:sara@client.test', `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Tester:mailto:${srv.user}`,
      'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    await seeder.append('INBOX', await build({ from: 'Sara <sara@client.test>', to: srv.user, subject: 'Invitation: Contract review', text: 'See you there.', icalEvent: { method: 'REQUEST', content: ical },
      attachments: [{ filename: 'agenda.txt', content: 'Agenda\n1. Terms\n2. Dates' }, { filename: 'brief.pdf', content: tinyPdf('Contract brief') }], date: new Date(t0) }));
    await until('new threads arrive', async () => (await rowCount('Budget plan')) && (await rowCount('Contract review')), 20000);

    await row('Budget plan').click();
    await until('both messages show', async () => (await win.locator('#reader .msg').count()) === 2);
    // each message's text is in its own frame inside the card
    const msgText = async i => win.locator('#reader .msg').nth(i).frameLocator('iframe').locator('body').innerText({ timeout: 3000 }).catch(() => win.locator('#reader .msg').nth(i).innerText());
    check(await until('newest first', async () => /Second version/.test(await msgText(0)) && /First version/.test(await msgText(1)), 8000).catch(() => false), 'the newest message in a conversation is on top');
    check(await win.locator('#reader .quick-reply.top').count() === 1, 'and the quick reply sits above it');
    await shot('newest-first');

    await row('Contract review').click();
    check(await until('invite card shows', async () => win.locator('#reader .invite', { hasText: 'Contract review' }).count()).catch(() => false), 'a meeting invite shows as a card with its title');
    check(/Room 2/.test(await win.locator('#reader .invite').innerText()), 'the card shows where it is');
    check(!(await win.locator('#reader .att', { hasText: /attachment-1|\.ics/ }).count()), 'the invite\'s calendar file is not listed again under the email');
    await shot('invite');
    await win.locator('#reader .invite-answers button[data-answer="yes"]').click();
    const rsvp = await until('the answer arrived', async () => srv.received.find(m => /^Accepted: Contract review/.test(m.parsed.subject || '')), 20000).catch(() => null);
    check(Boolean(rsvp) && rsvp.envelope.rcptTo.map(r => r.address).join() === 'sara@client.test', 'Yes sends the answer to the organizer only');
    check(Boolean(rsvp) && /PARTSTAT=ACCEPTED/.test(rsvp.raw.toString().replace(/\r?\n[ \t]/g, '')), 'and says it is accepted, in a form calendars understand');
    check(await until('chosen answer shows', async () => win.locator('#reader .invite-answers button.chosen[data-answer="yes"]').count(), 5000).catch(() => false), 'the card shows Yes as chosen');

    const attTile = win.locator('#reader .att', { hasText: 'agenda.txt' }).first();
    await attTile.focus();
    const attState = await attTile.evaluate(el => ({ label: el.getAttribute('aria-label') || '', wraps: getComputedStyle(el.querySelector('.fn')).whiteSpace }));
    check(attState.label.startsWith('agenda.txt') && attState.wraps === 'normal', 'a file reached with the keyboard shows and says its whole name');
    await win.locator('#reader .att', { hasText: 'agenda.txt' }).first().click();
    check(await until('preview opens', async () => win.locator('.quicklook .ql-text', { hasText: 'Terms' }).count(), 8000).catch(() => false), 'clicking an attachment previews it inside Barid');
    await pause(600);
    await shot('preview');
    await win.keyboard.press('ArrowRight');
    check(await until('pdf preview', async () => win.locator('.quicklook iframe.ql-pdf').count(), 8000).catch(() => false), 'the right arrow goes to the next file, and a PDF shows in the preview');
    await pause(3000);
    // the PDF is drawn by Chromium's own viewer, which only Electron's capture can see: count the white page in it
    const stageBox = await win.locator('.quicklook iframe.ql-pdf').boundingBox();
    const pdfShot = await app.evaluate(async ({ BrowserWindow }, r) => {
      const img = (await BrowserWindow.getFocusedWindow().webContents.capturePage(r));
      const px = img.toBitmap(); let white = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] > 240 && px[i + 1] > 240 && px[i + 2] > 240) white++;
      return { white: white / (px.length / 4), png: img.toPNG().toString('base64') };
    }, { x: Math.round(stageBox.x), y: Math.round(stageBox.y), width: Math.round(stageBox.width), height: Math.round(stageBox.height) }).catch(() => null);
    check(Boolean(pdfShot) && pdfShot.white > 0.2, `the PDF page is actually drawn in the preview (${pdfShot ? Math.round(pdfShot.white * 100) : 0}% page)`);
    if (process.env.SHOTS && pdfShot) fs.writeFileSync(path.join(process.env.SHOTS, 'preview-pdf.png'), Buffer.from(pdfShot.png, 'base64'));
    await win.keyboard.press('Escape');
    check(await until('preview closes', async () => !(await win.locator('.quicklook').count()), 3000).catch(() => false), 'Escape closes the preview');

    const windowsBefore = app.windows().length;
    const popupP = app.waitForEvent('window', { timeout: 10000 }).catch(() => null);
    await row('Budget plan').dblclick();
    const popup = await popupP;
    check(Boolean(popup) && app.windows().length === windowsBefore + 1, 'double-clicking an email opens it in its own window');
    if (popup) {
      check(await until('own window shows the email', async () => /Budget plan/.test(await popup.locator('#reader').innerText()) && (await popup.locator('#reader .msg').count()) === 2, 15000).catch(() => false), 'and that window shows the email');
      check(!(await popup.locator('#list').isVisible().catch(() => false)), 'the own window shows only the email, not the list');
      if (process.env.SHOTS) await popup.screenshot({ path: path.join(process.env.SHOTS, 'own-window.png') });
      await popup.close();
    }

    console.log('Motion');
    const toastRun = () => win.evaluate(async () => {
      const u = await import('./util.js');
      const box = document.getElementById('toasts');
      const t = u.toast('Motion check');
      u.dismissToast(t);
      const leaving = t.classList.contains('leaving') && t.isConnected;
      await new Promise(r => setTimeout(r, 450));
      return { leaving, gone: !box.contains(t) };
    });
    const tr = await toastRun();
    check(tr.leaving && tr.gone, 'a toast shrinks away instead of vanishing, so the ones below don\u2019t jump');
    await win.emulateMedia({ reducedMotion: 'reduce' });
    const tr2 = await toastRun();
    check(!tr2.leaving && tr2.gone, 'with Reduce motion on, it goes straight away');
    await win.emulateMedia({ reducedMotion: null });

    console.log('Settings stay after a restart');
    await win.keyboard.press('Meta+,').catch(() => {});
    if (!(await win.locator('.settings').count())) await win.locator('[title="Settings (⌘,)"]').click();
    await win.locator('.settings .nav-item', { hasText: 'Appearance' }).click();
    console.log('Mailbird and Outlook styles');
    for (const look of ['mailbird', 'outlook']) {
      await win.locator(`.look-card[data-look="${look}"]`).click();
      check(await until(`${look} style on`, async () => win.evaluate(l => document.body.classList.contains('look-' + l), look), 5000).catch(() => false), `picking the ${look === 'mailbird' ? 'Mailbird' : 'Outlook'} style changes the whole app`);
      await win.keyboard.press('Escape');
      await until('settings closed', async () => !(await win.locator('.settings').count()), 5000).catch(() => {});
      await row('Quote request').click().catch(() => {});
      await pause(600);
      await shot('look-' + look);
      await win.locator('[title="Settings (⌘,)"]').click();
      await win.locator('.settings .nav-item', { hasText: 'Appearance' }).click();
    }
    await win.locator('.look-card[data-look="barid"]').click();
    check(await until('barid style back', async () => win.evaluate(() => document.body.classList.contains('look-barid')), 5000).catch(() => false), 'and Barid\'s own style comes back');
    console.log('Automatic replies');
    await win.locator('.settings .nav-item', { hasText: 'Automatic replies' }).click();
    await win.locator('.settings label.toggle', { hasText: 'Send automatic replies' }).locator('input').check();
    await win.locator('.settings .ar-samples .chip', { hasText: 'Out of office' }).click();
    check(await until('auto reply on', async () => (await win.locator('.ar-status.on').count()) > 0, 5000).catch(() => false), 'turning on automatic replies with a message says they are on');
    await pause(600);
    await shot('autoreply-settings');
    await win.keyboard.press('Escape');
    check(await until('bar shows', async () => win.locator('.autoreply-bar').isVisible(), 5000).catch(() => false), 'the sidebar shows that automatic replies are on, like Outlook');
    await shot('autoreply-bar');
    await win.locator('.autoreply-bar button', { hasText: 'Turn off' }).click();
    check(await until('bar gone', async () => !(await win.locator('.autoreply-bar').count()), 5000).catch(() => false), 'and Turn off switches them off in one click');
    await win.locator('[title="Settings (⌘,)"]').click();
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
