'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, Notification, nativeTheme, safeStorage, powerMonitor, net, nativeImage, Tray, WebContentsView, session } = require('electron');
const webApps = require('./apps');
const { Updater } = require('./updater');
const log = require('./log');

const DEMO = process.env.BARID_DEMO === '1' || process.argv.includes('--demo');
if (process.env.BARID_USER_DATA) app.setPath('userData', process.env.BARID_USER_DATA);

let updater;
let tray = null;
let unreadInfo = { count: 0, latest: [] };
let win = null;
let service = null;
let pendingMailto = null;
const notified = new Set();
// set when the window failed to draw twice: open without the glass effect for the rest of this run
let safeLook = false;

const API_METHODS = new Set([
  'listAccounts', 'guessSettings', 'addAccount', 'updateAccount', 'removeAccount', 'pendingForAccount', 'saveComposeDraft', 'clearComposeDraft', 'oauthSignIn', 'cancelSignIn', 'reopenSignIn', 'reauthAccount', 'approveSender', 'setGatekeeper',
  'createFolder', 'renameFolder', 'deleteFolder', 'markFolderRead', 'queueSend', 'deleteForever', 'emptyTrash', 'emptyBox', 'emptyFolder',
  'showOriginal', 'answerReceipt', 'labelChoices', 'setLabels', 'listContacts', 'saveContact', 'deleteContact',
  'reorderAccount', 'saveServerDraft', 'listTracked', 'testTracking', 'copyToAccount',
  'settings', 'setSettings', 'prefetch', 'suggestContacts', 'folders', 'loadView', 'search', 'openMessage', 'openThread',
  'trustSender', 'setFlags', 'archive', 'trash', 'spam', 'moveTo', 'snooze', 'unsnooze', 'send',
  'listScheduled', 'scheduleSend', 'cancelScheduled', 'sendScheduledNow', 'unsubscribe', 'reconnect', 'runRuleNow', 'undoMove', 'refreshAllFolders', 'person', 'subscriptions', 'filterSender', 'respondInvite'
]);

/** What Barid can show of a file inside its own window. */
function previewKind(filename, contentType) {
  const n = String(filename || '').toLowerCase(), t = String(contentType || '').toLowerCase();
  if (/\.pdf$/.test(n) || t === 'application/pdf') return 'pdf';
  if (/\.(png|jpe?g|gif|webp|bmp|heic)$/.test(n) || /^image\/(png|jpe?g|gif|webp|bmp)$/.test(t)) return /\.heic$/.test(n) ? null : 'image';
  if (/\.(txt|csv|log|md|json|ics|vcf|xml)$/.test(n) || /^text\/(plain|csv|calendar|markdown)/.test(t)) return 'text';
  return null;
}
function imageType(filename, contentType) {
  const ext = String(filename || '').toLowerCase().split('.').pop();
  return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[ext]
    || (/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(contentType || '') ? contentType.toLowerCase() : 'image/png');
}

