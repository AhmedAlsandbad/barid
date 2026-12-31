'use strict';

const { EventEmitter } = require('events');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');

const SPECIAL = ['\\Inbox', '\\All', '\\Archive', '\\Sent', '\\Drafts', '\\Flagged', '\\Junk', '\\Trash'];

function addr(list) {
  return (list || []).map(a => ({ name: a.name || '', address: (a.address || '').toLowerCase() })).filter(a => a.address || a.name);
}

function parseReferences(buf) {
  if (!buf) return [];
  const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
  const value = text.replace(/^references:\s*/im, '').replace(/\r?\n\s+/g, ' ');
  return (value.match(/<[^>]+>/g) || []).map(s => s.slice(1, -1));
}

/** Walk a BODYSTRUCTURE tree. Returns { textPart, hasAttachments }. */
function inspectStructure(node) {
  let textPart = null, htmlPart = null, hasAttachments = false;
  const walk = n => {
    if (!n) return;
    if (n.childNodes && n.childNodes.length) { n.childNodes.forEach(walk); return; }
    const type = String(n.type || '').toLowerCase();
    const disp = String(n.disposition || '').toLowerCase();
    const isAttachment = disp === 'attachment' || (!type.startsWith('text/') && !(type.startsWith('image/') && n.id && disp !== 'attachment'));
    if (isAttachment && type && !type.startsWith('multipart/')) hasAttachments = true;
    if (disp !== 'attachment') {
      if (type === 'text/plain' && !textPart) textPart = n;
      if (type === 'text/html' && !htmlPart) htmlPart = n;
    }
  };
  walk(node);
  return { textPart: textPart || htmlPart, hasAttachments };
}

function decodeQP(str) {
  const bytes = [];
  const s = str.replace(/=\r?\n/g, '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.substr(i + 1, 2))) { bytes.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
    else bytes.push(s.charCodeAt(i) & 0xff);
  }
  return Buffer.from(bytes);
}

/** Turn a (possibly truncated) encoded body part into a short plain preview. */
function decodePreview(raw, part) {
  if (!raw) return '';
  let buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  const enc = String(part.encoding || '').toLowerCase();
  if (enc === 'base64') {
    const s = buf.toString('ascii').replace(/[^A-Za-z0-9+/=]/g, '');
    buf = Buffer.from(s.slice(0, s.length - (s.length % 4)), 'base64');
  } else if (enc === 'quoted-printable') {
    buf = decodeQP(buf.toString('latin1'));
  }
  const charset = (part.parameters && part.parameters.charset) || 'utf-8';
  let text;
  try { text = new TextDecoder(charset, { fatal: false }).decode(buf); } catch { text = buf.toString('utf8'); }
  if (String(part.type).toLowerCase() === 'text/html') {
    text = text.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>?/g, ' ')
      .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"');
  }
  return text.replace(/^>.*$/gm, ' ').replace(/[​-‏͏­]/g, '').replace(/\s+/g, ' ').trim().slice(0, 220);
}

function flagsOf(set) {
  const f = set || new Set();
  return { seen: f.has('\\Seen'), flagged: f.has('\\Flagged'), answered: f.has('\\Answered'), draft: f.has('\\Draft') };
}

/** [1,2,3,7,9,10] -> "1:3,7,9:10" so a big fetch stays a short command */
function compactUids(uids) {
  const sorted = [...uids].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? String(sorted[i]) : `${sorted[i]}:${sorted[j]}`);
    i = j;
  }
  return parts.join(',');
}

class MailAccount extends EventEmitter {
  /**
   * @param {object} cfg account settings
   * @param {() => Promise<{user:string, pass?:string, accessToken?:string}>} getAuth
   */
  constructor(cfg, getAuth) {
    super();
    this.cfg = cfg;
    this.getAuth = getAuth;
    this.work = null;
    this.watcher = null;
    this.folders = null;
    this.closed = false;
    this.status = { state: 'idle', error: null };
  }

