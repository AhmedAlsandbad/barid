'use strict';
// Opens Barid in demo mode (made-up mail, no network) and saves screenshots.
// Usage: node scripts/screenshots.js [outDir]   (on Linux run it under xvfb-run)
const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright');

const out = path.resolve(process.argv[2] || 'shots');
fs.mkdirSync(out, { recursive: true });

async function launch(env) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-shots-'));
  const app = await electron.launch({
    args: [path.join(__dirname, '..'), '--no-sandbox'],
    env: { ...process.env, BARID_USER_DATA: userData, ...env }
  });
  const win = await app.firstWindow();
  // The window starts hidden and shows itself once painted; a hidden window can't be captured.
  await win.waitForLoadState('load');
  for (let i = 0; i < 100; i++) {
    if (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible()))) break;
    await new Promise(r => setTimeout(r, 100));
  }
  const errors = [];
  win.on('pageerror', e => errors.push(String(e)));
  // sender photos ask Gravatar and favicon services, which answer 404 when there is no photo; that's expected
  win.on('console', m => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text()); });
  // a red error message in the window is a failure too, not just a console error
  await win.evaluate(() => {
    new MutationObserver(list => {
      for (const r of list) for (const n of r.addedNodes) {
        if (n.classList && n.classList.contains('toast') && n.classList.contains('err')) console.error(`Error message shown: ${n.textContent}`);
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await win.setViewportSize({ width: 1360, height: 840 });
  await win.emulateMedia({ colorScheme: null }); // follow the app's own theme setting
  return { app, win, errors };
}

const pause = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const allErrors = [];
  // 1. demo inbox, conversation, compose, settings, dark mode
  {
    const { app, win, errors } = await launch({ BARID_DEMO: '1' });
    await win.waitForSelector('.row', { timeout: 15000 });
    // the first-run tour comes up once
    await win.waitForSelector('.tour', { timeout: 8000 }).catch(() => errors.push('The first-run tour did not show'));
    await pause(300);
    await win.screenshot({ path: path.join(out, '25-tour.png') });
    let steps = 0;
    while (await win.locator('.tour').count() && steps < 10) {
      steps++;
      if (steps === 4) await win.screenshot({ path: path.join(out, '26-tour-calendar.png') });
      await win.locator('.tour .btn.primary').click();
      await pause(150);
    }
    if (steps < 5) errors.push(`The tour had only ${steps} steps`);
    if (await win.locator('.tour-target').count()) errors.push('The tour left a highlight behind');
    await pause(300);
    if (!(await win.evaluate(() => window.barid.call('settings').then(s => s.tourDone)))) errors.push('Finishing the tour was not remembered');
    await win.screenshot({ path: path.join(out, '1-inbox.png') });
    if (!(await win.locator('#reader .today .today-acct').count())) errors.push('The Today panel did not show before an email was opened');
    await win.locator('.row', { hasText: 'mailbox is 80%' }).first().hover();
    await pause(350);
    await win.screenshot({ path: path.join(out, '32-today-row-buttons.png') });
    await win.locator('.row', { hasText: 'Q1 renewal' }).first().click();
    await win.waitForSelector('.mail-frame', { timeout: 10000 });
    await pause(900);
    await win.screenshot({ path: path.join(out, '2-conversation.png') });
    await win.locator('#reader .att').first().focus();
    await pause(250);
    await win.screenshot({ path: path.join(out, '33-file-name-focus.png') });
    await win.keyboard.press('r');
    await win.waitForSelector('.compose', { timeout: 5000 });
    await pause(400);
    await win.screenshot({ path: path.join(out, '3-reply.png') });
    await win.keyboard.press('Escape');
    await pause(300);
    if (await win.locator('.compose').count()) await win.locator('.compose [title^="Close"]').click();
    await pause(300);
    // a meeting invite, and a file previewed without leaving Barid
    // a fixed-width order email shrinks to fit the pane, with no scrollbars inside it
    await win.locator('.row', { hasText: 'New order #48213' }).first().click();
    await win.waitForSelector('.mail-frame', { timeout: 10000 });
    await pause(900);
    const wide = await win.evaluate(() => { const d = document.querySelector('#reader iframe.mail-frame').contentDocument.documentElement; return d.scrollWidth - d.clientWidth; });
    if (wide > 1) errors.push(`A wide email still scrolls sideways by ${wide}px`);
    await win.screenshot({ path: path.join(out, '34-wide-email-fits.png') });
    await win.locator('.row', { hasText: 'Fibre rollout kick-off' }).first().click();
    await win.waitForSelector('#reader .invite', { timeout: 8000 }).catch(() => errors.push('The demo invite card did not show'));
    await pause(700);
    await win.screenshot({ path: path.join(out, '27-invite.png') });
    await win.locator('#reader .att', { hasText: 'agenda.txt' }).first().click();
    await win.waitForSelector('.quicklook .ql-text', { timeout: 8000 }).catch(() => errors.push('The attachment preview did not open'));
    await pause(700);
    await win.screenshot({ path: path.join(out, '28-preview.png') });
    await win.keyboard.press('Escape');
    await pause(400);
    if (await win.locator('.quicklook').count()) errors.push('Esc did not close the preview');
    await win.locator('.nav-item.saved-search', { hasText: 'Quotes with files' }).click();
    await win.waitForSelector('.saved-chip', { timeout: 8000 }).catch(() => errors.push('The saved search did not open'));
    if (!(await win.locator('.row', { hasText: 'Q1 renewal' }).count())) errors.push('The saved search found nothing');
    await pause(700);
    await win.screenshot({ path: path.join(out, '29-saved-search.png') });
    await win.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    await pause(500);
    // search like Outlook: filter while typing, then Enter, words lit up, All folders / Only Inbox
    await win.locator('#searchInput').fill('from:sara');
    await pause(400);
    if (await win.locator('.empty', { hasText: 'Nothing found' }).count()) throw new Error('typing a filter says Nothing found');
    await win.locator('#searchInput').fill('quote');
    await win.locator('#searchInput').press('Enter');
    await win.waitForSelector('.scope-switch', { timeout: 5000 });
    await win.waitForSelector('#list mark.hit', { timeout: 5000 });
    await pause(500);
    await win.screenshot({ path: path.join(out, '30-search.png') });
    await win.locator('#searchInput').press('Escape');
    await pause(300);
    await win.locator('#searchInput').click();
    await win.waitForSelector('.search-suggest.recent', { timeout: 3000 });
    await pause(350);
    await win.screenshot({ path: path.join(out, '31-recent-searches.png') });
    await win.evaluate(() => document.activeElement && document.activeElement.blur());
    await pause(300);
    await win.evaluate(() => document.querySelector('[title^="Settings"]').click());
    await win.waitForSelector('.settings', { timeout: 5000 });
    await pause(300);
    await win.screenshot({ path: path.join(out, '4-settings.png') });
    await win.locator('.settings .nav-item', { hasText: 'Appearance' }).click();
    await win.locator('.seg button', { hasText: 'Dark' }).click();
    await pause(300);
    await win.keyboard.press('Escape');
    await pause(500);
    if (await win.locator('.settings').count()) errors.push('Esc did not close Settings');
    if (!(await win.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))) errors.push('Dark theme did not apply');
    await win.locator('.row', { hasText: 'Salla' }).first().click().catch(() => {});
    await pause(900);
    await win.screenshot({ path: path.join(out, '5-dark.png') });
    // themes and layouts
    const set = patch => win.evaluate(p => window.barid.call('setSettings', p), patch);
    const shot = async name => { await pause(700); await win.screenshot({ path: path.join(out, name) }); };
    await set({ palette: 'ocean' });
    await shot('8-ocean-dark.png');
    await set({ theme: 'light', palette: 'navy', readingPane: 'bottom' });
    await shot('9-navy-reading-below.png');
    await set({ theme: 'dark', palette: 'midnight', readingPane: 'right', density: 'compact', previewLines: 1 });
    await shot('10-midnight-compact.png');
    await set({ theme: 'light', palette: 'emerald', readingPane: 'off', density: 'comfortable', previewLines: 2 });
    await pause(400);
    if (!(await win.locator('.list-pane').isHidden())) errors.push('No-reading-pane layout did not open the message full width');
    await shot('11-emerald-full-width.png');
    await win.keyboard.press('Escape');
    await pause(400);
    if (await win.locator('.list-pane').isHidden()) errors.push('Esc did not go back to the list');
    await set({ palette: 'barid', readingPane: 'right', theme: 'light' });
    await win.evaluate(() => document.querySelector('[title^="Settings"]').click());
    await win.waitForSelector('.settings', { timeout: 5000 });
    await win.locator('.settings .nav-item', { hasText: 'Appearance' }).click();
    await shot('12-appearance.png');
    await win.locator('.theme-card', { hasText: 'Violet' }).click();
    await pause(300);
    if ((await win.evaluate(() => document.documentElement.dataset.theme)) !== 'violet') errors.push('Picking a theme did not apply it');
    await win.locator('.accent-dot').nth(6).click();
    await win.locator('.backdrop-card', { hasText: 'Aurora' }).click();
    await win.locator('.font-pick').selectOption('rounded');
    await pause(400);
    const look = await win.evaluate(() => { const st = getComputedStyle(document.documentElement); return { accent: st.getPropertyValue('--accent').trim(), backdrop: st.getPropertyValue('--backdrop'), font: st.getPropertyValue('--font') }; });
    if (look.accent.toLowerCase() !== '#0aa5b8') errors.push('Custom accent colour did not apply: ' + look.accent);
    if (!look.backdrop.includes('gradient')) errors.push('Sidebar background did not apply');
    if (!look.font.includes('rounded')) errors.push('Font did not apply');
    await shot('19-your-look.png');
    await win.keyboard.press('Escape');
    await pause(300);
    await shot('20-your-look-inbox.png');
    await win.evaluate(() => document.querySelector('[title^="Settings"]').click());
    await win.waitForSelector('.settings', { timeout: 5000 });
    await win.locator('.settings .nav-item', { hasText: 'Rules' }).click();
    await win.locator('.rule-form input').fill('salla.sa');
    await win.locator('.rule-form select').nth(1).selectOption('move');
    await pause(500);
    if (await win.locator('.rule-form select').nth(3).isHidden()) errors.push('Moving to a folder did not show the folder list');
    await win.locator('.rule-form button', { hasText: 'Add rule' }).click();
    await pause(400);
    if (!(await win.locator('.rule-card').count())) errors.push('Adding a rule did not show it');
    await shot('21-rules.png');
    await win.keyboard.press('Escape');
    await set({ palette: 'ocean', accentColor: '', backdrop: 'none', font: 'system', rules: [] });
    await pause(300);

    // two-finger swipe left on a row archives it
    {
      // the list draws only the rows near the screen, so compare which emails are there, not how many rows
      const ids = () => win.locator('.row[data-id]').evaluateAll(rs => rs.map(r => r.dataset.id));
      const before = await ids();
      const row = win.locator('.row', { hasText: 'Zoho' }).first();
      const zoho = await row.getAttribute('data-id');
      const box = await row.boundingBox();
      await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 6; i++) { await win.mouse.wheel(30, 0); await pause(16); }
      await pause(60);
      await win.screenshot({ path: path.join(out, '22-swipe.png') });
      await pause(900);
      if (await win.locator('.row', { hasText: 'Zoho' }).count()) errors.push('Swiping left did not archive the email');
      const after = new Set(await ids());
      if (before.filter(id => id !== zoho).some(id => !after.has(id))) errors.push('Swiping changed more than one email');
    }

    // apps beside your mail, and the calendar on the right
    await win.locator('.nav-item.app-item', { hasText: 'WhatsApp' }).click();
    await win.waitForSelector('#appPane:not(.hidden) .app-host', { timeout: 5000 });
    if (await win.locator('.list-pane').isVisible()) errors.push('Opening an app did not take the mail area');
    await pause(900);
    await win.screenshot({ path: path.join(out, '23-whatsapp.png') });
    await win.keyboard.press('Escape');
    await pause(300);
    if (!(await win.locator('.list-pane').isVisible())) errors.push('Esc did not go back to mail from an app');
    await win.locator('.list-head [title*="Google Calendar"]').click();
    await win.waitForSelector('#sidePane:not(.hidden)', { timeout: 5000 });
    await win.locator('.row').first().click();
    await pause(900);
    await win.screenshot({ path: path.join(out, '24-calendar-beside-mail.png') });
    await win.locator('#sidePane [title="Close the calendar"]').click();
    await pause(300);
    if (await win.locator('#sidePane').isVisible()) errors.push('Closing the calendar did not close it');

    // Mailbird-style extras: new folder, unsubscribe, templates, send later, undo send
    await win.locator('.nav-item', { hasText: 'Inbox' }).first().click({ button: 'right' });
    await win.locator('.popover button', { hasText: 'New folder' }).click();
    await win.waitForSelector('.folder-sheet input', { timeout: 5000 });
    await shot('13-new-folder.png');
    await win.keyboard.press('Escape');
    await pause(200);
    if (await win.locator('.folder-sheet').count()) errors.push('Escape did not close the New folder window');
    await win.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    await win.locator('.row', { hasText: 'LinkedIn' }).first().click();
    await win.waitForSelector('.unsub-bar', { timeout: 5000 });
    await shot('14-unsubscribe.png');

    const newMessage = async () => {
      await win.locator('.compose-btn').click();
      await win.waitForSelector('.compose', { timeout: 5000 });
      await win.locator('.compose .recips input').first().fill('sara@client.ae');
      await win.keyboard.press('Enter');
      await pause(300); // let the form settle after the recipient is added, as a person would
      await win.locator('.compose input[placeholder="Subject"]').fill('Revised quote');
      await win.locator('.compose .editor').click();
      await win.keyboard.type('Hi Sara, ');
    };
    await newMessage();
    await win.locator('.compose [title="Templates"]').click();
    await shot('15-templates.png');
    await win.locator('.popover button', { hasText: 'Call me' }).click();
    if (!(await win.locator('.compose .editor').innerText()).includes('give me a call')) errors.push('Template was not inserted');
    await win.locator('.compose .split-more').click();
    await shot('16-send-later.png');
    await win.locator('.popover button', { hasText: 'Tomorrow morning' }).click();
    await pause(500);
    if (await win.locator('.compose').count()) errors.push('Scheduling did not close the message');
    if (!(await win.locator('.nav-item', { hasText: 'Scheduled' }).count())) await win.locator('.nav-more').click().catch(() => {});
    await win.locator('.nav-item', { hasText: 'Scheduled' }).click();
    await win.waitForSelector('.row.sched', { timeout: 5000 });
    await shot('17-scheduled.png');

    await newMessage();
    await win.locator('.compose .split-main').click();
    await pause(300);
    if (!(await win.locator('.compose').isHidden())) errors.push('Send did not hide the message for undo');
    await shot('18-undo-send.png');
    // the scheduling toast also has an Undo button for a few seconds: press the one on "Sending in…"
    await win.locator('.toast', { hasText: 'Sending in' }).locator('button', { hasText: 'Undo' }).click();
    await pause(300);
    if (!(await win.locator('.compose').isVisible())) errors.push('Undo did not bring the message back');
    allErrors.push(...errors);
    await app.close();
  }
  // 2. first run with no accounts
  {
    const { app, win, errors } = await launch({ BARID_DEMO: '' });
    await win.waitForSelector('.welcome', { timeout: 15000 });
    await pause(400);
    await win.screenshot({ path: path.join(out, '6-welcome.png') });
    // browser sign-in: while the browser is open, Barid offers to open the page again or cancel
    await app.evaluate(({ shell }) => { global.__opened = 0; shell.openExternal = async () => { global.__opened++; return true; }; });
    await win.locator('.provider', { hasText: 'Outlook' }).click();
    await win.waitForSelector('.signin-wait', { timeout: 8000 }).catch(() => errors.push('No "waiting for your browser" bar during browser sign-in'));
    await pause(400);
    await win.screenshot({ path: path.join(out, '7-signin-wait.png') });
    await win.locator('.signin-wait button', { hasText: 'Open the page again' }).click().catch(() => {});
    await pause(200);
    if ((await app.evaluate(() => global.__opened)) !== 2) errors.push('"Open the page again" did not open the sign-in page again');
    await win.locator('.signin-wait button', { hasText: 'Cancel' }).click().catch(() => {});
    await win.waitForSelector('.signin-wait', { state: 'detached', timeout: 5000 }).catch(() => errors.push('Cancel did not stop the browser sign-in'));
    if (!/cancelled/i.test(await win.locator('.welcome .err-text').first().innerText().catch(() => ''))) errors.push('Cancelling the sign-in did not say so');
    await win.locator('.provider', { hasText: 'Gmail' }).click();
    await win.waitForSelector('.add-account', { timeout: 5000 });
    await pause(600);
    await win.screenshot({ path: path.join(out, '7-add-gmail.png') });
    allErrors.push(...errors);
    await app.close();
  }
  if (allErrors.length) { console.error('Errors in the app:\n' + allErrors.join('\n')); process.exit(1); }
  console.log('Screenshots saved to', out);
})().catch(err => { console.error(err); process.exit(1); });