function safeUrl(url) {
  try { return ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol); } catch { return false; }
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/** Back to the front after the browser sign-in (and when barid:// is opened). */
function bringToFront() {
  if (process.platform === 'darwin') app.focus({ steal: true });
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createService() {
  if (DEMO) {
    const { DemoService } = require('./demo');
    return new DemoService();
  }
  const { MailService } = require('./service');
  return new MailService({
    dataDir: app.getPath('userData'),
    crypto: {
      encrypt: s => safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(s).toString('base64') : `plain:${Buffer.from(s).toString('base64')}`,
      decrypt: v => v.startsWith('plain:') ? Buffer.from(v.slice(6), 'base64').toString() : safeStorage.decryptString(Buffer.from(v, 'base64'))
    },
    openExternal: url => shell.openExternal(url),
    focusApp: bringToFront
  });
}

function applyTheme() {
  const theme = service.settings().theme;
  nativeTheme.themeSource = ['light', 'dark'].includes(theme) ? theme : 'system';
  const zoom = { small: 0.9, medium: 1, large: 1.12, xlarge: 1.25 }[service.settings().textSize] || 1;
  if (win && !win.isDestroyed()) {
    win.webContents.setZoomFactor(zoom);
    if (process.platform === 'darwin') {
      const glass = useGlass();
      win.setVibrancy(glass ? 'sidebar' : null);
      win.setBackgroundColor(glass ? '#00000000' : (nativeTheme.shouldUseDarkColors ? '#15171c' : '#ffffff'));
    }
  }
}

// the frosted sidebar that shows the desktop through it (Mac only)
function useGlass() {
  return process.platform === 'darwin' && !safeLook && service.settings().glass !== false;
}

const backdropFile = () => path.join(app.getPath('userData'), 'backdrop.jpg');

function inQuietHours() {
  const q = service.settings().quietHours;
  if (!q || q.from == null || q.to == null || q.from === q.to) return false;
  const hour = new Date().getHours();
  return q.from < q.to ? (hour >= q.from && hour < q.to) : (hour >= q.from || hour < q.to);
}

async function notifyNew() {
  if (!service.settings().notifications || !Notification.isSupported() || inQuietHours()) return;
  const mutedAccounts = new Set(service.settings().mutedAccounts || []);
  const { threads, messages } = await service.loadView({ kind: 'unified', box: 'inbox' }, { cachedOnly: true });
  const fresh = threads.map(t => messages[t.latestId]).filter(m => m && !m.flags.seen && !notified.has(m.id) && !mutedAccounts.has(m.accountId) && Date.now() - m.date < 30 * 60 * 1000);
  const preview = service.settings().notificationPreview !== false;
  // a burst of mail gets two notifications and one line for the rest, not a pile of banners
  const shown = fresh.length > 3 ? fresh.slice(0, 2) : fresh;
  for (const m of shown) {
    notified.add(m.id);
    const n = new Notification({
      title: (m.from && (m.from.name || m.from.address)) || 'New email', subtitle: m.subject || '(no subject)', body: preview ? (m.preview || '') : '', silent: false,
      // buttons on the banner itself (macOS shows them when banners are set to Alerts, or under Options)
      actions: process.platform === 'darwin' ? [{ type: 'button', text: 'Mark as read' }, { type: 'button', text: 'Archive' }] : []
    });
    n.on('click', () => showMessage(m.id));
    n.on('action', (_e, index) => {
      const done = index === 1 ? service.archive([m.id]) : service.setFlags([m.id], { seen: true });
      Promise.resolve(done).then(() => { send('mail-changed', {}); countUnread(); }).catch(e => log.write('error', 'notification action', e));
    });
    n.show();
  }
  if (fresh.length > shown.length) {
    const rest = fresh.slice(shown.length);
    for (const m of rest) notified.add(m.id);
    const names = [...new Set(rest.map(m => (m.from && (m.from.name || m.from.address)) || '').filter(Boolean))].slice(0, 3).join(', ');
    const n = new Notification({ title: `${rest.length} more new emails`, body: preview ? names : '', silent: true });
    n.on('click', () => showMessage(null));
    n.show();
  }
}

// Open at login: Barid starts quietly in the menu bar and keeps checking mail, with no window
function applyLoginItem(s) {
  if (process.platform !== 'darwin' || !app.isPackaged) return;
  const want = !!s.openAtLogin;
  try {
    if (app.getLoginItemSettings().openAtLogin !== want) app.setLoginItemSettings({ openAtLogin: want, openAsHidden: true });
  } catch (e) { log.write('error', 'login item', e); }
}

// opens Barid on one email (or on the inbox), even when its window was closed
let pendingOpen;
function showMessage(id) {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    if (id) send('open-message', id);
    else send('command', 'go-inbox');
  } else {
    pendingOpen = id || '';
    createWindow();
  }
}

// ---------- apps beside your mail (WhatsApp, Slack, calendars) ----------
// Each app is a separate web view with its own storage. It never gets Barid's
// preload, so the page can't reach your mail. Links to other sites open in the browser.

const appViews = new Map(); // id -> { view, shown }

function appView(id) {
  if (appViews.has(id)) return appViews.get(id);
  const def = webApps.byId(id);
  if (!def) return null;
  const ses = session.fromPartition('persist:app-' + id);
  ses.setUserAgent(webApps.cleanAgent(ses.getUserAgent()));
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(['notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ['notifications', 'clipboard-sanitized-write'].includes(permission));
  const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true } });
  const wc = view.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    // sign-in pop-ups of the app itself stay inside; everything else opens in the browser
    if (webApps.belongs(def, url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 680, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } } };
    if (safeUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => { if (!webApps.belongs(def, url)) { e.preventDefault(); if (safeUrl(url)) shell.openExternal(url); } });
  wc.on('page-title-updated', (_e, title) => send('app-badge', { id, count: webApps.countFromTitle(title) }));
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain && code !== -3) send('app-badge', { id, error: desc || 'Could not load' }); });
  wc.loadURL(DEMO ? demoAppPage(def) : def.url).catch(() => {});
  const entry = { view, shown: false };
  appViews.set(id, entry);
  return entry;
}

