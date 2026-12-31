'use strict';

// A fake mail service with sample data, used by `npm run demo` and the screenshot script.
// It never connects to any server.

const { EventEmitter } = require('events');
const { groupThreads } = require('./threads');
const { sanitizeEmail, textToHtml } = require('./sanitize');
const { DEFAULT_SETTINGS } = require('./service');
const { classify } = require('./smart');
const { listSubscriptions } = require('./subscriptions');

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
      hasAttachments: !!extra.attach, bulk: !!extra.bulk, size: 2000, preview, _body: body, _attach: extra.attach || [], _invite: extra.invite || null
    });
    return `m${uid}@demo`;
  };
  add('w', 0.3, { name: 'Sara Haddad', address: 'sara@client.ae' }, 'Q1 renewal — revised quote', 'Thanks for the call this morning. Could you send the revised quote with the 24-month term before Thursday?',
    '<p>Hi,</p><p>Thanks for the call this morning. Could you send the revised quote with the <b>24-month term</b> before Thursday? Our finance team meets on Friday and I would like to include it.</p><p>Also, please confirm whether the fibre upgrade is included in the monthly price.</p><p>Best regards,<br>Sara Haddad<br>Procurement Lead</p>',
    { flagged: true, attach: [{ filename: 'Current-contract.pdf', contentType: 'application/pdf', size: 248311 }] });
  const tomorrow = new Date(now + 24 * H); tomorrow.setHours(10, 0, 0, 0);
  add('w', 0.6, { name: 'Nadia Farouk', address: 'nadia@partner.ae' }, 'Invitation: Fibre rollout kick-off', 'You are invited to the fibre rollout kick-off. Agenda attached.',
    '<p>Hi,</p><p>Let\'s kick off the fibre rollout for the three new branches. The agenda is attached.</p><p>Nadia</p>',
    { attach: [{ filename: 'agenda.txt', contentType: 'text/plain', size: 412 }, { filename: 'invite.ics', contentType: 'text/calendar', size: 1200 }],
      invite: { method: 'REQUEST', uid: 'demo-1', summary: 'Fibre rollout kick-off', location: 'Meeting room 2, Partner HQ, Dubai', description: '', start: tomorrow.getTime(), end: tomorrow.getTime() + 60 * 60 * 1000, allDay: false, recurring: false, status: 'CONFIRMED',
        organizer: { name: 'Nadia Farouk', address: 'nadia@partner.ae' }, attendees: [{ name: 'You', address: 'you@company.ae', status: 'NEEDS-ACTION' }, { name: 'Omar Khalid', address: 'omar@company.ae', status: 'ACCEPTED' }, { name: 'Nadia Farouk', address: 'nadia@partner.ae', status: 'ACCEPTED' }],
        answer: null, canAnswer: true, attachmentIndex: 1 } });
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
  // newsletters, so the Subscriptions page and the filters have something to show
  const lists = [
    ['p', 'ShopNow Deals', 'deals@shopnow.example', ['Flash sale: up to 70% off headphones', 'Your weekend deals are here', 'Last chance: free delivery ends tonight'], 9, 0],
    ['w', 'Telecom Weekly', 'newsletter@telecomweekly.example', ['5G in the Gulf: what changed this quarter', 'Fibre prices are falling', 'Who is buying private networks'], 6, 3],
    ['p', 'FoodRun', 'offers@foodrun.example', ['20% off your next order', 'New restaurants near you', 'Free delivery all week'], 12, 0],
    ['s', 'Store Growth Tips', 'hello@storegrowth.example', ['3 ways to bring back abandoned carts', 'Write product pages that sell'], 4, 1],
    ['p', 'Learn Daily', 'digest@learndaily.example', ['Today: negotiation basics', 'Today: reading a P&L'], 8, 0],
    ['w', 'Events Hub', 'info@eventshub.example', ['GITEX week: your invitation', 'Webinar: AI for sales teams'], 3, 2]
  ];
  for (const [accountId, name, address, subjects, n, opened] of lists) {
    for (let i = 0; i < n; i++) {
      const subject = subjects[i % subjects.length];
      add(accountId, 60 + i * 70 + address.length, { name, address }, subject, `${subject}. Open to read more, or unsubscribe at the bottom.`,
        `<p>${subject}.</p><p>You are getting this because you signed up for ${name}.</p>`, { seen: i < opened, bulk: true });
    }
  }
  for (const m of msgs) if (/linkedin|emirates/.test(m.from.address)) m.bulk = true;
  return { accounts, msgs };
}

