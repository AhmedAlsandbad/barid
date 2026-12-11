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
  const errors = [];
  win.on('pageerror', e => errors.push(String(e)));
  win.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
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
    await pause(600);
    await win.screenshot({ path: path.join(out, '1-inbox.png') });
    await win.locator('.row', { hasText: 'Q1 renewal' }).first().click();
    await win.waitForSelector('.mail-frame', { timeout: 10000 });
    await pause(900);
    await win.screenshot({ path: path.join(out, '2-conversation.png') });
    await win.keyboard.press('r');
    await win.waitForSelector('.compose', { timeout: 5000 });
    await pause(400);
    await win.screenshot({ path: path.join(out, '3-reply.png') });
    await win.keyboard.press('Escape');
    await pause(300);
    if (await win.locator('.compose').count()) await win.locator('.compose [title^="Close"]').click();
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
    await win.keyboard.press('Escape');
    allErrors.push(...errors);
    await app.close();
  }
  // 2. first run with no accounts
  {
    const { app, win, errors } = await launch({ BARID_DEMO: '' });
    await win.waitForSelector('.welcome', { timeout: 15000 });
    await pause(400);
    await win.screenshot({ path: path.join(out, '6-welcome.png') });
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
