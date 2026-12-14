'use strict';

// A fake mail service with sample data, used by `npm run demo` and the screenshot script.
// It never connects to any server.

const { EventEmitter } = require('events');
const { groupThreads } = require('./threads');
const { sanitizeEmail, textToHtml } = require('./sanitize');
const { DEFAULT_SETTINGS } = require('./service');

const H = 3600 * 1000;

function build(now) {
  const accounts = [
    { id: 'p', email: 'you@gmail.com', name: 'You', label: 'Personal', color: '#E8703A', provider: 'gmail', authType: 'password', signature: '', status: { state: 'online' } },
    { id: 'w', email: 'you@company.ae', name: 'You', label: 'Work', color: '#3B82F6', provider: 'office365', authType: 'oauth', signature: '', status: { state: 'online' } },
    { id: 's', email: 'hello@yourstore.sa', name: 'Your Store', label: 'Store', color: '#10B981', provider: 'zoho', authType: 'password', signature: '', status: { state: 'online' } }
  ];
  let uid = 100;
  const msgs = [];
  const add = (accountId, hoursAgo, from, subject, preview, body, extra = {}) => {
    uid += 1;
    const id = `${accountId}|INBOX|${uid}`;
    msgs.push({
      id, accountId, path: extra.path || 'INBOX', uid, gmThreadId: extra.thread || null, messageId: `m${uid}@demo`,
      inReplyTo: extra.reply || null, references: extra.reply ? [extra.reply] : [], subject, from, to: [{ name: 'You', address: accounts.find(a => a.id === accountId).email }], cc: [],
      date: now - hoursAgo * H, flags: { seen: !!extra.seen, flagged: !!extra.flagged, answered: false, draft: false },
      hasAttachments: !!extra.attach, size: 2000, preview, _body: body, _attach: extra.attach || []
    });
    return `m${uid}@demo`;
  };
  add('w', 0.3, { name: 'Sara Haddad', address: 'sara@client.ae' }, 'Q1 renewal — revised quote', 'Thanks for the call this morning. Could you send the revised quote with the 24-month term before Thursday?',
    '<p>Hi,</p><p>Thanks for the call this morning. Could you send the revised quote with the <b>24-month term</b> before Thursday? Our finance team meets on Friday and I would like to include it.</p><p>Also, please confirm whether the fibre upgrade is included in the monthly price.</p><p>Best regards,<br>Sara Haddad<br>Procurement Lead</p>',
    { flagged: true, attach: [{ filename: 'Current-contract.pdf', contentType: 'application/pdf', size: 248311 }] });
  add('p', 0.9, { name: 'محمد علي', address: 'mohamed@gmail.com' }, 'ميعاد الجمعة', 'إزيك يا أحمد، لسه متفقين على الجمعة الساعة ٨؟ هبعتلك اللوكيشن قبلها بساعة.',
    '<div dir="rtl" style="font-size:15px">إزيك يا أحمد،<br><br>لسه متفقين على الجمعة الساعة ٨؟ هبعتلك اللوكيشن قبلها بساعة.<br><br>محمد</div>');
  const r1 = add('s', 1.6, { name: 'Salla', address: 'no-reply@salla.sa' }, 'New order #48213 — 2 items', 'You have a new order from Riyadh. Total: 289 SAR. Prepare it for shipping today to keep your on-time rate.',
    '<table width="100%" style="background:#f6f7f9;padding:24px;font-family:-apple-system,Segoe UI,sans-serif"><tr><td><table width="520" align="center" style="background:#fff;border-radius:12px;padding:28px"><tr><td><h2 style="margin:0 0 8px">New order #48213</h2><p style="color:#555">You have a new order from Riyadh.</p><table width="100%" style="border-top:1px solid #eee;margin-top:12px"><tr><td style="padding:10px 0">Wireless earbuds × 1</td><td align="right">199 SAR</td></tr><tr><td style="padding:10px 0">Charging case × 1</td><td align="right">90 SAR</td></tr><tr><td style="padding:10px 0;border-top:1px solid #eee"><b>Total</b></td><td align="right" style="border-top:1px solid #eee"><b>289 SAR</b></td></tr></table><p><a href="https://example.com" style="display:inline-block;background:#111;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">View order</a></p></td></tr></table></td></tr></table>');
  add('w', 2.5, { name: 'Omar Khalid', address: 'omar@company.ae' }, 'Team meeting moved to 3 PM', 'Heads up: today\'s pipeline review moved to 3 PM in room 4. Bring the top 5 renewals for Q1.',
    '<p>Hi all,</p><p>Today\'s pipeline review moved to <b>3 PM</b> in room 4. Bring the top 5 renewals for Q1.</p><p>Omar</p>', { seen: true });
  const t = add('p', 5, { name: 'Lina Mostafa', address: 'lina@studio.co' }, 'Logo drafts for the store', 'Here are three directions for the new logo. I like the second one most, but tell me what you think.',
    '<p>Hey!</p><p>Here are three directions for the new logo. I like the second one most, but tell me what you think.</p><p>Lina</p>',
    { thread: 'g1', seen: true, attach: [{ filename: 'logo-drafts.zip', contentType: 'application/zip', size: 4812000 }] });
  add('p', 3.2, { name: 'You', address: 'you@gmail.com' }, 'Re: Logo drafts for the store', 'Love the second one. Can we try it with a darker green?',
    '<p>Love the second one. Can we try it with a darker green?</p>', { thread: 'g1', seen: true, reply: t });
  add('p', 2.9, { name: 'Lina Mostafa', address: 'lina@studio.co' }, 'Re: Logo drafts for the store', 'Sure, darker green version attached. I also tightened the spacing a bit.',
    '<p>Sure, darker green version attached. I also tightened the spacing a bit.</p>', { thread: 'g1', reply: t, attach: [{ filename: 'logo-v2-green.png', contentType: 'image/png', size: 182000 }] });
  add('s', 7, { name: 'Zoho Mail', address: 'support@zoho.com' }, 'Your mailbox is 80% full', 'Your store mailbox is using 4 GB of 5 GB. Delete old mail or upgrade to keep receiving email.',
    '<p>Your store mailbox is using 4 GB of 5 GB. Delete old mail or upgrade to keep receiving email.</p>', { seen: true });
  add('w', 22, { name: 'HR Team', address: 'hr@company.ae' }, 'Holiday schedule for December', 'The office will be closed on 2 and 3 December. Please plan customer visits around these dates.',
    '<p>The office will be closed on 2 and 3 December. Please plan customer visits around these dates.</p>', { seen: true });
  add('p', 26, { name: 'Emirates', address: 'do-not-reply@emirates.example' }, 'Your trip to Cairo: check-in opens soon', 'Online check-in opens 48 hours before departure. Choose your seat and add baggage before you go.',
    '<p>Online check-in opens 48 hours before departure.</p><p><img src="https://example.com/banner.png" width="500" alt="Emirates banner"></p>', { seen: true });
  add('s', 30, { name: 'Ahmad Al-Qahtani', address: 'ahmad.q@mail.sa' }, 'استفسار عن الشحن', 'السلام عليكم، كم يوم ياخذ الشحن للدمام؟ وهل فيه دفع عند الاستلام؟',
    '<div dir="rtl">السلام عليكم،<br>كم يوم ياخذ الشحن للدمام؟ وهل فيه دفع عند الاستلام؟<br>شكراً</div>');
  add('w', 50, { name: 'LinkedIn', address: 'messages-noreply@linkedin.example' }, 'You appeared in 34 searches this week', 'See who is looking at your profile and how you compare with others in Telecom sales.',
    '<p>You appeared in 34 searches this week.</p>', { seen: true });
  return { accounts, msgs };
}