// demo mode never goes online: a stand-in page shows where the app would be
function demoAppPage(def) {
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px -apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;background:#f6f7f9;color:#333">
<div style="text-align:center"><div style="width:64px;height:64px;border-radius:16px;margin:0 auto 14px;background:${def.color}"></div>
<b style="font-size:18px">${def.name}</b><p style="color:#777;max-width:320px">In the real app, ${def.name} opens here. Sign in once and Barid remembers it.</p></div></body>`;
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function placeApp(entry, bounds) {
  if (!win || !bounds) return;
  const z = win.webContents.getZoomFactor();
  entry.view.setBounds({ x: Math.round(bounds.x * z), y: Math.round(bounds.y * z), width: Math.max(0, Math.round(bounds.width * z)), height: Math.max(0, Math.round(bounds.height * z)) });
}

// ---------- unread count: Dock badge and the menu bar icon ----------

let unreadTimer = null;
function countUnread() {
  clearTimeout(unreadTimer);
  unreadTimer = setTimeout(async () => {
    try {
      const { threads, messages } = await service.loadView({ kind: 'unified', box: 'inbox' }, { cachedOnly: true });
      const unread = Object.values(messages).filter(m => !m.flags.seen);
      const latest = threads.filter(t => t.unread).map(t => messages[t.latestId]).filter(Boolean).slice(0, 6);
      unreadInfo = { count: unread.length, latest };
      if (app.dock) app.dock.setBadge(unread.length ? String(unread.length) : '');
      syncTray();
    } catch { /* nothing cached yet */ }
  }, 300);
}

function showWindow(then) {
  if (!win) {
    createWindow();
    if (then) win.webContents.once('did-finish-load', () => setTimeout(then, 600));
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (then) then();
}

function syncTray() {
  const want = process.platform === 'darwin' && service.settings().menuBar !== false;
  if (!want) { if (tray) { tray.destroy(); tray = null; } return; }
  if (!tray) {
    const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'trayTemplate.png'));
    img.setTemplateImage(true);
    tray = new Tray(img);
    tray.setToolTip('Barid');
  }
  const { count, latest } = unreadInfo;
  tray.setTitle(count ? ` ${count > 999 ? '999+' : count}` : '', { fontType: 'monospacedDigit' });
  const cut = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: count ? `${count} unread` : 'No unread email', enabled: false },
    ...latest.map(m => ({ label: cut(`${m.from ? (m.from.name || m.from.address) : ''}: ${m.subject || '(no subject)'}`, 60), click: () => showWindow(() => send('open-message', m.id)) })),
    { type: 'separator' },
    { label: 'New Message', click: () => showWindow(() => send('command', 'compose')) },
    { label: 'Check Mail Now', click: () => { if (win) send('command', 'refresh'); else service.loadView({ kind: 'unified', box: 'inbox' }).then(() => notifyNew()).catch(() => {}); } },
    { label: 'Open Barid', click: showWindow },
    { type: 'separator' },
    { label: 'Hide This Icon', click: () => service.setSettings({ menuBar: false }) },
    { label: 'Quit Barid', role: 'quit' }
  ]));
}

let lastRefreshAll = 0;
function refreshAll(minGap) {
  if (!service || typeof service.refreshAllFolders !== 'function' || Date.now() - lastRefreshAll < minGap) return;
  lastRefreshAll = Date.now();
  service.refreshAllFolders()
    .then(n => log.write('info', `brought ${n} folder(s) up to date`))
    .catch(err => log.write('warn', `could not update every folder: ${err && err.message}`));
}

function wireService() {
  service.on('account-status', st => send('account-status', st));
  service.on('changed', () => { send('mail-changed', {}); countUnread(); });
  // a folder other than the Inbox changed on the server (or any folder's unread count moved)
  service.on('folders-changed', list => {
    send('folders-changed', list);
    if (list.some(c => c.inView)) send('mail-changed', { fromServer: true });
  });
  service.on('folders-progress', p => send('folders-progress', p));
  service.on('settings', s => { webApps.setCustomApps(s.customApps); applyTheme(); send('settings', s); syncTray(); applyLoginItem(s); });
  service.on('unread', () => countUnread());
  service.on('snooze-woke', list => {
    send('mail-changed', {});
    if (Notification.isSupported() && service.settings().notifications) {
      for (const m of list.slice(0, 3)) new Notification({ title: 'Back from snooze', subtitle: m.subject || '', body: m.from ? (m.from.name || m.from.address) : '' }).show();
    }
  });
  service.on('outbox', list => send('outbox', list));
  service.on('tracked-open', t => {
    if (Notification.isSupported() && service.settings().notifications && !inQuietHours()) {
      new Notification({ title: 'Your email was opened', subtitle: t.subject || '(no subject)', body: `${(t.to || []).join(', ')} · open #${t.count}` }).show();
    }
    send('mail-changed', {});
  });
  service.on('rules-trashed', ({ count }) => {
    log.write('info', `rules moved ${count} new email(s) to Trash`);
    if (Notification.isSupported() && !inQuietHours()) new Notification({ title: `A rule moved ${count} new email${count === 1 ? '' : 's'} to Trash`, body: 'You can change your rules in Settings › Rules.' }).show();
  });
  service.on('rules-paused', ({ rules: list, seen }) => {
    log.write('info', 'paused rules that would trash almost everything', list);
    const names = list.map(r => `${r.field} contains “${r.contains}”`).join(', ');
    if (Notification.isSupported()) new Notification({ title: 'Barid paused a rule that deleted almost every email', body: `${names}. Nothing more was moved. Check it in Settings › Rules.` }).show();
    send('rules-paused', { rules: list, seen });
  });
  service.on('follow-up', f => {
    if (Notification.isSupported()) new Notification({ title: 'No reply yet', subtitle: f.subject || '(no subject)', body: `Nobody replied in the time you set. Time to follow up with ${(f.to || []).join(', ')}.` }).show();
    send('mail-changed', {});
  });
  service.on('scheduled-sent', info => send('scheduled-sent', info));
  service.on('auto-replied', info => { log.write('info', `sent ${info.count} automatic repl${info.count === 1 ? 'y' : 'ies'}`); send('auto-replied', info); });
  service.on('scheduled-failed', info => {
    send('outbox', service.listScheduled());
    if (Notification.isSupported()) new Notification({ title: 'A scheduled email was not sent', subtitle: info.subject || '(no subject)', body: info.error }).show();
  });
  let t = null;
  service.on('inbox-changed', () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      try { await service.loadView({ kind: 'unified', box: 'inbox' }); await notifyNew(); } catch { /* offline */ }
      send('mail-changed', { fromServer: true });
    }, 1500);
  });
}

