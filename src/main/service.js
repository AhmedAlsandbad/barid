'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const { EventEmitter } = require('events');
const { MailAccount } = require('./account');
const { groupThreads } = require('./threads');
const { sanitizeEmail, textToHtml } = require('./sanitize');
const smtp = require('./smtp');
const ics = require('./ics');
const oauth = require('./oauth');
const { JsonStore, SecretStore } = require('./store');
const { unsubscribeInfo, parseMailto } = require('./unsubscribe');
const { listSubscriptions } = require('./subscriptions');
const { classify } = require('./smart');
const { detectProvider, guessCustom, PROVIDERS } = require('./presets');
const rules = require('./rules');
const autoreply = require('./autoreply');

const FOLDER_CHECK_MS = Number(process.env.BARID_FOLDER_CHECK_MS) || 20 * 1000;
const FOLDER_WIDE_MS = 2 * 60 * 1000;
const FOLDER_WIDE_MAX = 40; // folders per account in the slower sweep
const REFRESH_ALL_MAX = 60; // folders per account brought up to date when Barid opens
const BODY_CACHE_MAX = 4000; // saved message bodies kept on disk

const COLORS = ['#E8703A', '#3B82F6', '#10B981', '#A855F7', '#EF4444', '#F59E0B', '#14B8A6', '#EC4899'];
const DEFAULT_SETTINGS = {
  theme: 'system',
  look: 'barid',
  autoReply: { on: false, since: null, start: null, end: null, subject: '', message: '', accountIds: [], onlyContacts: false, everyDays: 4 },
  readReceipts: 'ask',
  palette: 'barid',
  density: 'comfortable',
  readingPane: 'right',
  textSize: 'medium',
  previewLines: 2,
  showAvatars: true,
  darkMessages: true,
  undoSeconds: 10,
  autoUpdate: true,
  menuBar: true,
  tourDone: false,
  apps: ['whatsapp'],
  calendarApp: 'gcal',
  swipeLeft: 'archive',
  swipeRight: 'read',
  rules: [],
  glass: true,
  accentColor: '',
  backdrop: 'none',
  font: 'system',
  vip: [],
  templates: [
    { id: 't1', name: 'Thanks, got it', html: 'Thanks, I got this and will get back to you shortly.' },
    { id: 't2', name: 'Call me', html: 'Could you give me a call when you have a moment? It will be quicker to go over this by phone.' }
  ],
  markReadOnOpen: true,
  pinnedIds: [],
  loadRemoteImages: false,
  picturesFromPeopleYouWrite: true,
  notificationPreview: true,
  openAtLogin: false,
  trustedSenders: [],
  notifications: true,
  conversationView: true,
  newestFirst: true,
  oauth: { google: { clientId: '', clientSecret: '' }, microsoft: { clientId: '' }, yahoo: { clientId: '', clientSecret: '' } },
  composeDraft: null,
  composeDrafts: {},
  blockedSenders: [],
  unsubscribed: {},
  mutedThreads: [],
  defaultAccountId: '',
  quietHours: null,
  mutedAccounts: [],
  trackingUrl: '',
  trackingKey: '',
  customApps: [],
  snippets: [],
  savedSearches: [],
  recentSearches: [],
  folderMeta: {},
  smartInbox: true,
  gatekeeper: { on: false, approved: [] }
};

function addTrackingPixel(html, baseUrl, id) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  const pixel = `<img src="${base}/p/${id}.gif" width="1" height="1" alt="" style="display:none">`;
  const body = String(html || '');
  return /<\/body>/i.test(body) ? body.replace(/<\/body>/i, pixel + '</body>') : body + pixel;
}

/** A short fingerprint of everything a view shows, to tell whether it changed. */
function viewSignature(messages, errors, sync, grouped) {
  const h = crypto.createHash('sha1');
  h.update(`${grouped ? 1 : 0}|${JSON.stringify(errors)}|${sync ? `${sync.loaded}/${sync.total}/${sync.complete}` : ''}\n`);
  for (const m of [...messages].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    h.update(`${m.id}|${JSON.stringify(m.flags || {})}|${m.preview ? m.preview.length : 0}|${m.snoozedUntil || ''}|${m.followUp || ''}\n`);
  }
  return h.digest('base64');
}

function muteKey(m) {
  const subj = String((m && m.subject) || '').replace(/^(re|fwd?)\s*:\s*/i, '').trim().toLowerCase();
  return `${((m && m.from) || {}).address || ''}|${subj}`;
}

/** Extra headers for an email you send: marked important, and/or asking for a read receipt. */
function sendHeaders(draft, fromAddress) {
  const h = {};
  if (draft.important) Object.assign(h, { Importance: 'High', 'X-Priority': '1 (Highest)', Priority: 'urgent' });
  if (draft.readReceipt) Object.assign(h, { 'Disposition-Notification-To': fromAddress, 'Return-Receipt-To': fromAddress });
  return h;
}

function isImportantHeader(headers) {
  if (!headers || !headers.get) return false;
  const v = k => String(headers.get(k) || '').toLowerCase();
  return v('importance') === 'high' || /^[12]\b/.test(v('x-priority')) || ['urgent', 'high'].includes(v('priority'));
}

function emlName(subject) {
  return (String(subject || 'message').replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'message') + '.eml';
}

/** What the receiving server found when it checked the sender (SPF, DKIM, DMARC). */
function authChecks(head) {
  const unfolded = String(head || '').replace(/\r?\n[ \t]+/g, ' ');
  const lines = unfolded.split(/\r?\n/).filter(l => /^(arc-)?authentication-results:/i.test(l));
  // the receiving server adds its own line on top; the first one is the one to trust
  const own = lines.filter(l => /^authentication-results:/i.test(l))[0] || lines[0] || '';
  const out = {};
  for (const k of ['spf', 'dkim', 'dmarc']) {
    const m = own.match(new RegExp(`\\b${k}=([a-z]+)`, 'i'));
    if (m) out[k] = m[1].toLowerCase();
  }
  return out;
}

function splitId(id) {
  const [accountId, ...rest] = String(id).split('|');
  const uid = Number(rest.pop());
  return { accountId, path: rest.join('|'), uid };
}