  get id() { return this.cfg.id; }

  _setStatus(state, error = null) {
    // remember when this account last connected, so each account can show its own last good check
    if (state === 'online') this._okAt = Date.now();
    this.status = { state, error: error ? String(error.responseText || error.message || error) : null, authFailed: !!(error && error.authenticationFailed), okAt: this._okAt || 0 };
    this.emit('status', this.status);
  }

  async _connect(extra = {}) {
    const auth = await this.getAuth();
    const client = new ImapFlow({
      host: this.cfg.imap.host,
      port: Number(this.cfg.imap.port) || 993,
      secure: this.cfg.imap.secure !== false,
      auth,
      logger: false,
      clientInfo: { name: 'Barid', version: '0.1' },
      connectionTimeout: 30000,
      greetingTimeout: 20000,
      socketTimeout: 5 * 60 * 1000,
      tls: this.cfg.imap.allowSelfSigned ? { rejectUnauthorized: false } : undefined,
      ...extra
    });
    client.on('error', err => this._setStatus('error', err));
    await client.connect();
    return client;
  }

  async client() {
    if (this.work && this.work.usable) return this.work;
    if (this._connecting) return this._connecting;
    this._setStatus('connecting');
    this._connecting = (async () => {
      try {
        const c = await this._connect();
        c.on('close', () => { if (this.work === c) this.work = null; });
        this.work = c;
        this._setStatus('online');
        return c;
      } catch (err) {
        this._setStatus('error', err);
        throw err;
      } finally {
        this._connecting = null;
      }
    })();
    return this._connecting;
  }

  isGmail() { return !!(this.work && this.work.capabilities && this.work.capabilities.has('X-GM-EXT-1')) || /gmail\.com$/i.test(this.cfg.imap.host); }

  async listFolders() {
    const c = await this.client();
    const list = await c.list({ statusQuery: { unseen: true, messages: true } });
    this.folders = list.filter(f => !(f.flags && f.flags.has('\\Noselect'))).map(f => ({
      path: f.path,
      name: f.name,
      delimiter: f.delimiter,
      specialUse: f.specialUse || (f.path.toUpperCase() === 'INBOX' ? '\\Inbox' : null),
      unseen: f.status ? f.status.unseen || 0 : 0,
      total: f.status ? f.status.messages || 0 : 0,
      depth: f.delimiter ? f.path.split(f.delimiter).length - 1 : 0
    }));
    this.folders.sort((a, b) => {
      const ia = SPECIAL.indexOf(a.specialUse), ib = SPECIAL.indexOf(b.specialUse);
      if (ia !== ib) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return a.path.localeCompare(b.path);
    });
    return this.folders;
  }

  async folderFor(use) {
    if (!this.folders) await this.listFolders();
    const f = this.folders.find(x => x.specialUse === use);
    return f ? f.path : null;
  }

  _summary(path, msg, previews) {
    const env = msg.envelope || {};
    const info = inspectStructure(msg.bodyStructure);
    const flags = msg.flags || new Set();
    return {
      id: `${this.id}|${path}|${msg.uid}`,
      accountId: this.id,
      path,
      uid: msg.uid,
      seq: msg.seq || null,
      gmThreadId: msg.threadId || null,
      messageId: env.messageId || null,
      inReplyTo: env.inReplyTo || null,
      references: parseReferences(msg.headers),
      subject: env.subject || '',
      from: addr(env.from)[0] || { name: '', address: '' },
      to: addr(env.to),
      cc: addr(env.cc),
      date: new Date(env.date || msg.internalDate || Date.now()).getTime(),
      flags: flagsOf(flags),
      hasAttachments: info.hasAttachments,
      size: msg.size || 0,
      bulk: /list-unsubscribe:\s*\S|list-id:\s*\S|precedence:\s*(bulk|list|junk)/i.test(String(msg.headers || '')),
      auto: /auto-submitted:\s*(?!no\b)\S|x-autoreply:\s*\S|x-autorespond:\s*\S|precedence:\s*auto_reply|x-auto-response-suppress:\s*(all|oof|autoreply)/i.test(String(msg.headers || '')),
      important: isImportant(msg.headers),
      preview: (previews && previews.get(msg.uid)) || ''
    };
  }