function registerIpc() {
  ipcMain.on('renderer:ready', () => {
    if (pendingOpen === undefined) return;
    const id = pendingOpen;
    pendingOpen = undefined;
    if (id) setTimeout(() => send('open-message', id), 300);
  });
  const allowedFiles = new Set();
  ipcMain.handle('api', async (_e, method, args) => {
    if (!API_METHODS.has(method)) throw new Error(`Unknown method ${method}`);
    // remember what the window shows, so those folders are checked for changes most often
    if (method === 'loadView' && Array.isArray(args) && !(args[1] && args[1].cachedOnly) && typeof service.setActiveView === 'function') service.setActiveView(args[0]);
    if (method === 'send' || method === 'scheduleSend') {
      // only files the person picked or dropped in this session can be attached
      const draft = (args && args[0]) || {};
      for (const a of draft.attachments || []) {
        if (a.path && !allowedFiles.has(a.path)) throw new Error(`Attach ${a.filename || 'that file'} again, please.`);
      }
    }
    return service[method](...(Array.isArray(args) ? args : []));
  });
  ipcMain.handle('attachment:save', async (_e, id, index) => {
    const a = await service.attachment(id, index);
    const res = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), path.basename(a.filename)) });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, a.content);
    shell.showItemInFolder(res.filePath);
    return true;
  });
  ipcMain.handle('attachment:open', async (_e, id, index) => {
    const a = await service.attachment(id, index);
    const name = path.basename(a.filename).replace(/[^\w.\- ()؀-ۿ]/g, '_');
    if (/\.(app|pkg|command|sh|terminal|workflow|scpt|jar|exe|dmg|tool)$/i.test(name)) {
      throw new Error('For safety, Barid only saves this kind of file. Use Save instead.');
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-'));
    const file = path.join(dir, name);
    fs.writeFileSync(file, a.content);
    const err = await shell.openPath(file);
    if (err) throw new Error(err);
    return true;
  });
  ipcMain.handle('message:export-eml', async (_e, id) => {
    const { source, subject } = await service.rawMessage(id);
    const name = subject.replace(/[^\w.\- ()\u0600-\u06FF]/g, '_').slice(0, 80) || 'message';
    const res = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), name + '.eml') });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, source);
    shell.showItemInFolder(res.filePath);
    return true;
  });
  ipcMain.handle('message:print', async (_e, html, subject) => {
    const printWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    await printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      `<!doctype html><html><head><meta charset="utf-8"><style>body{font:14px/1.55 -apple-system,sans-serif;padding:24px}img{max-width:100%}</style></head><body><h2>${String(subject || '').replace(/[<>&]/g, '')}</h2>${html || ''}</body></html>`));
    await new Promise(resolve => printWin.webContents.print({ printBackground: true }, () => resolve()));
    printWin.close();
    return true;
  });
  ipcMain.handle('message:save-pdf', async (_e, html, subject) => {
    const name = String(subject || 'message').replace(/[^\w.\- ()\u0600-\u06FF]/g, '_').slice(0, 80) || 'message';
    const res = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), name + '.pdf') });
    if (res.canceled || !res.filePath) return false;
    const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    await pdfWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      `<!doctype html><html><head><meta charset="utf-8"><style>body{font:14px/1.55 -apple-system,sans-serif;padding:24px}img{max-width:100%}</style></head><body><h2>${String(subject || '').replace(/[<>&]/g, '')}</h2>${html || ''}</body></html>`));
    const pdf = await pdfWin.webContents.printToPDF({ printBackground: true });
    pdfWin.close();
    fs.writeFileSync(res.filePath, pdf);
    shell.showItemInFolder(res.filePath);
    return true;
  });
  ipcMain.handle('attachments:save-all', async (_e, id, count) => {
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (res.canceled || !res.filePaths[0]) return false;
    for (let i = 0; i < count; i++) {
      try {
        const a = await service.attachment(id, i);
        fs.writeFileSync(path.join(res.filePaths[0], path.basename(a.filename)), a.content);
      } catch { /* inline or missing part */ }
    }
    shell.openPath(res.filePaths[0]);
    return true;
  });
  ipcMain.handle('backup:export', async () => {
    const res = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), 'barid-backup.json') });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, JSON.stringify(service.exportBackup(), null, 2));
    shell.showItemInFolder(res.filePath);
    return true;
  });
  ipcMain.handle('backup:import', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Barid backup', extensions: ['json'] }] });
    if (res.canceled || !res.filePaths[0]) return null;
    return service.importBackup(JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8')));
  });
  ipcMain.handle('message:window', (_e, thread) => openReaderWindow(thread));
  // the file itself, for previewing inside Barid: pictures, PDFs and plain text only
  ipcMain.handle('attachment:data', async (_e, id, index) => {
    const a = await service.attachment(id, index);
    const kind = previewKind(a.filename, a.contentType);
    if (!kind) throw new Error('This kind of file can\u2019t be previewed. Use Open or Save.');
    if (a.content.length > 40 * 1024 * 1024) throw new Error('This file is too big to preview. Use Open or Save.');
    return { filename: path.basename(a.filename), kind, contentType: kind === 'pdf' ? 'application/pdf' : kind === 'text' ? 'text/plain' : imageType(a.filename, a.contentType), size: a.content.length, data: a.content.toString('base64') };
  });
  ipcMain.handle('attachment:preview', async (_e, id, index) => {
    const a = await service.attachment(id, index);
    const name = path.basename(a.filename).replace(/[^\w.\- ()\u0600-\u06FF]/g, '_');
    if (!/\.(pdf|png|jpe?g|gif|webp|txt)$/i.test(name)) throw new Error('Preview works for PDF, pictures and text. Use Open or Save for this file.');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-preview-'));
    const file = path.join(dir, name);
    fs.writeFileSync(file, a.content);
    const previewWin = new BrowserWindow({ width: 900, height: 1000, title: name, webPreferences: { sandbox: true, plugins: true } });
    await previewWin.loadFile(file);
    return true;
  });
  ipcMain.handle('update:state', () => updater.state);
  ipcMain.handle('update:check', () => updater.check({ quiet: false }));
  ipcMain.handle('update:install', () => {
    if (updater.installAndRestart(process.pid)) { app.quit(); return true; }
    // Barid can't replace itself here (for example it isn't in Applications): show the download instead
    shell.openExternal(`https://github.com/${require('./updater').REPO}/releases/latest`);
    return false;
  });
  ipcMain.handle('files:pick', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    if (res.canceled) return [];
    res.filePaths.forEach(p => allowedFiles.add(p));
    return res.filePaths.map(p => ({ path: p, filename: path.basename(p), size: fs.statSync(p).size }));
  });
  // a picture of their own behind the sidebar: kept small, stored next to the settings
  ipcMain.handle('backdrop:pick', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'heic', 'webp', 'gif', 'tiff'] }] });
    if (res.canceled || !res.filePaths[0]) return null;
    let img = nativeImage.createFromPath(res.filePaths[0]);
    if (img.isEmpty()) return null;
    const { width } = img.getSize();
    if (width > 900) img = img.resize({ width: 900, quality: 'good' });
    const jpg = img.toJPEG(84);
    fs.writeFileSync(backdropFile(), jpg);
    return 'data:image/jpeg;base64,' + jpg.toString('base64');
  });
  ipcMain.handle('backdrop:get', () => {
    try { return 'data:image/jpeg;base64,' + fs.readFileSync(backdropFile()).toString('base64'); } catch { return ''; }
  });
  ipcMain.handle('apps:catalog', () => { webApps.setCustomApps(service.settings().customApps); return webApps.allApps().map(({ id, name, color, glyph, kind, url }) => ({ id, name, color, glyph, kind, host: new URL(url).hostname })); });
  ipcMain.handle('apps:show', (_e, id, bounds) => {
    const entry = appView(id);
    if (!entry || !win) return false;
    if (!entry.shown) { win.contentView.addChildView(entry.view); entry.shown = true; }
    placeApp(entry, bounds);
    return true;
  });
  ipcMain.handle('apps:hide', (_e, id) => {
    for (const [k, entry] of appViews) {
      if (id && k !== id) continue;
      if (entry.shown && win) { win.contentView.removeChildView(entry.view); entry.shown = false; }
    }
    return true;
  });
  ipcMain.handle('apps:reload', (_e, id) => { const e = appViews.get(id); if (e) e.view.webContents.reload(); return true; });
  ipcMain.handle('apps:home', (_e, id) => { const e = appViews.get(id); const def = webApps.byId(id); if (e && def) e.view.webContents.loadURL(def.url).catch(() => {}); return true; });
  ipcMain.handle('apps:browser', (_e, id) => {
    const e = appViews.get(id); const def = webApps.byId(id);
    const url = e ? e.view.webContents.getURL() : def && def.url;
    if (def && url && webApps.belongs(def, url)) shell.openExternal(url);
    return true;
  });
  ipcMain.handle('apps:forget', async (_e, id) => {
    const e = appViews.get(id);
    if (e) { if (e.shown && win) win.contentView.removeChildView(e.view); e.view.webContents.close(); appViews.delete(id); }
    if (webApps.byId(id)) await session.fromPartition('persist:app-' + id).clearStorageData();
    return true;
  });
  ipcMain.handle('files:dropped', (_e, p) => {
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) return null;
      allowedFiles.add(p);
      return { path: p, filename: path.basename(p), size: st.size };
    } catch { return null; }
  });
  ipcMain.handle('shell:open', (_e, url) => { if (safeUrl(url)) shell.openExternal(url); return true; });
  ipcMain.handle('app:info', () => ({ demo: DEMO, version: app.getVersion(), platform: process.platform, safeLook }));
  ipcMain.on('renderer:log', (_e, level, message) => log.write(level === 'error' ? 'error' : 'info', '[window]', message));
  ipcMain.handle('app:show-log', () => showLog());
  ipcMain.handle('app:take-mailto', () => { const m = pendingMailto; pendingMailto = null; return m; });
  ipcMain.handle('app:default-mail', () => app.setAsDefaultProtocolClient('mailto'));
  ipcMain.handle('app:is-default-mail', () => app.isDefaultProtocolClient('mailto'));
  ipcMain.handle('dialog:confirm', async (_e, message, detail, okLabel) => {
    const r = await dialog.showMessageBox(win, { type: 'question', message, detail, buttons: [okLabel || 'OK', 'Cancel'], defaultId: 0, cancelId: 1 });
    return r.response === 0;
  });
}