class DemoService extends EventEmitter {
  constructor() {
    super();
    const { accounts, msgs } = build(Date.now());
    this.accountsList = accounts;
    this.msgs = msgs;
    this.settingsData = { ...DEFAULT_SETTINGS };
    this.snoozed = {};
    this.settingsData.vip = ['sara@client.ae'];
    this.outbox = {};
  }
  listAccounts() { return this.accountsList; }
  guessSettings() { return { provider: 'gmail', name: 'Gmail', imap: { host: 'imap.gmail.com', port: 993, secure: true }, smtp: { host: 'smtp.gmail.com', port: 465, secure: true }, auth: ['oauth-google', 'password'], help: 'Use a Google app password (needs 2-Step Verification), or Sign in with Google.', appPasswordUrl: 'https://myaccount.google.com/apppasswords', oauthReady: { google: true, microsoft: true } }; }
  async addAccount() { throw new Error('Demo mode: accounts can\'t be added.'); }
  async updateAccount(id, patch) { const a = this.accountsList.find(x => x.id === id); Object.assign(a, patch); return a; }
  async removeAccount() { return true; }
  async oauthSignIn() { throw new Error('Demo mode.'); }
  async startWatching() {}
  async reconnect() { return true; }
  async runRuleNow(rule) {
    const rules = require('./rules');
    const r = rules.clean({ ...rule, enabled: true });
    let n = 0;
    for (const acc of this.accountsList) {
      const inbox = this.msgs.filter(m => m.accountId === acc.id && m.path === 'INBOX');
      const p = rules.plan([r], inbox, acc.id);
      if (p.read.length) await this.setFlags(p.read, { seen: true });
      if (p.star.length) await this.setFlags(p.star, { flagged: true });
      for (const ids of p.moves.values()) await this._remove(ids);
      n += p.read.length + p.star.length + [...p.moves.values()].reduce((a, ids) => a + ids.length, 0);
    }
    return n;
  }
  settings() { return this.settingsData; }
  setSettings(p) { this.settingsData = { ...this.settingsData, ...p }; this.emit('settings', this.settingsData); return this.settingsData; }
  suggestContacts(q) { return [{ name: 'Sara Haddad', address: 'sara@client.ae' }, { name: 'Lina Mostafa', address: 'lina@studio.co' }].filter(c => (c.name + c.address).toLowerCase().includes(String(q).toLowerCase())); }
  async folders(accountId) {
    const base = [['INBOX', 'Inbox', '\\Inbox', 3], ['Archive', 'Archive', '\\Archive', 0], ['Sent', 'Sent', '\\Sent', 0], ['Drafts', 'Drafts', '\\Drafts', 0], ['Junk', 'Junk', '\\Junk', 0], ['Trash', 'Trash', '\\Trash', 0], ['Clients', 'Clients', null, 2], ['Receipts', 'Receipts', null, 0]];
    return base.map(([p, name, specialUse, unseen]) => ({ path: p, name, specialUse, unseen: accountId === 'w' || p !== 'Clients' ? unseen : 0, total: 10, depth: 0 }));
  }
  _strip(m) { const { _body, _attach, ...rest } = m; return rest; }
  setActiveView() { /* the demo has no server to watch */ }
  undoMove() { throw new Error('The demo can\u2019t undo that.'); }
  reauthAccount() { return true; }
  approveSender() { return true; }
  setGatekeeper() { return true; }
  createFolder() { return true; }
  renameFolder() { return true; }
  deleteFolder() { return true; }
  async refreshAllFolders() { return 0; }