function friendlyError(err) {
  const msg = String((err && (err.responseText || err.message)) || err || 'Something went wrong');
  if (err && err.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|authentication failed|535|534-5\.7/i.test(msg)) {
    return 'The server rejected the email or password. For Gmail, iCloud and Yahoo use an app password, not your normal password.';
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return 'Could not find that mail server. Check the server name or your internet connection.';
  if (/ETIMEDOUT|timeout/i.test(msg)) return 'The mail server did not answer in time. Check your connection and try again.';
  if (/ECONNREFUSED/.test(msg)) return 'The mail server refused the connection. Check the server name and port.';
  if (/self.signed|certificate/i.test(msg)) return 'The server\'s security certificate could not be verified.';
  return msg;
}

class MailService extends EventEmitter {
  /**
   * @param {{dataDir:string, crypto:{encrypt,decrypt}, openExternal:(url)=>Promise, focusApp?:()=>void}} opts
   */
  constructor({ dataDir, crypto: secretCrypto, openExternal, focusApp }) {
    super();
    this.dataDir = dataDir;
    this.openExternal = openExternal || (async () => {});
    this.focusApp = focusApp || null;
    this.config = new JsonStore(path.join(dataDir, 'config.json'), { accounts: [], settings: DEFAULT_SETTINGS, snoozed: {}, contacts: {}, outbox: {}, followUps: {}, tracked: {} });
    this.config.data.settings = { ...DEFAULT_SETTINGS, ...this.config.data.settings, oauth: { ...DEFAULT_SETTINGS.oauth, ...(this.config.data.settings || {}).oauth } };
    // one-time tidy-ups to settings people already have
    const st = this.config.data.settings;
    st.migrations = { ...(st.migrations || {}) };
    if (!st.migrations.noSlack) {
      // Slack used to be on by default; most people never signed in, so it goes (it can be added back in Apps)
      if (Array.isArray(st.apps)) st.apps = st.apps.filter(id => id !== 'slack');
      st.migrations.noSlack = true;
      this.config.save?.();
    }
    this.secrets = new SecretStore(path.join(dataDir, 'secrets.json'), secretCrypto);
    this.accounts = new Map();
    this.cache = new Map(); // accountId -> { [path]: { uidValidity, messages: {uid: summary} } }
    this.parsedCache = new Map(); // message id -> { parsed, at }
    this._outboxDone = new Map(); // outbox id -> 'sent', so Send now can tell sent from cancelled
    this.found = new Map(); // message id -> summary, for mail a search found outside the loaded folders
    this._cacheTimers = new Map();
    for (const cfg of this.config.get('accounts')) this._mount(cfg);
    { const t = setTimeout(() => { try { this._tidyOutboxFiles(); } catch { /* ignore */ } }, 5000); if (t.unref) t.unref(); }
    this._snoozeTimer = setInterval(() => { this._wakeSnoozed().catch(() => {}); this._runOutbox().catch(() => {}); this._checkFollowUps().catch(() => {}); this._pollTracked().catch(() => {}); }, 30 * 1000);
    this._outboxBusy = new Set();
    this._fullSyncing = new Set();
    this._guessCache = new Map();
    // every folder updates by itself: the one on screen every 20 s, the rest every 2 minutes
    this._folderMarks = new Map();
    this._activeView = null;
    this._lastWideCheck = 0;
    this._folderTimer = setInterval(() => this._checkFolders().catch(() => {}), FOLDER_CHECK_MS);
    if (this._folderTimer.unref) this._folderTimer.unref();
    this._cacheWriting = new Set();
    this._cacheDirty = new Set();
    setTimeout(() => this._trimBodies().catch(() => {}), 60 * 1000).unref?.();
    setTimeout(() => this._runOutbox().catch(() => {}), 5000).unref?.();
    if (this._snoozeTimer.unref) this._snoozeTimer.unref();
  }

  // ---------- accounts ----------

  _mount(cfg) {
    const acc = new MailAccount(cfg, () => this._auth(cfg));
    acc.on('status', st => this.emit('account-status', { accountId: cfg.id, ...st }));
    acc.on('inbox-changed', info => this.emit('inbox-changed', { accountId: cfg.id, ...info }));
    this.accounts.set(cfg.id, acc);
    this.cache.set(cfg.id, this._loadCache(cfg.id));
    return acc;
  }

  async _auth(cfg) {
    const secret = this.secrets.get(cfg.id);
    if (!secret) throw Object.assign(new Error('No password saved for this account.'), { authenticationFailed: true });
    const user = cfg.username || cfg.email;
    if (secret.type === 'oauth') {
      let token = secret;
      if (!token.expiresAt || token.expiresAt < Date.now() + 60 * 1000) token = await this._refreshToken(cfg.id, secret);
      return { user, accessToken: token.accessToken };
    }
    return { user, pass: secret.pass };
  }

  /**
   * One refresh at a time per account. Several connections asking at once would each spend the
   * refresh token, and providers that rotate it (Microsoft) can then sign the account out.
   */
  _refreshToken(id, secret) {
    this._refreshing = this._refreshing || new Map();
    if (this._refreshing.has(id)) return this._refreshing.get(id);
    const run = (async () => {
      const app = oauth.resolveClient(secret.provider, this.settings().oauth[secret.provider]);
      const token = { ...secret, ...(await oauth.refresh(secret.provider, app, secret)) };
      this.secrets.set(id, token);
      return token;
    })().finally(() => this._refreshing.delete(id));
    this._refreshing.set(id, run);
    return run;
  }

  publicAccount(cfg) {
    const acc = this.accounts.get(cfg.id);
    const secret = this.secrets.get(cfg.id);
    return {
      id: cfg.id, email: cfg.email, name: cfg.name, label: cfg.label || cfg.email, color: cfg.color,
      provider: cfg.provider, signature: cfg.signature || '', signatureImage: cfg.signatureImage || '', aliases: cfg.aliases || [],
      authType: secret ? secret.type : 'none', oauthProvider: secret && secret.provider ? secret.provider : null,
      imap: cfg.imap, smtp: cfg.smtp, username: cfg.username || '',
      status: acc ? acc.status : { state: 'idle' }
    };
  }

  listAccounts() { return this.config.get('accounts').map(c => this.publicAccount(c)); }

  async guessSettings(email) {
    const known = detectProvider(email);
    const p = known || (await this._autodiscover(email)) || guessCustom(email);
    const oauthReady = {};
    for (const kind of ['google', 'microsoft', 'yahoo']) { const c = oauth.resolveClient(kind, this.settings().oauth[kind]); oauthReady[kind] = !!c.clientId && (kind === 'microsoft' || !!c.clientSecret); }
    return { provider: p.key, name: p.name, imap: p.imap, smtp: p.smtp, auth: p.auth, help: p.help, appPasswordUrl: p.appPasswordUrl || null, oauthReady };
  }

  /**
   * Work out a custom domain's mail host: MX records tell us if it is really
   * Google Workspace or Microsoft 365; otherwise Mozilla's autoconfig database.
   */
  async _autodiscover(email) {
    const domain = String(email || '').split('@')[1];
    if (!domain) return null;
    if (this._guessCache.has(domain)) return this._guessCache.get(domain);
    let found = null;
    try {
      const mx = await Promise.race([
        dns.resolveMx(domain),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))
      ]);
      const hosts = mx.map(r => r.exchange.toLowerCase()).join(' ');
      if (/google|googlemail/.test(hosts)) {
        found = { ...PROVIDERS.gmail, key: 'gmail', name: 'Google Workspace', help: 'This domain uses Google Workspace. Sign in with Google, or use an app password.' };
      } else if (/outlook|microsoft/.test(hosts)) {
        found = { ...PROVIDERS.office365, key: 'office365', name: 'Microsoft 365', help: 'This domain uses Microsoft 365. Sign in with Microsoft.' };
      }
    } catch { /* no MX answer: try autoconfig below */ }
    if (!found) {
      try {
        const res = await fetch(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`, { signal: AbortSignal.timeout(4000) });
        if (res.ok) {
          const xml = await res.text();
          const pick = (tag, block) => { const m = block.match(new RegExp(`<${tag}>([^<]+)</${tag}>`)); return m ? m[1].trim() : ''; };
          const incoming = (xml.match(/<incomingServer type="imap">[\s\S]*?<\/incomingServer>/) || [''])[0];
          const outgoing = (xml.match(/<outgoingServer type="smtp">[\s\S]*?<\/outgoingServer>/) || [''])[0];
          if (incoming && outgoing) {
            const secure = b => !/STARTTLS|plain/i.test(pick('socketType', b));
            found = {
              key: 'custom', name: domain,
              imap: { host: pick('hostname', incoming), port: Number(pick('port', incoming)) || 993, secure: secure(incoming) },
              smtp: { host: pick('hostname', outgoing), port: Number(pick('port', outgoing)) || 465, secure: secure(outgoing) },
              auth: ['password'], sentIsAutomatic: false,
              help: 'We found your mail server settings automatically.'
            };
          }
        }
      } catch { /* offline or unknown domain: fall back to imap.<domain> guess */ }
    }
    this._guessCache.set(domain, found);
    return found;
  }

  /** Try IMAP + SMTP with the given settings before saving anything. */
  async _test(cfg, secret) {
    const user = cfg.username || cfg.email;
    const auth = secret.type === 'oauth' ? { user, accessToken: secret.accessToken } : { user, pass: secret.pass };
    const probe = new MailAccount(cfg, async () => auth);
    try {
      await probe.client();
      await probe.listFolders();
    } catch (err) {
      throw new Error(`Incoming mail (IMAP): ${friendlyError(err)}`);
    } finally {
      await probe.close();
    }
    try {
      await smtp.verify(cfg, auth);
    } catch (err) {
      throw new Error(`Outgoing mail (SMTP): ${friendlyError(err)}`);
    }
  }

  /**
   * @param form { email, name, password?, oauthToken?, provider, imap, smtp, username?, label?, skipTest? }
   */
  async addAccount(form) {
    const email = String(form.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.');
    if (this.config.get('accounts').some(a => a.email === email && (a.username || '') === (form.username || ''))) throw new Error('That account is already added.');
    const guess = await this.guessSettings(email);
    const existing = this.config.get('accounts');
    const cfg = {
      id: crypto.randomBytes(6).toString('hex'),
      email,
      name: (form.name || '').trim() || email.split('@')[0],
      label: (form.label || '').trim() || email,
      color: COLORS[existing.length % COLORS.length],
      provider: form.provider || guess.provider,
      imap: { ...guess.imap, ...(form.imap || {}) },
      smtp: { ...guess.smtp, ...(form.smtp || {}) },
      username: (form.username || '').trim(),
      aliases: [],
      signature: ''
    };
    const secret = form.oauthToken ? { type: 'oauth', ...form.oauthToken } : { type: 'password', pass: String(form.password || '') };
    if (secret.type === 'password' && !secret.pass) throw new Error('Enter the password or app password.');
    if (!form.skipTest) await this._test(cfg, secret);
    this.secrets.set(cfg.id, secret);
    this.config.set('accounts', [...existing, cfg]);
    this.config.flush();
    const acc = this._mount(cfg);
    acc.watch().catch(() => {});
    return this.publicAccount(cfg);
  }

  async updateAccount(id, patch) {
    const list = this.config.get('accounts');
    const i = list.findIndex(a => a.id === id);
    if (i === -1) throw new Error('Account not found.');
    const allowed = ['name', 'label', 'color', 'signature', 'aliases'];
    const next = { ...list[i] };
    for (const k of allowed) if (k in patch) next[k] = patch[k];
    const serverChange = patch.imap || patch.smtp || patch.username !== undefined || patch.password;
    if (serverChange) {
      if (patch.imap) next.imap = { ...next.imap, ...patch.imap };
      if (patch.smtp) next.smtp = { ...next.smtp, ...patch.smtp };
      if (patch.username !== undefined) next.username = patch.username;
      const secret = patch.password ? { type: 'password', pass: patch.password } : this.secrets.get(id);
      await this._test(next, secret);
      if (patch.password) this.secrets.set(id, secret);
      const old = this.accounts.get(id);
      if (old) await old.close();
    }
    list[i] = next;
    this.config.set('accounts', list);
    this.config.flush();
    if (serverChange) this._mount(next).watch().catch(() => {});
    else if (this.accounts.get(id)) this.accounts.get(id).cfg = next;
    return this.publicAccount(next);
  }

  /** How many scheduled or waiting emails would be left behind if this account were removed. */
  pendingForAccount(id) {
    return Object.values(this._outbox()).filter(o => o.draft && o.draft.accountId === id).length;
  }

  async removeAccount(id) {
    const acc = this.accounts.get(id);
    if (acc) await acc.close();
    this.accounts.delete(id);
    this.cache.delete(id);
    clearTimeout(this._cacheTimers.get(id)); this._cacheTimers.delete(id);
    this.secrets.set(id, null);
    this.config.set('accounts', this.config.get('accounts').filter(a => a.id !== id));
    const snoozed = this.config.get('snoozed');
    for (const k of Object.keys(snoozed)) if (k.startsWith(`${id}|`)) delete snoozed[k];
    this.config.set('snoozed', snoozed);
    // its scheduled emails stop for good; they stay in Scheduled so they can be opened and sent from another account
    const outbox = { ...this._outbox() };
    for (const [k, o] of Object.entries(outbox)) if (o.draft && o.draft.accountId === id) outbox[k] = { ...o, stopped: true, retryAt: 0, error: 'The account this was sending from was removed.' };
    this.config.set('outbox', outbox);
    this.config.flush();
    this.emit('outbox', this.listScheduled());
    for (const k of [...this.parsedCache.keys()]) if (k.startsWith(`${id}|`)) this.parsedCache.delete(k);
    try { fs.rmSync(this._cacheFile(id), { force: true }); } catch { /* ignore */ }
    // the saved message bodies of this account go too; other accounts' files are named differently and stay
    const dir = path.join(this.dataDir, 'bodies'), prefix = this._bodyPrefix(id);
    try { for (const n of fs.readdirSync(dir)) if (n.startsWith(prefix)) fs.rmSync(path.join(dir, n), { force: true }); } catch { /* none */ }
    return true;
  }

  async oauthSignIn(provider, loginHint) {
    const app = oauth.resolveClient(provider, this.settings().oauth[provider]);
    // only one browser sign-in at a time: a new one replaces one left waiting
    if (this._signIn && this._signIn.cancel) this._signIn.cancel();
    const control = {};
    this._signIn = control;
    try {
      const token = await oauth.signIn(provider, { ...app, loginHint }, this.openExternal, undefined, this.focusApp, control);
      return { email: token.email || loginHint || '', token: { provider, ...token } };
    } finally {
      if (this._signIn === control) this._signIn = null;
    }
  }

  /** Stop waiting for the browser. */
  cancelSignIn() {
    if (this._signIn && this._signIn.cancel) this._signIn.cancel();
    return true;
  }

  /** Open the provider's sign-in page again, for a tab that was closed. */
  async reopenSignIn() {
    if (!this._signIn || !this._signIn.reopen) return false;
    await this._signIn.reopen();
    return true;
  }

  /** Sign an existing OAuth account in again (token revoked/expired) without removing it. */
  async reauthAccount(id) {
    const cfg = this.config.get('accounts').find(a => a.id === id);
    if (!cfg) throw new Error('Account not found.');
    const secret = this.secrets.get(id);
    const provider = (secret && secret.provider) || (cfg.provider === 'gmail' ? 'google' : cfg.provider === 'yahoo' ? 'yahoo' : 'microsoft');
    const { token } = await this.oauthSignIn(provider, cfg.email);
    const next = { type: 'oauth', ...token };
    await this._test(cfg, next);
    this.secrets.set(id, next);
    const old = this.accounts.get(id);
    if (old) await old.close();
    this._mount(cfg).watch().catch(() => {});
    this.emit('changed', {});
    return this.publicAccount(cfg);
  }

  async startWatching() {
    for (const acc of this.accounts.values()) acc.watch().catch(() => {});
  }

  /** Reconnect every account at once (after sleep or a network change). */
  async reconnect() {
    await Promise.all([...this.accounts.values()].map(acc => acc.reconnect().catch(() => {})));
    return true;
  }

  // ---------- settings ----------

  settings() { return this.config.get('settings'); }
  /**
   * Drafts kept on this Mac, one per draft: two compose windows, or a send finishing while you write
   * the next email, never overwrite or wipe each other's copy.
   */
  saveComposeDraft(p) {
    if (!p || !p.draftId) throw new Error('A draft needs an id.');
    const all = { ...(this.settings().composeDrafts || {}), [p.draftId]: { ...p, savedAt: Date.now() } };
    // keep the 20 newest; an old abandoned draft makes way
    const keep = Object.values(all).sort((a, b) => b.savedAt - a.savedAt).slice(0, 20);
    this.setSettings({ composeDrafts: Object.fromEntries(keep.map(d => [d.draftId, d])), composeDraft: null });
    return true;
  }
  clearComposeDraft(draftId) {
    const all = { ...(this.settings().composeDrafts || {}) };
    if (!(draftId in all) && !this.settings().composeDraft) return false;
    delete all[draftId];
    const legacy = this.settings().composeDraft;
    this.setSettings({ composeDrafts: all, ...(legacy && (!legacy.draftId || legacy.draftId === draftId) ? { composeDraft: null } : {}) });
    return true;
  }

  setSettings(patch) {
    const next = { ...this.settings(), ...patch };
    if (patch.autoReply) {
      const was = autoreply.clean(this.settings().autoReply);
      const ar = autoreply.clean({ ...was, ...patch.autoReply });
      // only mail that arrives after you switch it on is answered
      if (ar.on && (!was.on || !ar.since)) ar.since = Date.now();
      if (!ar.on) ar.since = null;
      next.autoReply = ar;
    }
    if (patch.oauth) next.oauth = { ...this.settings().oauth, ...patch.oauth };
    this.config.set('settings', next);
    this.config.flush();
    this.emit('settings', next);
    return next;
  }

  // ---------- cache ----------

  _cacheFile(accountId) { return path.join(this.dataDir, 'cache', `${accountId}.json`); }
  _loadCache(accountId) {
    try { return JSON.parse(fs.readFileSync(this._cacheFile(accountId), 'utf8')); } catch { return {}; }
  }
  _saveCache(accountId) {
    clearTimeout(this._cacheTimers.get(accountId));
    this._cacheTimers.set(accountId, setTimeout(() => this._writeCache(accountId), 800));
  }
  /**
   * Write the cache without holding up the app, into a side file that is then swapped in,
   * so quitting or a crash mid-write never leaves a half-written cache behind.
   */
  _writeCache(accountId) {
    this._cacheTimers.delete(accountId);
    if (this._cacheWriting.has(accountId)) { this._cacheDirty.add(accountId); return; }
    if (!this.cache.has(accountId)) return;
    const file = this._cacheFile(accountId);
    const tmp = `${file}.tmp`;
    this._cacheWriting.add(accountId);
    const done = () => {
      this._cacheWriting.delete(accountId);
      if (this._cacheDirty.delete(accountId)) this._writeCache(accountId);
    };
    // a big mailbox is turned into text a few hundred messages at a time, handing the app back in
    // between, so a save never freezes clicks and new mail while it runs
    (async () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const out = fs.createWriteStream(tmp, { mode: 0o600 });
      const failed = new Promise((_, reject) => out.on('error', reject));
      const put = async text => { if (!out.write(text)) await Promise.race([new Promise(r => out.once('drain', r)), failed]); };
      const breathe = () => new Promise(r => setImmediate(r));
      const c = this.cache.get(accountId) || {};
      await put('{');
      let firstFolder = true;
      for (const folder of Object.keys(c)) {
        const f = c[folder];
        if (!f) continue;
        const { messages = {}, ...meta } = f;
        await put(`${firstFolder ? '' : ','}${JSON.stringify(folder)}:${JSON.stringify(meta).slice(0, -1)}${Object.keys(meta).length ? ',' : ''}"messages":{`);
        firstFolder = false;
        let first = true, n = 0, chunk = '';
        for (const uid of Object.keys(messages)) {
          const m = messages[uid];
          if (!m) continue;
          chunk += `${first ? '' : ','}${JSON.stringify(uid)}:${JSON.stringify(m)}`;
          first = false;
          if (++n % 400 === 0) { await put(chunk); chunk = ''; await breathe(); }
        }
        await put(chunk + '}}');
      }
      await put('}');
      await new Promise((resolve, reject) => { out.end(resolve); failed.catch(reject); });
      await fs.promises.rename(tmp, file);
    })().catch(() => { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } }).finally(done);
  }
  /** Write any cache still waiting, right now (on quit). */
  _flushCaches() {
    // a save still running, or waiting behind one, is written now too
    for (const id of [...this._cacheWriting, ...this._cacheDirty]) if (!this._cacheTimers.has(id)) this._cacheTimers.set(id, null);
    for (const [accountId, t] of this._cacheTimers) {
      clearTimeout(t);
      try {
        const file = this._cacheFile(accountId);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // its own side file, so a save still running in the background can't write into this one
        fs.writeFileSync(`${file}.quit.tmp`, JSON.stringify(this.cache.get(accountId) || {}), { mode: 0o600 });
        fs.renameSync(`${file}.quit.tmp`, file);
      } catch { /* the next start fetches again */ }
    }
    this._cacheTimers.clear();
  }
  _cachedFolder(accountId, folder) {
    const c = this.cache.get(accountId) || {};
    return c[folder] ? Object.values(c[folder].messages) : [];
  }
  _patchCached(id, fn) {
    const { accountId, path: folder, uid } = splitId(id);
    const c = this.cache.get(accountId);
    const m = c && c[folder] && c[folder].messages[uid];
    if (m) { fn(m); this._saveCache(accountId); }
    return m;
  }
  _dropCached(id) {
    const { accountId, path: folder, uid } = splitId(id);
    const c = this.cache.get(accountId);
    if (c && c[folder]) { delete c[folder].messages[uid]; this._saveCache(accountId); }
  }
  _findSummary(id) {
    const { accountId, path: folder, uid } = splitId(id);
    const c = this.cache.get(accountId);
    return (c && c[folder] && c[folder].messages[uid]) || this.found.get(id) || (this.config.get('snoozed')[id] || {}).summary || null;
  }

  /**
   * Sync one window of a folder into the cache and return EVERYTHING cached for
   * that folder so far. The newest window lands first; _fullSync then walks the
   * rest in the background, so the whole mailbox ends up loaded, not just 150.
   */
  async _syncFolder(accountId, folder, limit = 200, { offset = 0, previews = true } = {}) {
    const acc = this.accounts.get(accountId);
    const c = this.cache.get(accountId) || {};
    const known = c[folder];
    const res = await acc.fetchSummaries(folder, { limit, offset, known, previews });
    const sameBox = known && known.uidValidity === res.uidValidity;
    const messages = sameBox ? { ...known.messages } : {};
    if (sameBox && res.windowAll) {
      // the folder is empty now: everything was deleted elsewhere
      for (const uid of Object.keys(messages)) delete messages[uid];
    } else if (sameBox && res.startSeq) {
      // drop cached mail that vanished from the span we just re-read (deleted or moved elsewhere).
      // UIDs only grow, so the span is a UID range; positions shift when mail is deleted.
      const seen = new Set(res.messages.map(m => m.uid));
      for (const m of Object.values(messages)) {
        if (!seen.has(m.uid) && m.uid >= res.firstUid && m.uid <= res.lastUid) delete messages[m.uid];
      }
    }
    for (const m of res.messages) {
      const prev = messages[m.uid];
      messages[m.uid] = prev && prev.preview && !m.preview ? { ...m, preview: prev.preview } : m;
    }
    // older mail deleted on another device sits outside the span just read; when this Mac holds more
    // than the server says there are, or every half hour, compare the full UID list and drop what's gone
    let reconciledAt = sameBox ? known.reconciledAt || 0 : 0;
    if (sameBox && !offset && (Object.keys(messages).length > res.total || Date.now() - reconciledAt > 30 * 60e3)) {
      try {
        const live = new Set((await acc.allUids(folder)).map(Number));
        for (const uid of Object.keys(messages)) if (!live.has(Number(uid))) delete messages[uid];
        reconciledAt = Date.now();
      } catch { /* try again next time */ }
    }
    const held = Object.keys(messages).length;
    const fetchedBefore = sameBox ? Math.min(known.fetched || 0, held) : 0;
    const fetched = Math.min(res.total, Math.max(fetchedBefore, offset + res.messages.length));
    c[folder] = {
      uidValidity: res.uidValidity, messages, syncedAt: Date.now(), reconciledAt,
      total: res.total, fetched, complete: fetched >= res.total && held >= Math.min(res.total, fetched)
    };
    this.cache.set(accountId, c);
    this._saveCache(accountId);
    const all = Object.values(messages);
    if (!res.fetched || offset) return all;
    const fresh = res.messages.slice(-res.fetched);
    this._learnContacts(fresh);
    // rules only touch mail that arrives from now on, never what was already there
    if (folder === 'INBOX' && sameBox) {
      const blocked = new Set(this.settings().blockedSenders || []);
      const bad = fresh.filter(m => blocked.has(((m.from || {}).address || '').toLowerCase()));
      if (bad.length) await this._moveTo(bad.map(m => m.id), '\\Junk').catch(() => {});
      const gone = await this._applyRules(accountId, fresh).catch(() => new Set());
      const removed = new Set([...gone, ...bad.map(m => m.id)]);
      this._autoReply(accountId, fresh.filter(m => !removed.has(m.id))).catch(() => {});
      if (removed.size) return all.filter(m => !removed.has(m.id));
    }
    return all;
  }

  /** The view on screen, so its folders are checked most often. */
  setActiveView(view) {
    this._activeView = view && typeof view === 'object' ? { kind: view.kind, box: view.box, accountId: view.accountId, path: view.path } : null;
  }

  /** The folders a view shows, as [accountId, path] pairs. */
  _viewFolders(view) {
    if (!view) return [];
    if (view.kind === 'folder') return view.accountId && view.path ? [[view.accountId, view.path]] : [];
    const uses = { sent: ['\\Sent'], drafts: ['\\Drafts'], trash: ['\\Trash'], archive: ['\\Archive'], flagged: ['\\Flagged'], attachments: ['\\Sent'] }[view.box] || [];
    const out = [];
    for (const [id, acc] of this.accounts) {
      for (const use of uses) {
        const f = (acc.folders || []).find(x => x.specialUse === use);
        if (f) out.push([id, f.path]);
      }
    }
    return out;
  }

  /**
   * Look at folders with a cheap STATUS and report the ones that changed since the last look,
   * so mail that lands in (or leaves) any folder shows up without opening it again.
   * The Inbox keeps its own instant watcher; here it is only checked for its unread count.
   */
  async _checkFolders(opts = {}) {
    // one look at a time; a caller that arrives mid-look waits for it, then looks again
    while (this._folderCheck) await this._folderCheck.catch(() => {});
    this._folderCheck = this._lookAtFolders(opts);
    try { return await this._folderCheck; } finally { this._folderCheck = null; }
  }

  async _lookAtFolders({ wide = false } = {}) {
    {
      const now = Date.now();
      if (now - this._lastWideCheck >= FOLDER_WIDE_MS) wide = true;
      if (wide) this._lastWideCheck = now;
      const inView = new Set(this._viewFolders(this._activeView).map(([id, p]) => `${id}|${p}`));
      const targets = new Map();
      const add = (id, p) => { if (id && p) targets.set(`${id}|${p}`, [id, p]); };
      for (const key of inView) { const i = key.indexOf('|'); add(key.slice(0, i), key.slice(i + 1)); }
      for (const [id, acc] of this.accounts) {
        const inbox = (acc.folders || []).find(f => f.specialUse === '\\Inbox');
        add(id, inbox ? inbox.path : 'INBOX');
        if (!wide) continue;
        const skip = new Set((acc.folders || []).filter(f => f.specialUse === '\\All').map(f => f.path));
        const wanted = [
          ...(acc.folders || []).filter(f => f.specialUse && f.specialUse !== '\\All').map(f => f.path),
          ...Object.keys(this.cache.get(id) || {})
        ];
        let n = 0;
        for (const p of wanted) { if (skip.has(p) || n >= FOLDER_WIDE_MAX) continue; add(id, p); n++; }
      }
      const changed = [];
      for (const [key, [id, p]] of targets) {
        const acc = this.accounts.get(id);
        if (!acc || acc.closed || !acc.status || acc.status.state !== 'online') continue;
        let st;
        try { st = await acc.folderStatus(p); } catch { continue; }
        const mark = `${st.messages}|${st.uidNext}|${st.unseen}|${st.modseq}`;
        const prev = this._folderMarks.get(key);
        this._folderMarks.set(key, mark);
        const cached = (this.cache.get(id) || {})[p];
        const moved = prev === undefined ? !!(cached && cached.total !== undefined && cached.total !== st.messages) : prev !== mark;
        const f = (acc.folders || []).find(x => x.path === p);
        const countMoved = !!(f && (f.unseen !== st.unseen || f.total !== st.messages));
        if (f) { f.unseen = st.unseen; f.total = st.messages; }
        const isInbox = p.toUpperCase() === 'INBOX' || (f && f.specialUse === '\\Inbox');
        if (moved || countMoved) changed.push({ accountId: id, path: p, unseen: st.unseen, total: st.messages, inView: moved && inView.has(key) && !isInbox });
      }
      if (changed.length) this.emit('folders-changed', changed);
      return changed;
    }
  }

  /**
   * Bring every folder of every account up to date at once: when Barid opens, when it comes
   * back to the front after a while, and after the Mac wakes. Each folder downloads only what's
   * new (its newest 100 the first time), one folder at a time so the open view stays quick.
   */
  async refreshAllFolders() {
    if (this._refreshingAll) return this._refreshingAll;
    this._refreshingAll = (async () => {
      let synced = 0;
      // list every account's folders first, so the progress shown is out of the real total
      const plan = [];
      for (const [id, acc] of [...this.accounts]) {
        if (acc.closed) continue;
        let folders;
        try { folders = await acc.listFolders(); } catch { continue; } // offline or signed out: skip this account
        this.emit('folders-changed', folders.map(f => ({ accountId: id, path: f.path, unseen: f.unseen, total: f.total, inView: false })));
        plan.push({ id, acc, folders, wanted: folders.filter(f => f.specialUse !== '\\All').slice(0, REFRESH_ALL_MAX) });
      }
      const total = plan.reduce((n, p) => n + p.wanted.length, 0);
      let done = 0;
      for (const { id, acc, folders, wanted } of plan) {
        for (const f of wanted) {
          if (!this.accounts.has(id) || acc.closed) break;
          this.emit('folders-progress', { running: true, done, total, accountId: id, folder: f.name || f.path });
          try { await this._syncFolder(id, f.path, 100); synced++; } catch { /* a folder the server won't open: skip it */ }
          done++;
        }
        this.emit('folders-changed', folders.map(f => ({ accountId: id, path: f.path, unseen: f.unseen, total: f.total, inView: false })));
      }
      this.emit('folders-progress', { running: false, done, total, at: Date.now() });
      // note where every folder stands now, so the regular checks only report what changes next
      await this._checkFolders({ wide: true }).catch(() => {});
      this.emit('changed', {});
      return synced;
    })();
    try { return await this._refreshingAll; } finally { this._refreshingAll = null; }
  }

  /** Keep the saved message bodies to the newest few thousand so the disk cache doesn't grow forever. */
  async _trimBodies(keep = BODY_CACHE_MAX) {
    const dir = path.join(this.dataDir, 'bodies');
    let names;
    try { names = await fs.promises.readdir(dir); } catch { return 0; }
    if (names.length <= keep) return 0;
    const files = [];
    for (const name of names) {
      try { files.push({ name, at: (await fs.promises.stat(path.join(dir, name))).mtimeMs }); } catch { /* gone */ }
    }
    files.sort((a, b) => b.at - a.at);
    let removed = 0;
    for (const f of files.slice(keep)) {
      try { await fs.promises.unlink(path.join(dir, f.name)); removed++; } catch { /* ignore */ }
    }
    return removed;
  }

  folderSyncInfo(accountId, folder) {
    const c = (this.cache.get(accountId) || {})[folder];
    if (!c) return { loaded: 0, total: 0, complete: false };
    return { loaded: Object.keys(c.messages || {}).length, total: c.total || 0, complete: !!c.complete };
  }

  /** Walk the rest of a folder in the background until every message is loaded. */
  _fullSync(accountId, folder) {
    const key = `${accountId}|${folder}`;
    if (this._fullSyncing.has(key)) return;
    const info = this.folderSyncInfo(accountId, folder);
    if (info.complete || !info.total) return;
    this._fullSyncing.add(key);
    (async () => {
      let sinceEmit = 0;
      try {
        for (;;) {
          const c = (this.cache.get(accountId) || {})[folder];
          if (!c || c.complete) break;
          const before = c.fetched || 0;
          await this._syncFolder(accountId, folder, 250, { offset: before, previews: false });
          const after = (this.cache.get(accountId) || {})[folder];
          if (!after || (after.fetched || 0) <= before) break;
          sinceEmit += (after.fetched || 0) - before;
          if (after.complete || sinceEmit >= 1000) { sinceEmit = 0; this.emit('changed', {}); }
        }
      } catch { /* offline or server hiccup: the next loadView resumes the walk */ }
      finally { this._fullSyncing.delete(key); }
    })();
  }

  /** Run the mail rules on newly arrived messages. Returns the ids that left the folder. */
  async _applyRules(accountId, fresh) {
    const own = this.config.get('accounts').map(a => a.email);
    const all = (this.settings().rules || []).map(rules.clean).filter(r => r.enabled && r.contains);
    const gone = new Set();
    if (!all.length || !fresh.length) return gone;
    // a Trash rule that is too broad, or just caught every new email, is paused and you're told
    const runaway = all.filter(r => rules.tooBroad(r, own) || rules.caughtEverything(r, fresh, accountId));
    if (runaway.length) this._pauseRules(runaway, fresh.length);
    const list = all.filter(r => !runaway.includes(r));
    if (!list.length) return gone;
    const p = rules.plan(list, fresh, accountId);
    const toTrash = (p.moves.get('\\Trash') || []).length;
    if (p.read.length) await this.setFlags(p.read, { seen: true }).catch(() => {});
    if (p.star.length) await this.setFlags(p.star, { flagged: true }).catch(() => {});
    for (const [dest, ids] of p.moves) {
      try { for (const id of await this._moveTo(ids, dest)) gone.add(id); } catch { /* folder missing: leave the mail where it is */ }
    }
    // deleting is never silent
    if (toTrash) this.emit('rules-trashed', { count: toTrash });
    return gone;
  }

  /** Answer new email with your automatic reply, when it's on. Returns how many were sent. */
  async _autoReply(accountId, fresh) {
    const ar = this.settings().autoReply;
    if (!fresh.length || !autoreply.isActive(ar)) return 0;
    const cfg = this.config.get('accounts').find(a => a.id === accountId);
    if (!cfg) return 0;
    const own = [cfg.email, ...(cfg.aliases || [])];
    const now = Date.now();
    const log = autoreply.prune(this.config.get('autoReplied'), now);
    const contacts = this.config.get('contacts') || {};
    // one reply per sender per batch, and never a flood
    const recent = Object.values(log).filter(t => now - t < 36e5).length;
    let budget = Math.max(0, Math.min(20, 60 - recent));
    const picked = new Map();
    for (const m of fresh) {
      const from = String((m.from || {}).address || '').toLowerCase();
      if (picked.has(from)) continue;
      const why = autoreply.skipReason(m, { ar, accountId, own, contacts, last: log[`${accountId}|${from}`], now });
      if (!why) picked.set(from, m);
    }
    if (!picked.size) return 0;
    const auth = await this._auth(cfg);
    let sent = 0;
    const to = [];
    for (const [from, m] of picked) {
      if (!budget--) break;
      const mine = own.map(x => x.toLowerCase());
      const addressed = [...(m.to || []), ...(m.cc || [])].map(x => String(x.address || '').toLowerCase()).find(x => mine.includes(x));
      const mail = autoreply.buildReply(m, ar, { name: cfg.name, address: (cfg.aliases || []).map(x => x.toLowerCase()).includes(addressed) ? addressed : cfg.email });
      try {
        await smtp.send(cfg, auth, mail);
        log[`${accountId}|${from}`] = Date.now();
        to.push((m.from || {}).name || from);
        sent++;
      } catch { /* try again next time this sender writes */ }
    }
    this.config.set('autoReplied', log);
    this.config.flush();
    if (sent) this.emit('auto-replied', { count: sent, to });
    return sent;
  }

  _pauseRules(list, seen) {
    const ids = new Set(list.map(r => r.id));
    const next = (this.settings().rules || []).map(r => (ids.has(rules.clean(r).id) ? { ...r, enabled: false, pausedReason: 'too-broad' } : r));
    this.setSettings({ rules: next });
    this.emit('rules-paused', { rules: list.map(r => ({ id: r.id, field: r.field, contains: r.contains })), seen });
  }

  /** Run one rule on the mail already in the inbox, when the person asks for it. */
  async runRuleNow(rule) {
    const r = rules.clean({ ...rule, enabled: true });
    if (!r.contains) return 0;
    if (rules.tooBroad(r, this.config.get('accounts').map(a => a.email))) {
      throw new Error('This rule would send almost every email to Trash. Use a longer sender, word or address.');
    }
    let count = 0;
    for (const accountId of this.accounts.keys()) {
      if (r.accountId && r.accountId !== accountId) continue;
      const inbox = await this._syncFolder(accountId, 'INBOX', 300).catch(() => []);
      const p = rules.plan([r], inbox, accountId);
      count += p.read.length + p.star.length + [...p.moves.values()].reduce((n, ids) => n + ids.length, 0);
      if (p.read.length) await this.setFlags(p.read, { seen: true });
      if (p.star.length) await this.setFlags(p.star, { flagged: true });
      for (const [dest, ids] of p.moves) await this._moveTo(ids, dest);
    }
    return count;
  }

  _learnContacts(messages) {
    const contacts = this.config.get('contacts');
    const mine = new Set(this.config.get('accounts').map(a => String(a.email || '').toLowerCase()));
    for (const m of messages) {
      // mail you sent tells Barid who you really write to, not just who writes to you
      const fromMe = !m.from || mine.has((m.from.address || '').toLowerCase());
      for (const a of [m.from, ...(m.to || []), ...(m.cc || [])]) {
        const addr = String((a && a.address) || '').trim().toLowerCase();
        if (!addr || mine.has(addr) || /no-?reply|mailer-daemon|notifications?@/i.test(addr)) continue;
        const cur = contacts[addr] || { name: '', count: 0 };
        if (cur.hidden) continue;
        contacts[addr] = { ...cur, name: cur.ownName ? cur.name : (a.name || cur.name), count: (cur.count || 0) + 1, last: Math.max(cur.last || 0, m.date || 0), ...((cur.wrote || (fromMe && a !== m.from)) ? { wrote: true } : {}) };
      }
    }
    const entries = Object.entries(contacts);
    if (entries.length > 2000) {
      entries.sort((x, y) => (!!y[1].saved - !!x[1].saved) || (!!y[1].hidden - !!x[1].hidden) || ((y[1].count || 0) - (x[1].count || 0)) || ((y[1].last || 0) - (x[1].last || 0)));
      this.config.set('contacts', Object.fromEntries(entries.slice(0, 1500)));
    } else {
      this.config.set('contacts', contacts);
    }
  }

  /** Whether an email's pictures load by themselves: everyone, people you chose, or people you write to. */
  _picturesAllowed(address) {
    const s = this.settings();
    if (s.loadRemoteImages || (s.trustedSenders || []).includes(address)) return true;
    if (s.picturesFromPeopleYouWrite === false) return false;
    const c = (this.config.get('contacts') || {})[address];
    return !!(c && c.wrote);
  }

  /** What Barid knows about one person, for the card at the top of their mail. */
  person(address) {
    const a = String(address || '').toLowerCase();
    const c = (this.config.get('contacts') || {})[a] || {};
    const s = this.settings();
    return { address: a, name: c.hidden ? '' : (c.name || ''), company: c.company || '', phone: c.phone || '', note: c.note || '', saved: !!c.saved, wrote: !!c.wrote, vip: (s.vip || []).includes(a), blocked: (s.blockedSenders || []).includes(a), picturesAllowed: this._picturesAllowed(a) };
  }

  suggestContacts(prefix) {
    const q = String(prefix || '').toLowerCase().trim();
    if (!q) return [];
    const out = [];
    for (const [address, c] of Object.entries(this.config.get('contacts'))) {
      if (c.hidden) continue;
      if (address.includes(q) || (c.name || '').toLowerCase().includes(q)) out.push({ address, name: c.name, score: (c.count || 0) + (c.saved ? 30 : 0) + (address.startsWith(q) ? 50 : 0) });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 8).map(({ address, name }) => ({ address, name }));
  }

  // ---------- views ----------

  /** Folders for every account, for the sidebar. */
  async folders(accountId) {
    const acc = this.accounts.get(accountId);
    if (!acc) return [];
    try { return await acc.listFolders(); } catch (err) { throw new Error(friendlyError(err)); }
  }

  async createFolder(accountId, path) {
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('Account not found.');
    try { return await acc.createFolder(String(path || '').trim()); }
    catch (err) { throw new Error(friendlyError(err)); }
  }

  async renameFolder(accountId, path, newPath) {
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('Account not found.');
    try {
      const out = await acc.renameFolder(path, String(newPath || '').trim());
      const c = this.cache.get(accountId) || {};
      delete c[path];
      this.cache.set(accountId, c);
      return out;
    } catch (err) { throw new Error(friendlyError(err)); }
  }

  /** Right-click › Mark all as read on a folder. */
  async markFolderRead(accountId, path) {
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('Account not found.');
    try { await acc.markAllSeen(path); } catch (err) { throw new Error(friendlyError(err)); }
    const c = this.cache.get(accountId) || {};
    for (const m of Object.values((c[path] || {}).messages || {})) m.flags = { ...(m.flags || {}), seen: true };
    this.cache.set(accountId, c);
    this._saveCache(accountId);
    const acc2 = acc.folders && acc.folders.find(f => f.path === path);
    if (acc2) acc2.unseen = 0;
    this.emit('changed', {});
    this.emit('unread');
    return true;
  }

  async deleteFolder(accountId, path) {
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('Account not found.');
    try {
      const out = await acc.deleteFolder(path);
      const c = this.cache.get(accountId) || {};
      delete c[path];
      this.cache.set(accountId, c);
      this._saveCache(accountId);
      return out;
    } catch (err) { throw new Error(friendlyError(err)); }
  }

  _visible(messages, { gatekeeperBox = false } = {}) {
    const snoozed = this.config.get('snoozed');
    const blocked = new Set(this.settings().blockedSenders || []);
    const muted = new Set(this.settings().mutedThreads || []);
    const gk = this.settings().gatekeeper || {};
    const approved = new Set((gk.approved || []).map(x => String(x).toLowerCase()));
    const vip = new Set((this.settings().vip || []).map(x => String(x).toLowerCase()));
    const mine = new Set(this.config.get('accounts').map(a => String(a.email || '').toLowerCase()));
    const pending = m => {
      if (!gk.on) return false;
      const addr = ((m.from || {}).address || '').toLowerCase();
      return !!addr && !approved.has(addr) && !vip.has(addr) && !mine.has(addr);
    };
    return messages.filter(m => !snoozed[m.id]
      && !blocked.has(((m.from || {}).address || '').toLowerCase())
      && !muted.has(muteKey(m))
      && (gatekeeperBox ? pending(m) : !pending(m)));
  }

  /** Turn Gatekeeper on/off. Turning it on approves everyone already in your inbox/contacts. */
  setGatekeeper(on) {
    const gk = this.settings().gatekeeper || { on: false, approved: [] };
    let approved = gk.approved || [];
    if (on && !approved.length) {
      const seen = new Set(approved.map(x => x.toLowerCase()));
      for (const id of this.accounts.keys()) {
        for (const m of this._cachedFolder(id, 'INBOX')) {
          const a = ((m.from || {}).address || '').toLowerCase();
          if (a) seen.add(a);
        }
      }
      for (const a of Object.keys(this.config.get('contacts') || {})) seen.add(a.toLowerCase());
      approved = [...seen];
    }
    this.setSettings({ gatekeeper: { on: !!on, approved } });
    return this.settings().gatekeeper;
  }

  approveSender(address) {
    const gk = this.settings().gatekeeper || { on: false, approved: [] };
    const addr = String(address || '').toLowerCase();
    if (addr && !(gk.approved || []).includes(addr)) {
      this.setSettings({ gatekeeper: { ...gk, approved: [...(gk.approved || []), addr] } });
    }
    return true;
  }

  /**
   * view: { kind: 'unified', box: 'inbox'|'flagged'|'sent'|'snoozed'|'unread' } or { kind: 'folder', accountId, path }
   * cachedOnly: return what's on disk right away (for instant start), without hitting the network.
   */
  async loadView(view, { cachedOnly = false, since } = {}) {
    const errors = [];
    let messages = [];
    const ids = [...this.accounts.keys()];

    if (view.kind === 'folder') {
      const folder = view.path;
      if (cachedOnly) messages = this._cachedFolder(view.accountId, folder);
      else {
        try { messages = await this._syncFolder(view.accountId, folder, 200); this._fullSync(view.accountId, folder); }
        catch (err) { errors.push({ accountId: view.accountId, error: friendlyError(err) }); messages = this._cachedFolder(view.accountId, folder); }
      }
      if (folder.toUpperCase() === 'INBOX') messages = this._visible(messages);
    } else if (view.box === 'snoozed') {
      messages = Object.entries(this.config.get('snoozed')).map(([, s]) => ({ ...s.summary, snoozedUntil: s.until }));
    } else {
      const results = await Promise.all(ids.map(async accountId => {
        const acc = this.accounts.get(accountId);
        try {
          let folder = 'INBOX';
          const special = { sent: '\\Sent', drafts: '\\Drafts', trash: '\\Trash', archive: '\\Archive' }[view.box];
          if (special) folder = cachedOnly ? (acc.folders ? await acc.folderFor(special) : null) : await acc.folderFor(special);
          if (view.box === 'attachments') {
            // files people sent you and files you sent
            const sent = acc.folders || !cachedOnly ? await acc.folderFor('\\Sent').catch(() => null) : null;
            const inbox = cachedOnly ? this._cachedFolder(accountId, 'INBOX') : await this._syncFolder(accountId, 'INBOX', 200);
            const out = sent ? (cachedOnly ? this._cachedFolder(accountId, sent) : await this._syncFolder(accountId, sent, 200)) : [];
            if (!cachedOnly) { this._fullSync(accountId, 'INBOX'); if (sent) this._fullSync(accountId, sent); }
            return [...inbox, ...out];
          }
          if (view.box === 'flagged') {
            const f = cachedOnly ? null : await acc.folderFor('\\Flagged');
            if (f) folder = f;
          }
          if (!folder) return [];
          const list = cachedOnly ? this._cachedFolder(accountId, folder) : await this._syncFolder(accountId, folder, 200);
          if (!cachedOnly) this._fullSync(accountId, folder);
          return list;
        } catch (err) {
          errors.push({ accountId, error: friendlyError(err) });
          return this._cachedFolder(accountId, 'INBOX');
        }
      }));
      messages = results.flat();
      if (view.box === 'inbox' || view.box === 'unread') messages = this._visible(messages);
      if (view.box === 'gatekeeper') messages = this._visible(messages, { gatekeeperBox: true });
      if (view.box === 'unread') messages = messages.filter(m => !m.flags.seen);
      if (view.box === 'vip') {
        const vip = new Set(this.settings().vip || []);
        messages = this._visible(messages).filter(m => vip.has((m.from && m.from.address) || ''));
      }
      if (view.box === 'attachments') messages = messages.filter(m => m.hasAttachments);
      if (view.box === 'flagged') messages = messages.filter(m => m.flags.flagged);
      if (view.box === 'todo' || view.box === 'toread') {
        const ids = new Set(this.settings()[view.box === 'todo' ? 'todoIds' : 'toreadIds'] || []);
        messages = messages.filter(m => ids.has(m.id));
      }
    }

    if (view.kind === 'unified' && view.box === 'inbox' && !cachedOnly) this.emit('unread', messages.filter(m => !m.flags.seen).length);
    let sync = null;
    if (view.kind === 'folder') sync = this.folderSyncInfo(view.accountId, view.path);
    else if (view.box !== 'snoozed') {
      sync = { loaded: 0, total: 0, complete: true };
      for (const id of ids) {
        const specialUse = { sent: '\\Sent', drafts: '\\Drafts', trash: '\\Trash', archive: '\\Archive' }[view.box];
        const specialPath = specialUse ? ((this.accounts.get(id).folders || []).find(f => f.specialUse === specialUse) || {}).path : null;
        const info = this.folderSyncInfo(id, specialPath || 'INBOX');
        sync.loaded += info.loaded; sync.total += info.total; sync.complete = sync.complete && (info.complete || !info.total);
      }
    }
    // the window asks "anything new since this?"; when nothing changed it gets a tiny answer
    // instead of the whole folder again, so quiet refreshes cost almost nothing
    const sig = cachedOnly ? null : viewSignature(messages, errors, sync, this.settings().conversationView);
    if (since && sig === since) return { unchanged: true, sig, errors, sync };
    const threads = this.settings().conversationView ? groupThreads(messages) : messages.map(m => groupThreads([m])[0]);
    for (const t of threads) t.category = classify({ from: t.from, subject: t.subject, bulk: t.bulk });
    const map = {};
    for (const m of messages) map[m.id] = m;
    return { threads, messages: map, errors, sync, sig };
  }

  /**
   * Search mail. scope picks where, like Outlook's "Current folder / All folders":
   * { path } is one folder of one account, { special: '\\Inbox' } is that folder on every account, nothing is all mail.
   */
  async search(text, accountId, scope = null) {
    const q = String(text || '').trim();
    if (!q) return { threads: [], messages: {}, errors: [] };
    const errors = [];
    const targets = accountId ? [accountId] : [...this.accounts.keys()];
    const lists = await Promise.all(targets.map(async id => {
      const acc = this.accounts.get(id);
      if (!acc) return [];
      try {
        if (scope && (scope.path || scope.special)) {
          const folder = scope.path || await acc.folderFor(scope.special);
          return folder ? await acc.search(folder, q, { limit: 400 }) : [];
        }
        const all = await acc.folderFor('\\All');
        if (all) return await acc.search(all, q, { limit: /^with:/i.test(q) ? 1000 : 200 });
        // without an All Mail folder, look in the Inbox, Sent, Archive and your own folders
        const found = [];
        for (const folder of this._searchFolders(acc)) {
          try { found.push(...(await acc.search(folder, q, { limit: 100 }))); } catch (err) { if (folder === 'INBOX') throw err; }
          if (found.length >= 400) break;
        }
        return found;
      } catch (err) {
        errors.push({ accountId: id, error: friendlyError(err) });
        return [];
      }
    }));
    const messages = lists.flat();
    const map = {};
    for (const m of messages) {
      map[m.id] = m;
      // remember what search found, so opening it works even when its folder (like All Mail) isn't loaded
      this.found.delete(m.id);
      this.found.set(m.id, m);
    }
    while (this.found.size > 3000) this.found.delete(this.found.keys().next().value);
    return { threads: groupThreads(messages), messages: map, errors };
  }

  /** Folders worth searching on an account with no All Mail folder, the likeliest first. */
  _searchFolders(acc) {
    const folders = acc.folders || [];
    const skip = new Set(['\\Trash', '\\Junk', '\\Drafts', '\\All']);
    const order = ['\\Inbox', '\\Sent', '\\Archive', '\\Flagged'];
    const rank = f => { const i = order.indexOf(f.specialUse); return i === -1 ? order.length : i; };
    const list = folders.filter(f => !skip.has(f.specialUse)).sort((a, b) => rank(a) - rank(b)).map(f => f.path);
    if (!list.includes('INBOX')) list.unshift('INBOX');
    return list.slice(0, 30);
  }

  // ---------- reading ----------

  async _parsed(id) {
    const hit = this.parsedCache.get(id);
    if (hit) return hit.parsed;
    const { accountId, path: folder, uid } = splitId(id);
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('Account not found.');
    const { parsed, labels } = await acc.fetchMessage(folder, uid);
    this.parsedCache.set(id, { parsed, labels, at: Date.now() });
    if (this.parsedCache.size > 60) {
      const oldest = [...this.parsedCache.entries()].sort((a, b) => a[1].at - b[1].at)[0][0];
      this.parsedCache.delete(oldest);
    }
    return parsed;
  }

  _bodyPrefix(accountId) { return crypto.createHash('sha256').update(String(accountId)).digest('hex').slice(0, 12) + '_'; }
  /** Saved bodies are named by account first, so removing an account can find and delete exactly its files. */
  _bodyFile(id, legacy = false) {
    const hash = crypto.createHash('sha256').update(id).digest('hex');
    if (legacy) return path.join(this.dataDir, 'bodies', hash + '.json');
    return path.join(this.dataDir, 'bodies', this._bodyPrefix(splitId(id).accountId) + hash + '.json');
  }

  async openMessage(id) {
    let parsed;
    try {
      parsed = await this._parsed(id);
    } catch (err) {
      try {
        let raw;
        try { raw = fs.readFileSync(this._bodyFile(id), 'utf8'); } catch { raw = fs.readFileSync(this._bodyFile(id, true), 'utf8'); }
        const cached = JSON.parse(raw);
        return { ...cached, offline: true };
      } catch { throw err; }
    }
    const summary = this._findSummary(id) || {};
    const attachments = (parsed.attachments || []).map((a, index) => ({
      index, filename: a.filename || `attachment-${index + 1}`, contentType: a.contentType, size: a.size || (a.content ? a.content.length : 0),
      inline: !!(a.cid && a.contentDisposition !== 'attachment' && /^image\//.test(a.contentType || ''))
    }));
    let body;
    if (parsed.html) body = sanitizeEmail(parsed.html, parsed.attachments || []);
    else body = { html: textToHtml(parsed.text || ''), remoteCount: 0 };
    const from = (parsed.from && parsed.from.value && parsed.from.value[0]) || summary.from || {};
    const list = v => (v && v.value ? v.value : []).map(a => ({ name: a.name || '', address: (a.address || '').toLowerCase() }));
    const settings = this.settings();
    if (settings.markReadOnOpen && summary.flags && !summary.flags.seen) this.setFlags([id], { seen: true }).catch(() => {});
    const refs = parsed.references ? (Array.isArray(parsed.references) ? parsed.references : [parsed.references]) : [];
    const invite = this._inviteFor(parsed, summary.accountId || splitId(id).accountId);
    // the invite card already shows the meeting and offers Add to calendar, so its calendar parts aren't listed as files
    const isCalendar = a => /^(text\/calendar|application\/ics)/i.test(a.contentType || '') || /\.ics$/i.test(a.filename || '');
    const out = {
      id,
      accountId: summary.accountId || splitId(id).accountId,
      subject: parsed.subject || summary.subject || '',
      from: { name: from.name || '', address: (from.address || '').toLowerCase() },
      to: list(parsed.to), cc: list(parsed.cc), bcc: list(parsed.bcc), replyTo: list(parsed.replyTo),
      date: parsed.date ? parsed.date.getTime() : summary.date,
      html: body.html,
      remoteCount: body.remoteCount,
      trustedSender: this._picturesAllowed((from.address || '').toLowerCase()),
      text: (parsed.text || '').slice(0, 20000),
      attachments: attachments.filter(a => !a.inline && !(invite && isCalendar(a))),
      messageId: parsed.messageId || summary.messageId || null,
      references: refs,
      flags: summary.flags || { seen: true },
      headers: (parsed.headerLines || []).map(l => l.line).join('\n'),
      unsubscribe: (() => { const u = unsubscribeInfo(parsed.headerLines); return u ? { oneClick: u.oneClick, mail: !!u.mailto, web: !!u.http } : null; })(),
      invite,
      important: isImportantHeader(parsed.headers) || !!summary.important,
      receiptTo: this._receiptAsked(id, parsed, from),
      labels: this._labelsFor(id)
    };
    try {
      fs.mkdirSync(path.dirname(this._bodyFile(id)), { recursive: true });
      fs.writeFileSync(this._bodyFile(id), JSON.stringify(out), { mode: 0o600 });
    } catch { /* cache is best-effort */ }
    return out;
  }

  /**
   * Read the newest messages ahead of time so they open instantly. Runs one at a time so it
   * never holds up what you're doing.
   */
  async prefetch(ids) {
    for (const id of (ids || []).slice(0, 8)) {
      if (this.parsedCache.has(id) || !this._findSummary(id)) continue;
      try { await this._parsed(id); } catch { /* it'll load when opened */ }
    }
    return true;
  }

  /** Every message in a conversation, oldest first. Gmail also pulls your own replies from All Mail. */
  async openThread(messageIds) {
    // a message we have no summary for still opens: its id says where it lives
    const summaries = messageIds.map(id => this._findSummary(id) || { id, ...splitId(id), date: 0 });
    let extra = [];
    const first = summaries[0];
    if (first && first.gmThreadId) {
      const acc = this.accounts.get(first.accountId);
      try {
        const all = await acc.gmailThread(first.gmThreadId);
        const have = new Set(summaries.map(s => s.messageId));
        extra = all.filter(m => !have.has(m.messageId));
        const c = this.cache.get(first.accountId);
        for (const m of extra) {
          c[m.path] = c[m.path] || { uidValidity: '', messages: {} };
          c[m.path].messages[m.uid] = m;
        }
      } catch { /* show what we have */ }
    }
    const all = [...summaries, ...extra].sort((a, b) => a.date - b.date);
    // Speed: only download bodies that will be expanded (newest + recent unread).
    // Older collapsed messages ride on their summary and load on click.
    const n = all.length;
    return Promise.all(all.map(async (s, i) => {
      const expanded = i === n - 1 || (!(s.flags && s.flags.seen) && i >= n - 3);
      if (!expanded) {
        return { id: s.id, accountId: s.accountId, subject: s.subject, from: s.from, to: s.to || [], cc: s.cc || [],
          date: s.date, flags: s.flags, text: s.preview || '', html: '', attachments: [], lazy: true };
      }
      try { return await this.openMessage(s.id); }
      catch (err) { return { id: s.id, error: friendlyError(err), subject: s.subject, from: s.from, date: s.date, to: s.to || [], cc: [], html: '', attachments: [] }; }
    }));
  }

  trustSender(address) {
    const s = this.settings();
    const a = String(address || '').toLowerCase();
    if (a && !s.trustedSenders.includes(a)) this.setSettings({ trustedSenders: [...s.trustedSenders, a] });
    return true;
  }

  /** The calendar part of an email, if it carries a meeting invite. */
  _calendarPart(parsed) {
    const list = parsed.attachments || [];
    const index = list.findIndex(a => /^(text\/calendar|application\/ics)/i.test(a.contentType || '') || /\.ics$/i.test(a.filename || ''));
    return index < 0 ? null : { index, text: list[index].content ? list[index].content.toString('utf8') : '' };
  }

  /** What the invite card shows: the meeting, and how this account has answered so far. */
  _inviteFor(parsed, accountId) {
    try {
      const part = this._calendarPart(parsed);
      if (!part) return null;
      const inv = ics.parseInvite(part.text);
      if (!inv) return null;
      const cfg = this.config.get('accounts').find(a => a.id === accountId) || {};
      const mine = [cfg.email, ...(cfg.aliases || [])].filter(Boolean).map(x => x.toLowerCase());
      const meAttendee = inv.attendees.find(a => mine.includes(a.address));
      const saved = (this.config.get('inviteReplies') || {})[inv.uid];
      const fromStatus = meAttendee && { ACCEPTED: 'yes', TENTATIVE: 'maybe', DECLINED: 'no' }[meAttendee.status];
      const isOrganizer = !!(inv.organizer && mine.includes(inv.organizer.address));
      return {
        method: inv.method, uid: inv.uid, summary: inv.summary, location: inv.location, description: inv.description,
        start: inv.start, end: inv.end, allDay: inv.allDay, recurring: inv.recurring, status: inv.status,
        organizer: inv.organizer, attendees: inv.attendees.slice(0, 50).map(a => ({ name: a.name, address: a.address, status: a.status })),
        answer: (saved && saved.sequence >= inv.sequence && saved.answer) || fromStatus || null,
        canAnswer: inv.method === 'REQUEST' && !!inv.organizer && !isOrganizer && inv.status !== 'CANCELLED',
        attachmentIndex: part.index
      };
    } catch { return null; }
  }

  /** Tells the organizer yes, maybe or no, the way calendar apps do, and remembers the answer. */
  async respondInvite(id, answer) {
    if (!ics.ANSWERS[answer]) throw new Error('Pick yes, maybe or no.');
    const parsed = await this._parsed(id);
    const part = this._calendarPart(parsed);
    const inv = part && ics.parseInvite(part.text);
    if (!inv) throw new Error('This email has no meeting invite.');
    if (!inv.organizer || !inv.organizer.address) throw new Error('This invite has no organizer to answer.');
    const accountId = (this._findSummary(id) || {}).accountId || splitId(id).accountId;
    const cfg = this.config.get('accounts').find(a => a.id === accountId);
    if (!cfg) throw new Error('Account not found.');
    const mine = [cfg.email, ...(cfg.aliases || [])].map(x => String(x).toLowerCase());
    const meAttendee = inv.attendees.find(a => mine.includes(a.address));
    const me = { name: (meAttendee && meAttendee.name) || cfg.name || '', address: meAttendee ? meAttendee.address : cfg.email };
    const word = { yes: 'Accepted', maybe: 'Tentative', no: 'Declined' }[answer];
    const said = { yes: 'accepted', maybe: 'tentatively accepted', no: 'declined' }[answer];
    const who = me.name || me.address;
    await this.send({
      accountId, fromAddress: me.address,
      to: [{ name: inv.organizer.name || '', address: inv.organizer.address }],
      subject: `${word}: ${inv.summary || parsed.subject || 'Meeting'}`,
      text: `${who} has ${said} this invitation.`,
      icalEvent: { method: 'REPLY', content: ics.buildReply(inv, me, answer) },
      inReplyTo: parsed.messageId || undefined,
      references: parsed.messageId ? [parsed.messageId] : undefined,
      noLearn: true
    });
    const replies = { ...(this.config.get('inviteReplies') || {}) };
    replies[inv.uid] = { answer, sequence: inv.sequence, at: Date.now() };
    // keep the newest few hundred answers
    const keys = Object.keys(replies);
    if (keys.length > 300) for (const k of keys.sort((a, b) => replies[a].at - replies[b].at).slice(0, keys.length - 300)) delete replies[k];
    this.config.set('inviteReplies', replies);
    return { ok: true, answer };
  }

  async attachment(id, index) {
    const parsed = await this._parsed(id);
    const a = (parsed.attachments || [])[index];
    if (!a) throw new Error('Attachment not found.');
    return { filename: a.filename || `attachment-${index + 1}`, contentType: a.contentType, content: a.content };
  }

  // ---------- actions ----------

  _byFolder(ids) {
    const groups = new Map();
    for (const id of ids) {
      const { accountId, path: folder, uid } = splitId(id);
      const k = `${accountId}|${folder}`;
      if (!groups.has(k)) groups.set(k, { accountId, folder, uids: [], ids: [] });
      groups.get(k).uids.push(uid);
      groups.get(k).ids.push(id);
    }
    return [...groups.values()];
  }

  async setFlags(ids, changes) {
    for (const g of this._byFolder(ids)) {
      await this.accounts.get(g.accountId).setFlags(g.folder, g.uids, changes);
      for (const id of g.ids) this._patchCached(id, m => { m.flags = { ...m.flags, ...changes }; });
    }
    this.emit('changed', {});
    return true;
  }

  async _moveTo(ids, use, { remember = false } = {}) {
    const moved = [];
    const back = [];
    for (const g of this._byFolder(ids)) {
      const acc = this.accounts.get(g.accountId);
      let dest = use.startsWith('\\') ? await acc.folderFor(use) : use;
      if (!dest && use === '\\Archive') dest = await acc.folderFor('\\All');
      if (!dest) throw new Error(use === '\\Archive' ? 'This account has no Archive folder.' : `This account has no ${use.slice(1)} folder.`);
      if (dest === g.folder) continue;
      const res = await acc.move(g.folder, g.uids, dest);
      for (const id of g.ids) { this._dropCached(id); moved.push(id); }
      // the server says where each message landed, which is what an undo needs to bring it back
      const map = res && res.uidMap;
      if (map && map.size) back.push({ accountId: g.accountId, from: dest, to: g.folder, uids: g.uids.map(u => map.get(u)).filter(Boolean) });
    }
    if (remember) {
      this._undoMoves = back.length ? { token: crypto.randomBytes(6).toString('hex'), back, at: Date.now() } : null;
    }
    this.emit('changed', {});
    return moved;
  }

  /** What the last archive, delete, junk or move can be undone with, if anything. */
  lastMoveToken() {
    const u = this._undoMoves;
    return u && Date.now() - u.at < 10 * 60 * 1000 ? u.token : null;
  }

  /** Puts the mail from the last archive, delete, junk or move back where it was. */
  async undoMove(token) {
    const u = this._undoMoves;
    if (!u || u.token !== token) throw new Error('That can no longer be undone.');
    this._undoMoves = null;
    for (const b of u.back) {
      const acc = this.accounts.get(b.accountId);
      if (acc && b.uids.length) await acc.move(b.from, b.uids, b.to);
      if (acc) this._syncFolder(b.accountId, b.to, 100).catch(() => {});
    }
    this.emit('changed', {});
    return true;
  }

  async deleteForever(ids) {
    for (const g of this._byFolder(ids)) {
      await this.accounts.get(g.accountId).deleteMessages(g.folder, g.uids);
      for (const id of g.ids) this._dropCached(id);
    }
    this.emit('changed', {});
    return true;
  }

  async emptyTrash() { return this.emptyBox('trash'); }

  /** Empty Trash or Junk in every account, for good. */
  async emptyBox(box) {
    const use = { trash: '\\Trash', junk: '\\Junk' }[box];
    if (!use) throw new Error('Only Trash and Junk can be emptied.');
    let count = 0;
    for (const [accountId, acc] of this.accounts) {
      const folder = await acc.folderFor(use).catch(() => null);
      if (folder) count += await this.emptyFolder(accountId, folder, { quiet: true });
    }
    this.emit('changed', {});
    return count;
  }

  /** Empty one account's Trash or Junk folder, for good. */
  async emptyFolder(accountId, folder, { quiet = false } = {}) {
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('Account not found.');
    if (!quiet) {
      const f = (acc.folders || (await acc.listFolders())).find(x => x.path === folder);
      if (!f || !['\\Trash', '\\Junk'].includes(f.specialUse)) throw new Error('Only Trash and Junk can be emptied.');
    }
    const n = await acc.emptyFolder(folder);
    for (const m of this._cachedFolder(accountId, folder)) this._dropCached(m.id);
    const c = this.cache.get(accountId) || {};
    if (c[folder]) { c[folder] = { ...c[folder], messages: {}, fetched: 0, total: 0, unseen: 0, complete: true }; this.cache.set(accountId, c); this._saveCache(accountId); }
    if (!quiet) this.emit('changed', {});
    return n;
  }

  reorderAccount(id, dir) {
    const list = [...this.config.get('accounts')];
    const i = list.findIndex(a => a.id === id);
    const j = i + (dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= list.length) return this.listAccounts();
    [list[i], list[j]] = [list[j], list[i]];
    this.config.set('accounts', list);
    this.config.flush();
    return this.listAccounts();
  }

  /** Copy (or move) messages into a folder of another account. */
  async copyToAccount(ids, targetAccountId, folderPath, move = false) {
    const target = this.accounts.get(targetAccountId);
    if (!target) throw new Error('That account is not set up.');
    for (const id of ids) {
      const { source } = await this.rawMessage(id);
      await target.append(folderPath, source, ['\\Seen']);
    }
    if (move) await this.deleteForever(ids);
    this.emit('changed', {});
    return true;
  }

  archive(ids) { return this._moveTo(ids, '\\Archive', { remember: true }).then(() => this.lastMoveToken()); }
  trash(ids) { return this._moveTo(ids, '\\Trash', { remember: true }).then(() => this.lastMoveToken()); }
  spam(ids) { return this._moveTo(ids, '\\Junk', { remember: true }).then(() => this.lastMoveToken()); }
  moveTo(ids, folder) { return this._moveTo(ids, folder, { remember: true }).then(() => this.lastMoveToken()); }

  snooze(ids, until) {
    const snoozed = this.config.get('snoozed');
    for (const id of ids) {
      const summary = this._findSummary(id);
      if (summary) snoozed[id] = { until: Number(until), summary };
    }
    this.config.set('snoozed', snoozed);
    this.config.flush();
    this.emit('changed', {});
    return true;
  }

  unsnooze(ids) {
    const snoozed = this.config.get('snoozed');
    for (const id of ids) delete snoozed[id];
    this.config.set('snoozed', snoozed);
    this.config.flush();
    this.emit('changed', {});
    return true;
  }

  async _wakeSnoozed() {
    const snoozed = this.config.get('snoozed');
    const due = Object.entries(snoozed).filter(([, s]) => s.until <= Date.now());
    if (!due.length) return;
    for (const [id] of due) delete snoozed[id];
    this.config.set('snoozed', snoozed);
    this.config.flush();
    try { await this.setFlags(due.map(([id]) => id), { seen: false }); } catch { /* the message may be gone */ }
    this.emit('snooze-woke', due.map(([, s]) => s.summary));
    this.emit('changed', {});
  }

  // ---------- sending ----------

  async send(draft) {
    const cfg = this.config.get('accounts').find(a => a.id === draft.accountId);
    if (!cfg) throw new Error('Choose an account to send from.');
    const clean = list => (list || []).filter(a => a && /^[^@\s]+@[^@\s]+$/.test(a.address));
    const to = clean(draft.to), cc = clean(draft.cc), bcc = clean(draft.bcc);
    if (!to.length && !cc.length && !bcc.length) throw new Error('Add at least one recipient.');
    const attachments = (draft.attachments || []).filter(a => a.path).map(a => ({ filename: a.filename, path: a.path }));
    // a file moved or deleted since it was attached is named, instead of a cryptic error from deep inside
    const missing = attachments.filter(a => !fs.existsSync(a.path)).map(a => a.filename || path.basename(a.path));
    if (missing.length) throw new Error(`${missing.join(', ')} ${missing.length === 1 ? 'was' : 'were'} moved or deleted since you attached ${missing.length === 1 ? 'it' : 'them'}. Attach ${missing.length === 1 ? 'it' : 'them'} again.`);
    for (const f of draft.forwardAttachments || []) {
      const a = await this.attachment(f.fromMessage, f.index);
      attachments.push({ filename: a.filename, content: a.content, contentType: a.contentType });
    }
    // forward as attachment: the whole email travels as a file the other person can open
    for (const f of draft.forwardMessages || []) {
      const { source, subject } = await this.rawMessage(f.id);
      attachments.push({ filename: f.filename || emlName(subject), content: source, contentType: 'message/rfc822' });
    }
    const auth = await this._auth(cfg);
    let trackId = null;
    let html = draft.html;
    if (draft.trackOpens && this.settings().trackingUrl) {
      trackId = crypto.randomBytes(12).toString('hex');
      html = addTrackingPixel(html, this.settings().trackingUrl, trackId);
    }
    let result;
    try {
      const fromAddress = [cfg.email, ...(cfg.aliases || [])].includes(draft.fromAddress) ? draft.fromAddress : cfg.email;
      result = await smtp.send(cfg, auth, {
        from: { name: cfg.name, address: fromAddress }, to, cc, bcc,
        subject: draft.subject, html, text: draft.text,
        inReplyTo: draft.inReplyTo, references: draft.references, attachments,
        icalEvent: draft.icalEvent,
        headers: sendHeaders(draft, fromAddress)
      });
    } catch (err) {
      const e = new Error(friendlyError(err));
      e.code = err && err.code; e.responseCode = err && err.responseCode;
      throw e;
    }
    // the server has the email now: whatever follows is bookkeeping, and a hiccup there must never
    // make the email look unsent (that is how a message gets sent twice)
    const info = result.info || {};
    const addr = a => String((a && a.address) || a || '').toLowerCase();
    const rejected = (info.rejected || []).map(addr).filter(Boolean);
    const accepted = (info.accepted || []).map(addr).filter(Boolean);
    try { await this._afterSend(cfg, draft, result, to, trackId); } catch { /* sent; the extras can be redone */ }
    return { ok: true, messageId: info.messageId, accepted, rejected };
  }

  async _afterSend(cfg, draft, result, to, trackId) {
    const { cc } = draft;
    const preset = PROVIDERS[cfg.provider];
    const acc = this.accounts.get(cfg.id);
    if (!(preset && preset.sentIsAutomatic)) {
      try {
        const sent = await acc.folderFor('\\Sent');
        if (sent) await acc.append(sent, result.raw, ['\\Seen']);
      } catch { /* sent fine; saving a copy failed */ }
    }
    if (draft.replyToId) this.setFlags([draft.replyToId], { answered: true }).catch(() => {});
    if (trackId) {
      const tracked = { ...(this.config.get('tracked') || {}) };
      tracked[trackId] = { subject: draft.subject || '', to: to.map(a => a.address), sentAt: Date.now(), opens: [] };
      this.config.set('tracked', tracked);
      this.config.flush();
    }
    if (draft.followUpDays) {
      const followUps = { ...(this.config.get('followUps') || {}) };
      const fid = crypto.randomBytes(6).toString('hex');
      followUps[fid] = {
        accountId: cfg.id, subject: draft.subject || '', messageId: result.info && result.info.messageId,
        to: to.map(a => a.address), sentAt: Date.now(), at: Date.now() + draft.followUpDays * 864e5
      };
      this.config.set('followUps', followUps);
      this.config.flush();
    }
    if (!draft.noLearn) this._learnContacts([{ to, cc: (cc || []).filter(a => a && a.address), from: null, date: Date.now() }]);
  }

  // ---------- drafts on the server ----------

  /** Save a draft into the account's Drafts folder (replacing the previous copy). */
  async saveServerDraft(draft, previousId) {
    const cfg = this.config.get('accounts').find(a => a.id === draft.accountId);
    if (!cfg) throw new Error('Choose an account first.');
    const acc = this.accounts.get(cfg.id);
    const draftsFolder = await acc.folderFor('\\Drafts');
    if (!draftsFolder) return null;
    // files carried over from an earlier copy of this draft are read before that copy is replaced
    const carried = [];
    for (const f of draft.forwardAttachments || []) {
      try { const a = await this.attachment(f.fromMessage, f.index); carried.push({ filename: a.filename, content: a.content, contentType: a.contentType }); }
      catch { /* that copy is gone; the file can be attached again */ }
    }
    const raw = await smtp.buildRaw({
      from: { name: cfg.name, address: [cfg.email, ...(cfg.aliases || [])].includes(draft.fromAddress) ? draft.fromAddress : cfg.email },
      to: draft.to, cc: draft.cc, bcc: draft.bcc,
      subject: draft.subject || '', text: draft.text, html: draft.html,
      inReplyTo: draft.inReplyTo || undefined,
      references: draft.references && draft.references.length ? draft.references : undefined,
      attachments: [...(draft.attachments || []).filter(a => a.path).map(a => ({ filename: a.filename, path: a.path })), ...carried],
      headers: { 'X-Mailer': 'Barid', 'X-Barid-Draft': '1' },
      keepBcc: true // a draft keeps its hidden copies; only a sent email drops the Bcc line
    });
    const res = await acc.append(draftsFolder, raw, ['\\Draft', '\\Seen']);
    if (previousId) this.deleteForever([previousId]).catch(() => {});
    this.emit('changed', {});
    return res && res.uid ? `${cfg.id}|${draftsFolder}|${res.uid}` : null;
  }

  /** Raw message source + headers, for export/print. */
  async rawMessage(id) {
    const { accountId, path: folder, uid } = splitId(id);
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('Account not found.');
    const { source, parsed } = await acc.fetchMessage(folder, uid);
    return { source, subject: parsed.subject || 'message' };
  }

  /** The email as it arrived, plus whether its sender passed the checks mail servers run (Show original). */
  async showOriginal(id) {
    const { source, subject } = await this.rawMessage(id);
    const text = source.toString('utf8');
    const head = text.split(/\r?\n\r?\n/)[0];
    return { subject, source: text.length > 2e6 ? text.slice(0, 2e6) + '\n\n[… cut, the email is too big to show whole]' : text, size: source.length, checks: authChecks(head) };
  }

  // ---------- read receipts ----------

  /** The address that asked to know when you read this email, if you haven't answered yet. */
  _receiptAsked(id, parsed, from) {
    if (this.settings().readReceipts === 'never') return null;
    const raw = parsed.headers && parsed.headers.get('disposition-notification-to');
    const asked = raw && raw.value && raw.value[0] ? raw.value[0].address : (typeof raw === 'string' ? (raw.match(/[^<\s]+@[^>\s]+/) || [])[0] : null);
    if (!asked) return null;
    const mine = this.config.get('accounts').flatMap(a => [a.email, ...(a.aliases || [])]).map(x => String(x).toLowerCase());
    if (mine.includes(String((from && from.address) || '').toLowerCase())) return null;
    const done = this.config.get('receipts') || {};
    if (done[parsed.messageId || id]) return null;
    return String(asked).toLowerCase();
  }

  /** Answer a read receipt: send = tell the sender you read it; otherwise just stop asking. */
  async answerReceipt(id, send) {
    const parsed = await this._parsed(id);
    const summary = this._findSummary(id) || {};
    const accountId = summary.accountId || splitId(id).accountId;
    const to = this._receiptAsked(id, parsed, parsed.from && parsed.from.value && parsed.from.value[0]);
    const done = { ...(this.config.get('receipts') || {}) };
    done[parsed.messageId || id] = { at: Date.now(), sent: !!(send && to) };
    const keys = Object.keys(done);
    if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete done[k];
    this.config.set('receipts', done);
    this.config.flush();
    if (!send || !to) return { sent: false };
    const cfg = this.config.get('accounts').find(a => a.id === accountId);
    const own = [cfg.email, ...(cfg.aliases || [])].map(x => x.toLowerCase());
    const toMe = [...((parsed.to && parsed.to.value) || []), ...((parsed.cc && parsed.cc.value) || [])].map(a => String(a.address || '').toLowerCase()).find(a => own.includes(a));
    const fromAddress = toMe || cfg.email;
    const when = new Date().toUTCString();
    const subject = parsed.subject || '';
    const text = `Your email\n\n  To: ${fromAddress}\n  Subject: ${subject}\n  Sent: ${parsed.date ? parsed.date.toUTCString() : ''}\n\nwas read on ${when}.\n`;
    const auth = await this._auth(cfg);
    await smtp.send(cfg, auth, {
      from: { name: cfg.name, address: fromAddress }, to: [{ name: '', address: to }],
      subject: `Read: ${subject}`, text,
      inReplyTo: parsed.messageId || undefined, references: parsed.messageId ? [parsed.messageId] : undefined,
      headers: { 'Auto-Submitted': 'auto-replied' }
    });
    return { sent: true, to };
  }

  // ---------- Gmail labels ----------

  _labelsFor(id) {
    const hit = this.parsedCache.get(id);
    if (!hit || !hit.labels) return null;
    return hit.labels.filter(l => !/^\\(Inbox|Sent|Draft|Important|Starred|Trash|Spam|All)$/i.test(l));
  }

  /** The labels you can put on an email in this account (its own folders), or null when it isn't Gmail. */
  async labelChoices(accountId) {
    const acc = this.accounts.get(accountId);
    if (!acc) return null;
    await acc.client();
    if (!acc.hasLabels()) return null;
    const folders = acc.folders || (await acc.listFolders());
    return folders.filter(f => !f.specialUse && f.path !== 'INBOX' && !/^\[Gmail\]$|^\[Google Mail\]$/i.test(f.path)).map(f => f.path);
  }

  /** Put labels on (or take them off) emails, leaving them where they are. */
  async setLabels(ids, add = [], remove = []) {
    for (const g of this._byFolder(ids)) {
      await this.accounts.get(g.accountId).setLabels(g.folder, g.uids, add, remove);
      for (const id of g.ids) {
        const hit = this.parsedCache.get(id);
        if (hit && hit.labels) hit.labels = [...new Set([...hit.labels.filter(l => !remove.includes(l)), ...add])];
      }
    }
    this.emit('changed', {});
    return true;
  }

  // ---------- contacts ----------

  /** Everyone in your address book, most-written first. Your own entries come first and never drop off. */
  listContacts(query = '') {
    const q = String(query || '').toLowerCase().trim();
    const out = [];
    for (const [address, c] of Object.entries(this.config.get('contacts') || {})) {
      if (c.hidden) continue;
      const hay = [address, c.name, c.company, c.phone].join(' ').toLowerCase();
      if (q && !hay.includes(q)) continue;
      out.push({ address, name: c.name || '', company: c.company || '', phone: c.phone || '', note: c.note || '', saved: !!c.saved, wrote: !!c.wrote, count: c.count || 0, last: c.last || 0 });
    }
    return out.sort((a, b) => (b.saved - a.saved) || (b.wrote - a.wrote) || (b.count - a.count) || (b.last - a.last)).slice(0, 1000);
  }

  /** Add or edit a contact. Changing the address moves the contact. */
  saveContact(input, oldAddress) {
    const address = String((input && input.address) || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) throw new Error('Enter a valid email address.');
    const contacts = { ...(this.config.get('contacts') || {}) };
    const prev = contacts[oldAddress ? String(oldAddress).toLowerCase() : address] || contacts[address] || { count: 0 };
    if (oldAddress && String(oldAddress).toLowerCase() !== address) delete contacts[String(oldAddress).toLowerCase()];
    const clip = (v, n) => String(v || '').trim().slice(0, n);
    contacts[address] = { ...prev, name: clip(input.name, 120), company: clip(input.company, 120), phone: clip(input.phone, 40), note: clip(input.note, 1000), saved: true, ownName: true };
    delete contacts[address].hidden;
    this.config.set('contacts', contacts);
    this.config.flush();
    return this.listContacts().find(c => c.address === address);
  }

  /** Remove a contact. Barid won't add them back by itself. */
  deleteContact(address) {
    const a = String(address || '').toLowerCase();
    const contacts = { ...(this.config.get('contacts') || {}) };
    contacts[a] = { hidden: true };
    this.config.set('contacts', contacts);
    this.config.flush();
    return true;
  }

  // ---------- unsubscribe ----------

  /**
   * Stop a newsletter. One-click senders are told directly; senders that take an email get one
   * from your account; the rest open their page in the browser.
   */
  async unsubscribe(id) {
    const parsed = await this._parsed(id);
    const info = unsubscribeInfo(parsed.headerLines);
    if (!info) throw new Error('This email has no unsubscribe link.');
    const sender = String(((parsed.from && parsed.from.value && parsed.from.value[0]) || {}).address || ((this._findSummary(id) || {}).from || {}).address || '').toLowerCase();
    const remember = how => {
      if (sender) this.setSettings({ unsubscribed: { ...(this.settings().unsubscribed || {}), [sender]: { at: Date.now(), how } } });
      return { done: how };
    };
    if (info.oneClick) {
      const res = await fetch(info.http, {
        method: 'POST', redirect: 'follow', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click'
      }).catch(() => null);
      if (res && res.ok) return remember('one-click');
    }
    if (info.mailto) {
      const m = parseMailto(info.mailto);
      if (/^[^@\s]+@[^@\s]+$/.test(m.address)) {
        const { accountId } = splitId(id);
        await this.send({ accountId, to: [{ address: m.address }], subject: m.subject, text: m.body, html: `<p>${m.body.replace(/[<>&]/g, '')}</p>`, noLearn: true });
        return remember('email');
      }
    }
    if (info.http) { await this.openExternal(info.http); return remember('browser'); }
    throw new Error('The sender did not accept the request. Try the link at the bottom of the email.');
  }

  // ---------- subscriptions ----------

  /** Every newsletter and mailing list in the mail Barid has, one line per sender. */
  subscriptions() {
    const all = [];
    for (const accountId of this.accounts.keys()) {
      const c = this.cache.get(accountId) || {};
      for (const folder of Object.keys(c)) for (const m of Object.values((c[folder] && c[folder].messages) || {})) all.push(m);
    }
    const s = this.settings();
    return listSubscriptions(all, {
      mine: this.config.get('accounts').map(a => a.email),
      unsubscribed: s.unsubscribed || {}, blocked: s.blockedSenders || [], rules: s.rules || []
    });
  }

  /**
   * Filter one sender from now on, and tidy what is already in the inbox:
   * 'folder' moves their mail to a Newsletters folder (made if missing), 'archive', 'read' or 'trash'.
   * 'none' stops filtering them. Returns how many emails moved and the rules made.
   */
  async filterSender(address, action, { accountIds, folderName = 'Newsletters' } = {}) {
    const a = String(address || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(a)) throw new Error('That is not an email address.');
    const keep = (this.settings().rules || []).filter(r => !(r.field === 'from' && String(r.contains || '').trim().toLowerCase() === a));
    if (action === 'none') { this.setSettings({ rules: keep }); return { moved: 0, rules: [] }; }
    if (!['folder', 'archive', 'read', 'trash'].includes(action)) throw new Error('Choose what to do with their email.');
    const ids = (accountIds && accountIds.length ? accountIds : [...this.accounts.keys()]).filter(id => this.accounts.has(id));
    const made = [];
    for (const accountId of ids) {
      let folder = '';
      if (action === 'folder') {
        const named = list => (list || []).find(f => String(f.name || '').toLowerCase() === folderName.toLowerCase() || String(f.path || '').toLowerCase() === folderName.toLowerCase());
        const found = named(await this.folders(accountId).catch(() => [])) || named(await this.createFolder(accountId, folderName));
        folder = found ? found.path : folderName;
      }
      made.push(rules.clean({ field: 'from', contains: a, action: action === 'folder' ? 'move' : action, folder, accountId, enabled: true }));
    }
    this.setSettings({ rules: [...keep, ...made] });
    let moved = 0;
    let firstError = null;
    for (const r of made) {
      try { moved += await this.runRuleNow(r); } catch (err) { firstError = firstError || err; continue; }
      // read the folder the mail went to, so the sender stays on the Subscriptions page
      const acc = this.accounts.get(r.accountId);
      const dest = r.action === 'move' ? r.folder
        : r.action === 'archive' ? (await acc.folderFor('\\Archive').catch(() => null)) || (await acc.folderFor('\\All').catch(() => null))
          : r.action === 'trash' ? await acc.folderFor('\\Trash').catch(() => null) : null;
      if (dest) await this._syncFolder(r.accountId, dest, 200, { previews: false }).catch(() => {});
    }
    // the rule is saved either way; say so if the mail already there could not be moved
    if (firstError && !moved) throw new Error(`New email will be filtered, but the email already there could not be moved: ${friendlyError(firstError)}`);
    return { moved, rules: made };
  }

  // ---------- send later ----------

  _outbox() { return this.config.get('outbox') || {}; }

  listScheduled() {
    return Object.values(this._outbox()).sort((a, b) => a.at - b.at).map(o => ({
      id: o.id, at: o.at, accountId: o.draft.accountId, to: o.draft.to || [], cc: o.draft.cc || [], subject: o.draft.subject || '', error: o.error || null,
      stopped: !!o.stopped, retryAt: o.retryAt || 0, sending: this._outboxBusy.has(o.id), offline: !!o.offline,
      accountGone: !this.config.get('accounts').some(a => a.id === o.draft.accountId)
    }));
  }

  scheduleSend(draft, at) {
    const when = Number(at);
    if (!Number.isFinite(when) || when < Date.now() - 60e3 || when > Date.now() + 366 * 864e5) throw new Error('Pick a time in the future.');
    if (!this.config.get('accounts').some(a => a.id === draft.accountId)) throw new Error('Choose an account to send from.');
    const id = crypto.randomBytes(6).toString('hex');
    // attached files are copied now, so moving or editing the original before the send time changes nothing
    const dir = path.join(this.dataDir, 'outbox-files', id);
    const files = [];
    for (const a of draft.attachments || []) {
      if (!a || !a.path) { files.push(a); continue; }
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const copy = path.join(dir, `${files.length}-${path.basename(a.path)}`);
        fs.copyFileSync(a.path, copy);
        files.push({ ...a, path: copy });
      } catch { throw new Error(`Barid couldn't read ${a.filename || path.basename(a.path)} to keep it for later. Attach it again.`); }
    }
    draft = { ...draft, attachments: files };
    const outbox = { ...this._outbox(), [id]: { id, at: when, draft, created: Date.now() } };
    this.config.set('outbox', outbox);
    this.config.flush();
    this.emit('outbox', this.listScheduled());
    this._armOutbox();
    return { id, at: when };
  }

  /** Keep a message that could not go out (offline) and retry it until it does. */
  queueSend(draft) {
    return this.scheduleSend(draft, Date.now());
  }

  /** Take a scheduled message back; returns it so it can be edited. */
  /** Copied attachment folders that no scheduled email or saved draft points to any more. */
  _tidyOutboxFiles() {
    const root = path.join(this.dataDir, 'outbox-files');
    let dirs = [];
    try { dirs = fs.readdirSync(root); } catch { return; }
    const used = new Set(Object.keys(this._outbox()));
    const drafts = [...Object.values(this.settings().composeDrafts || {}), this.settings().composeDraft].filter(Boolean);
    for (const d of drafts) for (const a of d.attachments || []) {
      const rel = path.relative(root, String(a.path || ''));
      if (rel && !rel.startsWith('..')) used.add(rel.split(path.sep)[0]);
    }
    for (const d of dirs) if (!used.has(d)) { try { fs.rmSync(path.join(root, d), { recursive: true, force: true }); } catch { /* ignore */ } }
  }

  cancelScheduled(id, { keepFiles = true } = {}) {
    const outbox = { ...this._outbox() };
    const item = outbox[id];
    if (!item || this._outboxBusy.has(id)) return null;
    delete outbox[id];
    // Edit keeps the copied files for the draft; Cancel for good removes them
    if (!keepFiles) { try { fs.rmSync(path.join(this.dataDir, 'outbox-files', id), { recursive: true, force: true }); } catch { /* ignore */ } }
    this.config.set('outbox', outbox);
    this.config.flush();
    this.emit('outbox', this.listScheduled());
    return item.draft;
  }

  /**
   * Send one scheduled email right away and say what really happened:
   * sent, sending already, failed (with why), waiting for a connection, or set to retry.
   */
  async sendScheduledNow(id) {
    const outbox = { ...this._outbox() };
    const o = outbox[id];
    if (!o) return { state: 'gone' };
    if (this._outboxBusy.has(id)) return { state: 'sending' };
    if (!this.config.get('accounts').some(a => a.id === o.draft.accountId)) {
      // nothing can go out until it has an account again: say so and keep the reason on the email
      throw new Error('The account this was sending from was removed. Choose Edit to send it from another account.');
    }
    outbox[id] = { ...o, at: Date.now(), error: null, retryAt: 0, attempts: 0, stopped: false, offline: false };
    this.config.set('outbox', outbox);
    this.config.flush();
    await this._runOutbox();
    const after = this._outbox()[id];
    // gone from the list: sent by this run, or cancelled while it waited its turn
    if (!after) return { state: this._outboxDone.get(id) === 'sent' ? 'sent' : 'gone' };
    if (after.offline) return { state: 'waiting', error: after.error };
    if (after.stopped) return { state: 'failed', error: after.error };
    if (after.error) return { state: 'retry', error: after.error, retryAt: after.retryAt };
    return { state: 'sending' };
  }

  _armOutbox() {
    clearTimeout(this._outboxTimer);
    const next = Math.min(...Object.values(this._outbox()).filter(o => !o.stopped).map(o => Math.max(o.at, o.retryAt || 0)));
    if (!Number.isFinite(next)) return;
    this._outboxTimer = setTimeout(() => this._runOutbox().catch(() => {}), Math.max(0, Math.min(next - Date.now(), 30 * 1000)));
    if (this._outboxTimer.unref) this._outboxTimer.unref();
  }

  /** Only one runner at a time; a call while it runs makes it look again when done, instead of starting a second. */
  _runOutbox() {
    if (this._outboxRun) { this._outboxAgain = true; return this._outboxRun; }
    this._outboxRun = (async () => {
      try {
        do { this._outboxAgain = false; await this._runOutboxOnce(); } while (this._outboxAgain);
      } finally { this._outboxRun = null; this._armOutbox(); }
    })();
    return this._outboxRun;
  }

  async _runOutboxOnce() {
    const isDue = o => o.at <= Date.now() && (!o.retryAt || o.retryAt <= Date.now()) && !this._outboxBusy.has(o.id) && !o.stopped;
    const ids = Object.values(this._outbox()).filter(isDue).map(o => o.id);
    for (const id of ids) {
      // read it again right before it goes: it may have been cancelled or edited while an earlier one was sending
      const o = this._outbox()[id];
      if (!o || !isDue(o)) continue;
      this._outboxBusy.add(o.id);
      let sent = null;
      try {
        if (!this.config.get('accounts').some(a => a.id === o.draft.accountId)) {
          // the account is gone: stop for good instead of retrying every hour
          const outbox = { ...this._outbox() };
          if (outbox[o.id]) outbox[o.id] = { ...outbox[o.id], error: 'The account this was sending from was removed.', stopped: true, retryAt: 0 };
          this.config.set('outbox', outbox);
          continue;
        }
        sent = await this.send(o.draft);
        const outbox = { ...this._outbox() };
        delete outbox[o.id];
        try { this.config.set('outbox', outbox); } catch { /* sent; the list is fixed on the next save */ }
        try { fs.rmSync(path.join(this.dataDir, 'outbox-files', o.id), { recursive: true, force: true }); } catch { /* ignore */ }
        this._outboxDone.set(o.id, 'sent');
        this.emit('scheduled-sent', { id: o.id, to: o.draft.to || [], subject: o.draft.subject || '', rejected: sent.rejected || [] });
      } catch (err) {
        if (sent) continue; // the server took it; never send it again

        const outbox = { ...this._outbox() };
        const attempts = (o.attempts || 0) + 1;
        const offline = isOfflineError(err);
        // no connection: try again soon and say it's waiting; a real refusal backs off and says it failed
        const backoff = offline ? 60 * 1000 : [1, 5, 15, 30, 60][Math.min(attempts - 1, 4)] * 60 * 1000;
        if (outbox[o.id]) outbox[o.id] = { ...outbox[o.id], error: err.message || String(err), attempts, offline, retryAt: Date.now() + backoff };
        this.config.set('outbox', outbox);
        this.emit('scheduled-failed', { id: o.id, subject: o.draft.subject || '', error: err.message || String(err) });
      } finally {
        this._outboxBusy.delete(o.id);
        try { this.config.flush(); } catch { /* ignore */ }
        this.emit('outbox', this.listScheduled());
      }
    }
  }

  /** Remind about sent mail nobody answered. One check at a time; new reminders added meanwhile are kept. */
  async _checkFollowUps() {
    if (this._followUpRun) return this._followUpRun;
    this._followUpRun = (async () => {
      const due = Object.entries(this.config.get('followUps') || {}).filter(([, f]) => f.at <= Date.now());
      for (const [fid, f] of due) {
        let replied = null; // true, false, or null when Barid couldn't look
        try {
          const found = await this.search(f.subject.replace(/^(re|fwd?)\s*:\s*/i, ''), f.accountId);
          replied = Object.values(found.messages).some(m => isReplyTo(m, f));
        } catch { replied = null; }
        // read the list again before changing it, so a reminder set while this ran is never lost
        const now = { ...(this.config.get('followUps') || {}) };
        if (!now[fid]) continue;
        if (replied === null) {
          // offline or the server didn't answer: keep it and look again in a while, never claim "no reply"
          now[fid] = { ...now[fid], at: Date.now() + 15 * 60e3, tries: (now[fid].tries || 0) + 1 };
        } else {
          delete now[fid];
          if (!replied) this.emit('follow-up', f);
        }
        this.config.set('followUps', now);
        this.config.flush();
      }
    })().finally(() => { this._followUpRun = null; });
    return this._followUpRun;
  }

  exportBackup() {
    return {
      app: 'Barid', version: 1, exportedAt: new Date().toISOString(),
      settings: { ...this.settings(), composeDraft: null, composeDrafts: {}, trackingKey: '' },
      accounts: this.config.get('accounts').map(({ id, ...rest }) => rest)
    };
  }

  importBackup(data) {
    if (!data || data.app !== 'Barid' || !data.settings) throw new Error('That is not a Barid backup file.');
    // the draft being written and the tracking key belong to this Mac; a backup never replaces them
    const { oauth, composeDraft, composeDrafts, trackingKey, ...rest } = data.settings;
    this.setSettings(rest);
    return { settings: true, accounts: (data.accounts || []).length };
  }

  listTracked() {
    return Object.entries(this.config.get('tracked') || {})
      .map(([id, t]) => ({ id, ...t }))
      .sort((a, b) => b.sentAt - a.sentAt)
      .slice(0, 100);
  }

  async testTracking() {
    const base = String(this.settings().trackingUrl || '').replace(/\/$/, '');
    if (!base) throw new Error('Paste your tracking server URL first.');
    const res = await fetch(base + '/health');
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.app !== 'barid-tracking') throw new Error('That URL did not answer like a Barid tracking server.');
    const probe = await fetch(base + '/opens/probeprobe', { headers: { 'x-barid-key': this.settings().trackingKey || '' } });
    if (probe.status === 401) throw new Error('Server is up, but the key does not match TRACKING_KEY.');
    return true;
  }

  async _pollTracked() {
    const base = String(this.settings().trackingUrl || '').replace(/\/$/, '');
    if (!base) return;
    const tracked = { ...(this.config.get('tracked') || {}) };
    const active = Object.entries(tracked).filter(([, t]) => Date.now() - t.sentAt < 30 * 864e5);
    if (!active.length) return;
    let changed = false;
    for (const [id, t] of active) {
      try {
        const res = await fetch(`${base}/opens/${id}`, { headers: { 'x-barid-key': this.settings().trackingKey || '' } });
        if (!res.ok) continue;
        const data = await res.json();
        const opens = data.opens || [];
        if (opens.length > (t.opens || []).length) {
          const fresh = opens.slice((t.opens || []).length);
          tracked[id] = { ...t, opens };
          changed = true;
          this.emit('tracked-open', { id, subject: t.subject, to: t.to, count: opens.length, at: fresh[fresh.length - 1].at });
        }
      } catch { /* offline; try again next tick */ }
    }
    if (changed) { this.config.set('tracked', tracked); this.config.flush(); }
  }

  async close() {
    clearInterval(this._snoozeTimer);
    clearInterval(this._folderTimer);
    this._flushCaches();
    clearTimeout(this._outboxTimer);
    this.config.flush();
    await Promise.all([...this.accounts.values()].map(a => a.close()));
  }
}

/**
 * Whether a message answers one you sent: its In-Reply-To or References name your email, or failing
 * those headers, it came later from someone you wrote to.
 */
function isReplyTo(m, f) {
  if (!m || !(m.date > f.sentAt)) return false;
  const id = String(f.messageId || '').replace(/[<>]/g, '').toLowerCase();
  const refs = [m.inReplyTo, ...(m.references || [])].filter(Boolean).map(x => String(x).replace(/[<>]/g, '').toLowerCase());
  if (id && refs.includes(id)) return true;
  if (id && refs.length) return false; // it answers some other email in the thread
  return (f.to || []).includes(((m.from || {}).address || '').toLowerCase());
}

/** A send that failed only because there is no connection right now. */
function isOfflineError(err) {
  // a mail server that answered with a refusal (4xx/5xx) is not a missing connection
  if (err && Number(err.responseCode) >= 400) return false;
  const m = String((err && (err.code || '')) + ' ' + ((err && err.message) || err || ''));
  return /ENOTFOUND|EAI_AGAIN|ENETUNREACH|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|offline|internet|did not answer|find that mail server|network/i.test(m);
}

module.exports = { MailService, friendlyError, splitId, DEFAULT_SETTINGS, muteKey, addTrackingPixel, viewSignature, sendHeaders, authChecks, emlName, isReplyTo };