function menu() {
  const cmd = (label, accelerator, command) => ({ label, accelerator, click: () => send('command', command) });
  const template = [
    ...(process.platform === 'darwin' ? [{
      label: app.name,
      submenu: [
        { role: 'about' }, cmd('Check for Updates…', null, 'check-updates'), { type: 'separator' },
        cmd('Settings…', 'Cmd+,', 'settings'),
        { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }
      ]
    }] : []),
    { label: 'File', submenu: [cmd('New Message', 'CmdOrCtrl+N', 'compose'), cmd('Add Account…', 'CmdOrCtrl+Shift+A', 'add-account'), { type: 'separator' }, { role: 'close' }] },
    { role: 'editMenu' },
    {
      label: 'View', submenu: [
        cmd('Unified Inbox', 'CmdOrCtrl+1', 'go-inbox'), cmd('Unread', 'CmdOrCtrl+2', 'go-unread'), cmd('Starred', 'CmdOrCtrl+3', 'go-flagged'),
        cmd('Snoozed', 'CmdOrCtrl+4', 'go-snoozed'), cmd('Sent', 'CmdOrCtrl+5', 'go-sent'), { type: 'separator' },
        cmd('Search', 'CmdOrCtrl+F', 'search'), cmd('Check for New Mail', 'CmdOrCtrl+Shift+N', 'refresh'), { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])
      ]
    },
    {
      label: 'Message', submenu: [
        cmd('Reply', 'CmdOrCtrl+R', 'reply'), cmd('Reply All', 'CmdOrCtrl+Shift+R', 'reply-all'), cmd('Forward', 'CmdOrCtrl+Shift+F', 'forward'),
        { type: 'separator' }, cmd('Archive', 'CmdOrCtrl+E', 'archive'), cmd('Move to Trash', 'CmdOrCtrl+Backspace', 'trash'),
        cmd('Mark as Unread', 'CmdOrCtrl+Shift+U', 'toggle-read'), cmd('Star', 'CmdOrCtrl+Shift+L', 'toggle-star'), cmd('Snooze…', 'CmdOrCtrl+Shift+S', 'snooze')
      ]
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [cmd('Keyboard Shortcuts', 'CmdOrCtrl+/', 'shortcuts'), { type: 'separator' }, { label: 'Show Barid’s Log', click: () => showLog() }] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function showLog() {
  const f = log.file();
  if (f && fs.existsSync(f)) shell.showItemInFolder(f);
  return f;
}

/**
 * Make sure the window never stays empty. The page tells us when it has drawn
 * (renderer:ready). If it crashes, fails to load, or hasn't drawn after 20 s,
 * write down why and reload; after the second failure reload without the glass
 * effect, which is the one part of the look that only exists on a Mac.
 */
let windowFailures = 0;
function watchWindow(w) {
  const wc = w.webContents;
  let timer = null;
  const recover = reason => {
    clearTimeout(timer);
    if (w.isDestroyed()) return;
    windowFailures++;
    log.write('error', `window did not draw (${reason}); attempt ${windowFailures}`);
    if (windowFailures > 3) return; // the page shows its own help screen by now
    if (windowFailures >= 2 && !safeLook && process.platform === 'darwin') { safeLook = true; log.write('info', 'reloading without the glass effect'); applyTheme(); }
    wc.reload();
  };
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => recover('no answer after 20 seconds'), 20 * 1000); };
  const onReady = e => { if (e.sender === wc) { clearTimeout(timer); if (windowFailures) log.write('info', 'window drew after recovering'); } };
  ipcMain.on('renderer:ready', onReady);
  wc.on('did-start-loading', arm);
  wc.on('render-process-gone', (_e, d) => recover(`page process ended: ${d.reason}`));
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain) recover(`load failed ${code} ${desc}`); });
  wc.on('preload-error', (_e, p, err) => log.write('error', 'preload error', p, err));
  wc.on('console-message', (e, ...rest) => {
    // Electron 35+ passes one event object; older ones pass (level, message, line, source)
    const level = e.level !== undefined ? e.level : rest[0];
    const message = e.message !== undefined ? e.message : rest[1];
    if (level === 'error' || level === 3) log.write('error', '[console]', message);
  });
  w.on('unresponsive', () => log.write('error', 'window is not responding'));
  w.on('closed', () => { clearTimeout(timer); ipcMain.removeListener('renderer:ready', onReady); });
}