  /**
   * Newest `limit` messages of a folder.
   * Fast path: when the folder is unchanged since last time (same UIDVALIDITY), only the flags of
   * known messages are read, and the full details are fetched just for messages we haven't seen.
   * @param {{uidValidity?:string, messages?:Object<number,object>}} known what's cached for this folder
   */
  /**
   * One window of a folder, newest first. `offset` skips that many newest messages,
   * so paging offset 0, 250, 500… walks the whole folder, however big it is.
   * `previews: false` skips body previews (much faster for older mail).
   */
  async fetchSummaries(path, { limit = 200, offset = 0, known = null, previews = true } = {}) {
    const c = await this.client();
    const wasOpen = c.mailbox && c.mailbox.path === path;
    const lock = await c.getMailboxLock(path);
    try {
      // if the folder was already open, ask the server for news (new mail, deletions) first
      if (wasOpen && !offset) await c.noop();
      const box = c.mailbox;
      const total = box.exists || 0;
      const uidValidity = String(box.uidValidity);
      const end = total - offset;
      if (!total || end < 1) return { uidValidity, messages: [], fetched: 0, total, hasMore: false, startSeq: 0, endSeq: 0, windowAll: !offset };
      const from = Math.max(1, end - limit + 1);
      const reuse = known && known.uidValidity === uidValidity ? known.messages || {} : {};
      // keep one row per UID: the server can also report flag changes made elsewhere in the same reply
      const byUid = new Map();
      for (const m of await c.fetchAll(`${from}:${end}`, { uid: true, flags: true })) if (m.uid) byUid.set(m.uid, m);
      const light = [...byUid.values()].sort((a, b) => a.uid - b.uid);
      const missing = light.filter(m => !reuse[m.uid]).map(m => m.uid);
      const query = { uid: true, flags: true, envelope: true, internalDate: true, size: true, bodyStructure: true, headers: ['references', 'list-unsubscribe', 'precedence', 'list-id', 'auto-submitted', 'x-autoreply', 'x-autorespond', 'x-auto-response-suppress', 'importance', 'x-priority', 'priority'] };
      if (this.isGmail()) query.threadId = true;
      const raw = missing.length ? await c.fetchAll(compactUids(missing), query, { uid: true }) : [];
      const previewMap = new Map();
      if (previews) await this._fetchPreviews(c, raw, previewMap);
      const fresh = new Map(raw.map(m => [m.uid, this._summary(path, m, previewMap)]));
      const messages = [];
      for (const m of light) {
        const s = fresh.get(m.uid) || (reuse[m.uid] && { ...reuse[m.uid], flags: flagsOf(m.flags), seq: m.seq || null });
        if (s) messages.push(s);
      }
      // the UIDs this window spans: from the oldest one read up to the newest (or the newest in the box)
      const firstUid = from === 1 ? 0 : (light.length ? light[0].uid : Infinity);
      const lastUid = offset ? (light.length ? light[light.length - 1].uid : 0) : Infinity;
      return { uidValidity, messages, fetched: raw.length, total, hasMore: from > 1, startSeq: from, endSeq: end, firstUid, lastUid };
    } finally {
      lock.release();
    }
  }