class DemoService extends EventEmitter {
  constructor() {
    super();
    const { accounts, msgs } = build(Date.now());
    this.accountsList = accounts;
    this.msgs = msgs;
    this.settingsData = { ...DEFAULT_SETTINGS, savedSearches: [{ id: 'd1', name: 'Quotes with files', query: 'quote has:attachment' }, { id: 'd2', name: 'From Sara', query: 'from:sara' }] };
    this.snoozed = {};
    this.outbox = {};
  }
  listAccounts() { return this.accountsList; }
  guessSettings() { return { provider: 'gmail', name: 'Gmail', imap: { host: 'imap.gmail.com', port: 993, secure: true }, smtp: { host: 'smtp.gmail.com', port: 465, secure: true }, auth: ['oauth-google', 'password'], help: 'Use a Google app password (needs 2-Step Verification), or Sign in with Google.', appPasswordUrl: 'https://myaccount.google.com/apppasswords', oauthReady: { google: true, microsoft: true } }; }
  async addAccount() { throw new Error('Demo mode: accounts can\'t be added.'); }
  async updateAccount(id, patch) { const a = this.accountsList.find(x => x.id === id); Object.assign(a, patch); return a; }
  async removeAccount() { return true; }
  pendingForAccount() { return 0; }
  saveComposeDraft() { return true; }
  clearComposeDraft() { return true; }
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
    // counts come from the demo's own mail, so the sidebar and the Today panel agree with the list
    const mine = this.msgs.filter(m => m.accountId === accountId);
    const real = path => mine.filter(m => m.path === path);
    return base.map(([p, name, specialUse, unseen]) => {
      const list = real(p);
      const fake = accountId === 'w' || p !== 'Clients' ? unseen : 0;
      return { path: p, name, specialUse, unseen: list.length ? list.filter(m => !m.flags.seen).length : fake, total: list.length || (specialUse === '\\Drafts' ? 0 : 10), depth: 0 };
    });
  }
  _strip(m) { const { _body, _attach, ...rest } = m; return rest; }
  setActiveView() { /* the demo has no server to watch */ }
  undoMove() { throw new Error('The demo can\u2019t undo that.'); }
  reauthAccount() { return true; }
  cancelSignIn() { return true; }
  reopenSignIn() { return false; }
  approveSender() { return true; }
  setGatekeeper() { return true; }
  createFolder() { return true; }
  renameFolder() { return true; }
  deleteFolder() { return true; }
  async refreshAllFolders() { return 0; }

  async loadView(view) {
    let list = this.msgs.filter(m => !this.snoozed[m.id]);
    if (view.kind === 'folder') list = list.filter(m => m.accountId === view.accountId && m.path === view.path);
    else if (view.box === 'flagged') list = list.filter(m => m.flags.flagged);
    else if (view.box === 'unread') list = list.filter(m => !m.flags.seen);
    else if (view.box === 'snoozed') list = this.msgs.filter(m => this.snoozed[m.id]).map(m => ({ ...m, snoozedUntil: this.snoozed[m.id] }));
    else if (view.box === 'sent') list = list.filter(m => m.from.address.startsWith('you@'));
    else if (view.box === 'vip') list = list.filter(m => (this.settingsData.vip || []).includes(m.from.address));
    else if (view.box === 'attachments') list = list.filter(m => m.hasAttachments);
    else if (['drafts', 'trash', 'archive'].includes(view.box)) list = list.filter(m => m.path === view.box[0].toUpperCase() + view.box.slice(1));
    else if (view.kind !== 'folder') list = list.filter(m => m.path === 'INBOX');
    const map = {};
    for (const m of list) map[m.id] = this._strip(m);
    this.emit('unread', this.msgs.filter(m => !m.flags.seen).length);
    const threads = groupThreads(list);
    for (const t of threads) t.category = classify({ from: t.from, subject: t.subject, bulk: t.bulk });
    return { threads, messages: map, errors: [] };
  }
  subscriptions() {
    const s = this.settingsData;
    return listSubscriptions(this.msgs, { mine: this.accountsList.map(a => a.email), unsubscribed: s.unsubscribed || {}, blocked: s.blockedSenders || [], rules: s.rules || [] });
  }
  async filterSender(address, action, { accountIds } = {}) {
    const rules = require('./rules');
    const a = String(address).toLowerCase();
    const keep = (this.settingsData.rules || []).filter(r => !(r.field === 'from' && String(r.contains).toLowerCase() === a));
    if (action === 'none') { this.setSettings({ rules: keep }); return { moved: 0, rules: [] }; }
    const made = (accountIds || this.accountsList.map(x => x.id)).map(accountId => rules.clean({ field: 'from', contains: a, action: action === 'folder' ? 'move' : action, folder: action === 'folder' ? 'Newsletters' : '', accountId }));
    this.setSettings({ rules: [...keep, ...made] });
    // the demo keeps the mail and only changes its folder, so the sender stays on the page
    let moved = 0;
    for (const m of this.msgs) {
      if (String(m.from.address).toLowerCase() !== a || m.path !== 'INBOX') continue;
      if (action === 'read') { if (!m.flags.seen) { m.flags.seen = true; moved += 1; } continue; }
      m.path = { folder: 'Newsletters', archive: 'Archive', trash: 'Trash' }[action];
      moved += 1;
    }
    this.emit('changed', {});
    return { moved, rules: made };
  }
  async search(text, accountId, scope = null) {
    const q = String(text).toLowerCase().trim();
    const w = q.match(/^with:(\S+)/);
    const special = { '\\Inbox': 'INBOX', '\\Sent': 'Sent', '\\Archive': 'Archive', '\\Drafts': 'Drafts', '\\Trash': 'Trash', '\\Junk': 'Junk' };
    const inScope = m => (!accountId || m.accountId === accountId) && (!scope || (scope.path ? m.path === scope.path : !scope.special || m.path === special[scope.special]));
    const list = (w
      ? this.msgs.filter(m => [m.from, ...(m.to || [])].some(p => p && String(p.address).toLowerCase() === w[1]))
      : this.msgs.filter(m => q.split(/\s+/).every(word => {
        if (word === 'has:attachment') return (m._attach || []).length > 0;
        if (word === 'is:unread') return !m.flags.seen;
        if (word.startsWith('from:')) return (m.from.name + ' ' + m.from.address).toLowerCase().includes(word.slice(5));
        return (m.subject + m.preview + m.from.name + m.from.address).toLowerCase().includes(word);
      }))).filter(inScope);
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
    return { id, accountId: m.accountId, subject: m.subject, from: m.from, to: m.to, cc: [], replyTo: [], date: m.date, html: body.html, remoteCount: body.remoteCount, trustedSender: false, text: m.preview, attachments: m._attach.map((a, index) => ({ index, ...a, inline: false })).filter(a => !(m._invite && /calendar/.test(a.contentType))), messageId: m.messageId, references: m.references, flags: m.flags, unsubscribe: m.bulk ? { oneClick: true, mail: false, web: true } : null, invite: m._invite };
  }
  async openThread(ids) { const list = ids.map(id => this.msgs.find(m => m.id === id)).filter(Boolean).sort((a, b) => a.date - b.date); return Promise.all(list.map(m => this.openMessage(m.id))); }
  trustSender() { return true; }
  async attachment(id, index) {
    const a = ((this.msgs.find(m => m.id === id) || {})._attach || [])[index];
    if (a && a.filename === 'agenda.txt') return { filename: a.filename, contentType: 'text/plain', content: Buffer.from('Fibre rollout kick-off\n\n1. Branch sites and dates\n2. Who does what\n3. Customer messages\n4. Next steps\n') };
    return { filename: 'demo.txt', contentType: 'text/plain', content: Buffer.from('Demo attachment') };
  }
  async respondInvite(id, answer) {
    const m = this.msgs.find(x => x.id === id);
    if (!m || !m._invite) throw new Error('This email has no meeting invite.');
    m._invite.answer = answer;
    return { ok: true, answer };
  }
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
  async sendScheduledNow(id) { delete this.outbox[id]; this.emit('outbox', this.listScheduled()); return { state: 'sent' }; }
  async unsubscribe(id) {
    await new Promise(r => setTimeout(r, 300));
    const m = this.msgs.find(x => x.id === id);
    if (m) this.setSettings({ unsubscribed: { ...(this.settingsData.unsubscribed || {}), [m.from.address.toLowerCase()]: { at: Date.now(), how: 'one-click' } } });
    return { done: 'one-click' };
  }
  deleteForever(ids) { return this._remove(ids); }
  async emptyTrash() { const n = this.msgs.filter(m => m.path === 'Trash').length; this.msgs = this.msgs.filter(m => m.path !== 'Trash'); this.emit('changed', {}); return n; }
  async emptyBox(box) { const p = box === 'junk' ? 'Junk' : 'Trash'; const n = this.msgs.filter(m => m.path === p).length; this.msgs = this.msgs.filter(m => m.path !== p); this.emit('changed', {}); return n; }
  async emptyFolder(accountId, path) { const n = this.msgs.filter(m => m.accountId === accountId && m.path === path).length; this.msgs = this.msgs.filter(m => !(m.accountId === accountId && m.path === path)); this.emit('changed', {}); return n; }
  async showOriginal(id) { const m = this.msgs.find(x => x.id === id) || {}; return { subject: m.subject || '', source: `From: ${m.from && m.from.address}\nSubject: ${m.subject}\n\n${m._body || ''}`, size: 0, checks: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } }; }
  async answerReceipt() { return { sent: false }; }
  async labelChoices() { return null; }
  async setLabels() { return true; }
  listContacts(q = '') { const seen = new Map(); for (const m of this.msgs) seen.set(m.from.address, { address: m.from.address, name: m.from.name, company: '', phone: '', note: '', saved: false, wrote: false, count: 1, last: m.date }); return [...seen.values()].filter(c => (c.name + c.address).toLowerCase().includes(String(q).toLowerCase())); }
  saveContact(c) { return { ...c, saved: true }; }
  deleteContact() { return true; }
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