const WINDOW_PREFS = () => ({
  preload: path.join(__dirname, '..', 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  spellcheck: true,
  // only for Chromium's own PDF viewer, so a PDF attachment can be previewed inside Barid
  plugins: true
});

/** Links never load inside a Barid window: they open in the browser. */
const PDF_VIEWER = 'mhjfbmdgcfjbbpaeojofohoefgiehjai';
function guardWindow(w) {
  w.webContents.setWindowOpenHandler(({ url }) => { if (safeUrl(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) { e.preventDefault(); if (safeUrl(url)) shell.openExternal(url); } });
  // a link inside an email never loads inside Barid; it opens in the browser
  // blob: is a file previewed inside Barid; the chrome-extension address is Chromium's own PDF viewer that draws it
  w.webContents.on('will-frame-navigate', e => {
    if (e.isMainFrame || /^(about|blob):/.test(e.url) || e.url.startsWith(`chrome-extension://${PDF_VIEWER}/`)) return;
    e.preventDefault();
    if (safeUrl(e.url)) shell.openExternal(e.url);
  });
}

/** An email in a window of its own (double-click a row). */
function openReaderWindow(thread) {
  const ids = Array.isArray(thread && thread.messageIds) ? thread.messageIds.filter(x => typeof x === 'string' && x.length < 600).slice(0, 300) : [];
  if (!ids.length) throw new Error('Nothing to open.');
  const t = {
    id: String(thread.id || ids[ids.length - 1]).slice(0, 600), messageIds: ids, latestId: ids.includes(thread.latestId) ? thread.latestId : ids[ids.length - 1],
    subject: String(thread.subject || '').slice(0, 500), accountId: String(thread.accountId || '').slice(0, 200),
    count: ids.length, flagged: !!thread.flagged, unread: thread.unread ? 1 : 0, date: Number(thread.date) || Date.now(), senders: []
  };
  const w = new BrowserWindow({
    width: 900, height: 820, minWidth: 520, minHeight: 420,
    title: t.subject || 'Barid',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#15171c' : '#ffffff',
    show: false,
    webPreferences: WINDOW_PREFS()
  });
  guardWindow(w);
  w.once('ready-to-show', () => w.show());
  w.webContents.on('did-finish-load', () => { if (!w.isDestroyed()) w.webContents.send('settings', service.settings()); });
  w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { reader: Buffer.from(JSON.stringify(t)).toString('base64url') } });
  return true;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: 900, minHeight: 560,
    title: 'Barid',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: useGlass() ? '#00000000' : (nativeTheme.shouldUseDarkColors ? '#15171c' : '#ffffff'),
    vibrancy: useGlass() ? 'sidebar' : undefined,
    visualEffectState: 'followWindow',
    show: false,
    webPreferences: WINDOW_PREFS()
  });
  guardWindow(win);
  win.once('ready-to-show', () => win.show());
  // coming back to Barid after a while: bring every folder up to date, not just the one on screen
  win.on('focus', () => refreshAll(5 * 60 * 1000));
  watchWindow(win);
  win.on('closed', () => { win = null; for (const e of appViews.values()) { e.shown = false; try { e.view.webContents.close(); } catch { /* gone */ } } appViews.clear(); });
  win.webContents.on('did-finish-load', applyTheme);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.on('open-url', (e, url) => {
  e.preventDefault();
  if (url.startsWith('barid:')) { if (app.isReady()) bringToFront(); return; }
  if (!url.startsWith('mailto:')) return;
  if (win) { send('mailto', url); win.show(); } else pendingMailto = url;
});