  async _fetchPreviews(c, msgs, out) {
    const groups = new Map();
    for (const m of msgs) {
      const { textPart } = inspectStructure(m.bodyStructure);
      if (!textPart) { out.set(m.uid, ''); continue; }
      const key = textPart.part || '1';
      const sig = `${key}|${textPart.type}|${textPart.encoding}|${(textPart.parameters && textPart.parameters.charset) || ''}`;
      if (!groups.has(sig)) groups.set(sig, { part: { ...textPart, part: key }, uids: [] });
      groups.get(sig).uids.push(m.uid);
    }
    for (const { part, uids } of groups.values()) {
      try {
        const rows = await c.fetchAll(uids.join(','), { uid: true, bodyParts: [{ key: part.part, maxLength: 3072 }] }, { uid: true });
        for (const r of rows) {
          const val = r.bodyParts && (r.bodyParts.get(part.part) || r.bodyParts.get(part.part.toLowerCase()) || [...r.bodyParts.values()][0]);
          out.set(r.uid, decodePreview(val, part));
        }
      } catch {
        for (const uid of uids) out.set(uid, '');
      }
    }
  }

  /** Full message, parsed. */
  async fetchMessage(path, uid) {
    const c = await this.client();
    const lock = await c.getMailboxLock(path);
    try {
      const gmail = this.hasLabels(c);
      const msg = await c.fetchOne(String(uid), { source: true, flags: true, uid: true, ...(gmail ? { labels: true } : {}) }, { uid: true });
      if (!msg || !msg.source) throw new Error('This message is no longer on the server.');
      const parsed = await simpleParser(msg.source);
      return { parsed, source: msg.source, flags: msg.flags, labels: gmail && msg.labels ? [...msg.labels] : null };
    } finally {
      lock.release();
    }
  }

  /** Gmail keeps labels, not folders: one email can carry several. */
  hasLabels(c) {
    const caps = (c || this.work || {}).capabilities;
    return !!(caps && (caps.has ? caps.has('X-GM-EXT-1') : caps['X-GM-EXT-1']));
  }

  /** Add and remove Gmail labels on messages, without moving them. */
  async setLabels(path, uids, add, remove) {
    const c = await this.client();
    if (!this.hasLabels(c)) throw new Error('Labels only work with Gmail accounts.');
    const lock = await c.getMailboxLock(path);
    try {
      const set = uids.join(',');
      if (add && add.length) await c.messageFlagsAdd(set, add, { uid: true, useLabels: true });
      if (remove && remove.length) await c.messageFlagsRemove(set, remove, { uid: true, useLabels: true });
    } finally { lock.release(); }
  }

  /** Delete everything in a folder for good (for Trash and Junk). Returns how many went. */
  async emptyFolder(path) {
    const c = await this.client();
    const lock = await c.getMailboxLock(path);
    try {
      const n = (c.mailbox && c.mailbox.exists) || 0;
      if (n) await c.messageDelete('1:*');
      return n;
    } finally { lock.release(); }
  }

  async createFolder(path) {
    const c = await this.client();
    await c.mailboxCreate(path);
    this.folders = null;
    return this.listFolders();
  }

  async renameFolder(path, newPath) {
    const c = await this.client();
    await c.mailboxRename(path, newPath);
    this.folders = null;
    return this.listFolders();
  }

  async deleteFolder(path) {
    const c = await this.client();
    await c.mailboxDelete(path);
    this.folders = null;
    return this.listFolders();
  }

  async setFlags(path, uids, changes) {
    const c = await this.client();
    const lock = await c.getMailboxLock(path);
    try {
      const range = uids.join(',');
      const add = [], remove = [];
      if (changes.seen === true) add.push('\\Seen');
      if (changes.seen === false) remove.push('\\Seen');
      if (changes.flagged === true) add.push('\\Flagged');
      if (changes.flagged === false) remove.push('\\Flagged');
      if (changes.answered === true) add.push('\\Answered');
      if (add.length) await c.messageFlagsAdd(range, add, { uid: true });
      if (remove.length) await c.messageFlagsRemove(range, remove, { uid: true });
    } finally {
      lock.release();
    }
  }

  /** Mark every message in a folder as read, however many there are. */
  async markAllSeen(path) {
    const c = await this.client();
    const lock = await c.getMailboxLock(path);
    try {
      if (c.mailbox && c.mailbox.exists) await c.messageFlagsAdd('1:*', ['\\Seen']);
    } finally {
      lock.release();
    }
  }