  async loadView(view) {
    let list = this.msgs.filter(m => !this.snoozed[m.id]);
    if (view.kind === 'folder') list = list.filter(m => m.accountId === view.accountId && (view.path === 'INBOX' || m.path === view.path));
    else if (view.box === 'flagged') list = list.filter(m => m.flags.flagged);
    else if (view.box === 'unread') list = list.filter(m => !m.flags.seen);
    else if (view.box === 'snoozed') list = this.msgs.filter(m => this.snoozed[m.id]).map(m => ({ ...m, snoozedUntil: this.snoozed[m.id] }));
    else if (view.box === 'sent') list = list.filter(m => m.from.address.startsWith('you@'));
    else if (view.box === 'vip') list = list.filter(m => (this.settingsData.vip || []).includes(m.from.address));
    else if (view.box === 'attachments') list = list.filter(m => m.hasAttachments);
    else if (['drafts', 'trash', 'archive'].includes(view.box)) list = list.filter(m => m.path === view.box[0].toUpperCase() + view.box.slice(1));
    const map = {};
    for (const m of list) map[m.id] = this._strip(m);
    this.emit('unread', this.msgs.filter(m => !m.flags.seen).length);
    return { threads: groupThreads(list), messages: map, errors: [] };
  }
  async search(text) {
    const q = String(text).toLowerCase().trim();
    const w = q.match(/^with:(\S+)/);
    const list = w
      ? this.msgs.filter(m => [m.from, ...(m.to || [])].some(p => p && String(p.address).toLowerCase() === w[1]))
      : this.msgs.filter(m => (m.subject + m.preview + m.from.name + m.from.address).toLowerCase().includes(q));
    const map = {}; for (const m of list) map[m.id] = this._strip(m);
    return { threads: groupThreads(list), messages: map, errors: [] };
  }
  async person(address) {
    const a = String(address || '').toLowerCase();
    const m = this.msgs.find(x => String(x.from.address).toLowerCase() === a);
    return { address: a, name: m ? m.from.name : '', wrote: false, vip: (this.settingsData.vip || []).includes(a), blocked: false, picturesAllowed: !!this.settingsData.loadRemoteImages };
  }
  async openMessage(id) {
    const m = this.msgs.find(x => x.id === id);
    if (!m) throw new Error('Not found');
    if (this.settingsData.markReadOnOpen) m.flags.seen = true;
    const body = /<[a-z]/i.test(m._body) ? sanitizeEmail(m._body) : { html: textToHtml(m._body), remoteCount: 0 };
    return { id, accountId: m.accountId, subject: m.subject, from: m.from, to: m.to, cc: [], replyTo: [], date: m.date, html: body.html, remoteCount: body.remoteCount, trustedSender: false, text: m.preview, attachments: m._attach.map((a, index) => ({ index, ...a, inline: false })), messageId: m.messageId, references: m.references, flags: m.flags, unsubscribe: /linkedin|emirates/.test(m.from.address) ? { oneClick: true, mail: false, web: true } : null };
  }
  async openThread(ids) { const list = ids.map(id => this.msgs.find(m => m.id === id)).filter(Boolean).sort((a, b) => a.date - b.date); return Promise.all(list.map(m => this.openMessage(m.id))); }
  trustSender() { return true; }
  async attachment() { return { filename: 'demo.txt', contentType: 'text/plain', content: Buffer.from('Demo attachment') }; }
  async setFlags(ids, ch) { for (const m of this.msgs) if (ids.includes(m.id)) m.flags = { ...m.flags, ...ch }; this.emit('changed', {}); return true; }
  async _remove(ids) { this.msgs = this.msgs.filter(m => !ids.includes(m.id)); this.emit('changed', {}); return ids; }
  archive(ids) { return this._remove(ids); }
  trash(ids) { return this._remove(ids); }
  spam(ids) { return this._remove(ids); }
  moveTo(ids) { return this._remove(ids); }
  snooze(ids, until) { for (const id of ids) this.snoozed[id] = until; this.emit('changed', {}); return true; }
  unsnooze(ids) { for (const id of ids) delete this.snoozed[id]; this.emit('changed', {}); return true; }
  async send() { await new Promise(r => setTimeout(r, 400)); return { ok: true }; }
  async prefetch() { return true; }
  listScheduled() { return Object.values(this.outbox).sort((a, b) => a.at - b.at).map(o => ({ id: o.id, at: o.at, accountId: o.draft.accountId, to: o.draft.to || [], cc: [], subject: o.draft.subject || '', error: null })); }
  scheduleSend(draft, at) { const id = 'o' + Date.now(); this.outbox[id] = { id, at, draft }; this.emit('outbox', this.listScheduled()); return { id, at }; }
  cancelScheduled(id) { const o = this.outbox[id]; delete this.outbox[id]; this.emit('outbox', this.listScheduled()); return o ? o.draft : null; }
  async sendScheduledNow(id) { delete this.outbox[id]; this.emit('outbox', this.listScheduled()); return true; }
  async unsubscribe() { await new Promise(r => setTimeout(r, 300)); return { done: 'one-click' }; }
  deleteForever(ids) { return this._remove(ids); }
  async emptyTrash() { const n = this.msgs.filter(m => m.path === 'Trash').length; this.msgs = this.msgs.filter(m => m.path !== 'Trash'); this.emit('changed', {}); return n; }
  reorderAccount() { return this.listAccounts(); }
  async saveServerDraft() { return null; }
  queueSend(draft) { return this.scheduleSend(draft, Date.now()); }
  listTracked() { return []; }
  async copyToAccount(ids) { return this._remove(ids); }
  async testTracking() { throw new Error('Tracking needs your own server; see tracking-worker/README.md'); }
  exportBackup() { return { app: 'Barid', version: 1, settings: this.settingsData, accounts: [] }; }
  importBackup() { return { settings: true, accounts: 0 }; }
  async close() {}
}

module.exports = { DemoService };