process.on('uncaughtException', e => log.write('error', 'main', e));
process.on('unhandledRejection', e => log.write('error', 'main (promise)', e));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    app.setName('Barid');
    log.init(path.join(app.getPath('userData'), 'logs'));
    log.write('info', `Barid ${app.getVersion()} starting on ${process.platform} ${os.release()}`);
    service = createService();
    applyTheme();
    wireService();
    registerIpc();
    menu();
    // started by the Mac at login: stay in the menu bar and check mail, open the window when asked
    const atLogin = process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin;
    if (!atLogin || !service.settings().openAtLogin) createWindow();
    applyLoginItem(service.settings());
    service.startWatching().catch(() => {});
    // opening Barid brings every folder up to date (after the first screen has drawn)
    setTimeout(() => refreshAll(60 * 1000), 4000);
    countUnread();
    // after sleep or a screen lock the old connections are usually dead: reconnect at once
    let lastWake = 0;
    const wake = () => {
      if (Date.now() - lastWake < 5000) return;
      lastWake = Date.now();
      service.reconnect().then(() => { send('mail-changed', { fromServer: true, woke: true }); refreshAll(0); }).catch(() => {});
    };
    powerMonitor.on('resume', wake);
    updater = new Updater({ version: app.getVersion(), execPath: process.execPath, fetch: (u, o) => net.fetch(u, o), enabled: app.isPackaged && process.platform === 'darwin' });
    updater.on('state', st => send('update', st));
    const autoCheck = () => { if (service.settings().autoUpdate !== false) updater.check().catch(() => {}); };
    setTimeout(autoCheck, 20 * 1000);
    setInterval(autoCheck, 6 * 60 * 60 * 1000);
    powerMonitor.on('unlock-screen', wake);
    app.on('activate', () => { if (!win) createWindow(); else win.show(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => { if (service) service.close().catch(() => {}); });
}