  async move(path, uids, destination) {
    if (!destination || destination === path) return null;
    const c = await this.client();
    const lock = await c.getMailboxLock(path);
    try {
      return await c.messageMove(uids.join(','), destination, { uid: true });
    } finally {
      lock.release();
    }
  }

  async deleteMessages(path, uids) {
    const c = await this.client();
    const lock = await c.getMailboxLock(path);
    try { await c.messageDelete(uids.join(','), { uid: true }); }
    finally { lock.release(); }
  }

  /** Every UID in a folder (one cheap UID SEARCH), to find mail that was deleted on another device. */
  async allUids(path) {
    const c = await this.client();
    const lock = await c.getMailboxLock(path);
    try { return (await c.search({ all: true }, { uid: true })) || []; }
    finally { lock.release(); }
  }

  async append(path, raw, flags = ['\\Seen']) {
    const c = await this.client();
    return c.append(path, raw, flags);
  }

  /** Server-side search. Gmail gets its own search syntax. */
  async search(path, text, { limit = 200 } = {}) {
    const c = await this.client();
    const lock = await c.getMailboxLock(path);
    try {
      const q = this.isGmail() && c.capabilities.has('X-GM-EXT-1')
        ? { gmraw: String(text).replace(/\bwith:(\S+)/gi, '{from:$1 to:$1 cc:$1}') }
        : parseSearchQuery(text);
      const wantAttachment = !!q.hasAttachment;
      const exclude = q.exclude;
      if (wantAttachment) delete q.hasAttachment;
      if (!Object.keys(q).length) q.all = true;
      let uids = await c.search(q, { uid: true });
      if (!uids || !uids.length) return [];
      const query = { uid: true, flags: true, envelope: true, internalDate: true, bodyStructure: true, headers: ['references', 'list-unsubscribe', 'precedence', 'list-id', 'auto-submitted', 'x-autoreply', 'x-autorespond', 'x-auto-response-suppress', 'importance', 'x-priority', 'priority'] };
      if (this.isGmail()) query.threadId = true;
      let raw;
      if (wantAttachment || exclude) {
        // filters the server can't do are checked here, newest first, a batch at a time, until enough match;
        // an older match is no longer lost just because it sat outside the newest thousand
        raw = [];
        const BATCH = 500, MAX_SCAN = 20000;
        let scanned = 0;
        for (let end = uids.length; end > 0 && raw.length < limit && scanned < MAX_SCAN; end -= BATCH) {
          const part = uids.slice(Math.max(0, end - BATCH), end);
          scanned += part.length;
          const got = await c.fetchAll(part.join(','), query, { uid: true });
          const keep = got.filter(m => {
            const s = this._summary(path, m, new Map());
            return (!wantAttachment || s.hasAttachments) && notExcluded(s, exclude);
          });
          raw = [...keep, ...raw];
        }
        raw = raw.slice(-limit);
      } else {
        raw = await c.fetchAll(uids.slice(-limit).join(','), query, { uid: true });
      }
      const previews = new Map();
      await this._fetchPreviews(c, raw, previews);
      return raw.map(m => this._summary(path, m, previews));
    } finally {
      lock.release();
    }
  }

  /** All messages in a Gmail conversation (from All Mail), including the ones you sent. */
  async gmailThread(gmThreadId) {
    if (!this.isGmail() || !gmThreadId) return [];
    const all = await this.folderFor('\\All');
    if (!all) return [];
    const c = await this.client();
    const lock = await c.getMailboxLock(all);
    try {
      const uids = await c.search({ threadId: gmThreadId }, { uid: true });
      if (!uids || !uids.length) return [];
      const raw = await c.fetchAll(uids.join(','), { uid: true, flags: true, envelope: true, internalDate: true, bodyStructure: true, threadId: true, headers: ['references', 'list-unsubscribe', 'precedence', 'list-id', 'auto-submitted', 'x-autoreply', 'x-autorespond', 'x-auto-response-suppress', 'importance', 'x-priority', 'priority'] }, { uid: true });
      return raw.map(m => this._summary(all, m, new Map()));
    } finally {
      lock.release();
    }
  }

  async downloadPart(path, uid, part) {
    const c = await this.client();
    const lock = await c.getMailboxLock(path);
    try {
      const { content, meta } = await c.download(String(uid), part, { uid: true });
      const chunks = [];
      for await (const ch of content) chunks.push(ch);
      return { content: Buffer.concat(chunks), meta };
    } finally {
      lock.release();
    }
  }

  /**
   * A cheap look at one folder: how many messages, the next UID, how many are unread and,
   * where the server keeps one, a counter that moves whenever anything in it changes.
   */
  async folderStatus(path) {
    const c = await this.client();
    // STATUS on the folder this connection has open can answer from the session's old view;
    // a NOOP first makes the server report what changed since
    if (c.mailbox && c.mailbox.path === path) await c.noop();
    const st = await c.status(path, { messages: true, uidNext: true, unseen: true, highestModseq: true });
    if (!st) throw new Error(`No status for ${path}`);
    return { messages: st.messages || 0, uidNext: st.uidNext || 0, unseen: st.unseen || 0, modseq: st.highestModseq ? String(st.highestModseq) : '' };
  }

  /** Keep a second connection idling on INBOX; emits 'inbox-changed' when mail arrives. */
  async watch() {
    if (this.closed || this.watcher || this._watchStarting) return;
    clearTimeout(this._watchTimer);
    let retry = 5000;
    // each start belongs to one generation; a timer or a close event from an older one does nothing,
    // so a reconnect never leaves two watchers running side by side
    const gen = (this._watchGen = (this._watchGen || 0) + 1);
    const later = ms => {
      clearTimeout(this._watchTimer);
      this._watchTimer = setTimeout(() => { if (gen === this._watchGen) start(); }, ms);
      if (this._watchTimer.unref) this._watchTimer.unref();
    };
    const start = async () => {
      if (this.closed || gen !== this._watchGen || this.watcher) return;
      this._watchStarting = true;
      try {
        // restart IDLE every 4 minutes so a dead connection is noticed quickly
        const w = await this._connect({ maxIdleTime: 4 * 60 * 1000 });
        if (this.closed || gen !== this._watchGen) { try { w.close(); } catch { /* ignore */ } return; }
        this.watcher = w;
        retry = 5000;
        w.on('exists', info => { if (info.count > info.prevCount) this.emit('inbox-changed', { added: info.count - info.prevCount }); });
        // read, starred or deleted on another device (phone, webmail) shows up here right away
        w.on('flags', () => this.emit('inbox-changed', { added: 0, flags: true }));
        w.on('expunge', () => this.emit('inbox-changed', { added: 0, removed: true }));
        w.on('close', () => {
          if (this.watcher !== w) return; // an old connection we already replaced
          this.watcher = null;
          if (!this.closed && gen === this._watchGen) later(retry);
        });
        await w.mailboxOpen('INBOX', { readOnly: true });
        // start IDLE right away; ImapFlow would otherwise wait 15 s before idling
        w.idle().catch(() => {});
      } catch (err) {
        if (this.watcher && this.watcher.usable === false) this.watcher = null;
        retry = Math.min(retry * 2, 5 * 60 * 1000);
        if (!this.closed && gen === this._watchGen && !(err && err.authenticationFailed)) later(retry);
      } finally {
        this._watchStarting = false;
      }
    };
    await start();
  }

  /**
   * Drop both connections and start fresh. Used after the Mac wakes from sleep or the
   * network changes, when the old sockets are usually dead but haven't noticed yet.
   */
  async reconnect() {
    if (this.closed) return;
    clearTimeout(this._watchTimer);
    this._watchGen = (this._watchGen || 0) + 1; // anything the old watcher scheduled is now void
    const old = [this.work, this.watcher];
    this.work = this.watcher = null;
    for (const c of old) if (c) { try { c.close(); } catch { /* already gone */ } }
    await this.watch();
  }

  async close() {
    this.closed = true;
    clearTimeout(this._watchTimer);
    this._watchGen = (this._watchGen || 0) + 1;
    for (const c of [this.work, this.watcher]) {
      if (c) { try { await c.logout(); } catch { try { c.close(); } catch { /* ignore */ } } }
    }
    this.work = this.watcher = null;
  }
}

/**
 * Search operators for non-Gmail servers: from:, to:, subject:, has:attachment,
 * is:unread, is:starred, before:YYYY-MM-DD, after:YYYY-MM-DD. The rest is free text.
 */
/** "2026/12/30" or "2026-12-30" as midnight of that day on this Mac (the same rule the search box uses). */
function localDay(v) {
  const m = String(v || '').match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t);
}

function parseSearchQuery(text) {
  const criteria = {};
  const exclude = { from: [], to: [] };
  const froms = [];
  const rest = [];
  for (const token of String(text || '').match(/-?(\w+):("[^"]+"|\S+)|"[^"]+"|\S+/g) || []) {
    const m = token.match(/^(-?)(from|to|with|subject|has|is|before|after):"?([^"]+)"?$/i);
    if (!m) { rest.push(token.replace(/"/g, '')); continue; }
    const [, neg, key, value] = m;
    const k = key.toLowerCase();
    // leaving a sender out: checked after the fetch, so several can be left out at once on any server
    if (neg && (k === 'from' || k === 'to')) { exclude[k].push(value.toLowerCase()); continue; }
    if (neg) continue;
    if (k === 'from') froms.push(value); // several senders mean any of them, as the list shows while you type
    else if (k === 'to' || k === 'subject') criteria[k] = value;
    else if (k === 'with') criteria.or = [{ from: value }, { to: value }, { cc: value }];
    else if (k === 'has' && /attach/i.test(value)) criteria.hasAttachment = true;
    else if (k === 'is' && /unread/i.test(value)) criteria.seen = false;
    else if (k === 'is' && /read/i.test(value)) criteria.seen = true;
    else if (k === 'is' && /star|flag/i.test(value)) criteria.flagged = true;
    else if (k === 'before' && localDay(value)) criteria.before = localDay(value);
    else if (k === 'after' && localDay(value)) criteria.since = localDay(value);
    else rest.push(token);
  }
  if (froms.length === 1) criteria.from = froms[0];
  else if (froms.length > 1 && !criteria.or) criteria.or = froms.map(f => ({ from: f }));
  else if (froms.length > 1) criteria.from = froms[froms.length - 1];
  const free = rest.join(' ').trim();
  if (free && criteria.or) criteria.text = free; // already looking at one person: the words can be anywhere in their mail
  else if (free) criteria.or = [{ subject: free }, { from: free }, { to: free }, { body: free }];
  if (exclude.from.length || exclude.to.length) Object.defineProperty(criteria, 'exclude', { value: exclude, enumerable: false });
  return criteria;
}

/** Does a summary escape every "-from:" and "-to:" in the search? */
function notExcluded(m, exclude) {
  if (!exclude) return true;
  const who = p => `${(p && p.name) || ''} ${(p && p.address) || ''}`.toLowerCase();
  const from = who(m.from);
  const to = [...(m.to || []), ...(m.cc || [])].map(who).join(' ');
  return !exclude.from.some(v => from.includes(v)) && !exclude.to.some(v => to.includes(v));
}

/** The sender marked it important (Outlook's Importance, the older X-Priority 1-2, or Priority: urgent). */
function isImportant(headers) {
  return /(^|\n)(importance:\s*high|x-priority:\s*[12]\b|priority:\s*urgent)/i.test(String(headers || ''));
}

module.exports = { MailAccount, inspectStructure, decodePreview, parseReferences, decodeQP, compactUids, parseSearchQuery, notExcluded };
