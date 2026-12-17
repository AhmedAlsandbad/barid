'use strict';

// Groups message summaries into conversations. Pure functions, no I/O.

const PREFIX = /^\s*((re|fw|fwd|aw|wg|sv|vs|tr|rv|ref|رد|إعادة توجيه|توجيه)\s*(\[\d+\])?\s*[:：]\s*)+/i;

function normalizeSubject(subject) {
  let s = String(subject || '').replace(/\s+/g, ' ').trim();
  // strip list tags like [team] at the start, then reply/forward prefixes, repeatedly
  for (let i = 0; i < 5; i++) {
    const next = s.replace(PREFIX, '').replace(/^\[[^\]]{1,40}\]\s*/, '').trim();
    if (next === s) break;
    s = next;
  }
  return s.toLowerCase();
}

function isReplySubject(subject) {
  return PREFIX.test(String(subject || ''));
}

function cleanId(id) {
  return String(id || '').trim().replace(/^<|>$/g, '').toLowerCase();
}

class UnionFind {
  constructor() { this.parent = new Map(); }
  find(x) {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let root = x;
    while (this.parent.get(root) !== root) root = this.parent.get(root);
    while (this.parent.get(x) !== root) { const n = this.parent.get(x); this.parent.set(x, root); x = n; }
    return root;
  }
  union(a, b) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.parent.set(rb, ra); }
}

/**
 * @param {Array} messages summaries: { id, accountId, gmThreadId, messageId, inReplyTo, references, subject, date, flags, from, hasAttachments }
 * @returns {Array} threads sorted newest first: { id, accountId, messageIds, latestId, subject, date, unread, flagged, hasAttachments, count, senders }
 */
function groupThreads(messages) {
  const uf = new UnionFind();
  const byMsgId = new Map();
  const bySubject = new Map();

  for (const m of messages) {
    uf.find(m.id);
    const scope = m.accountId || '';
    if (m.gmThreadId) uf.union(m.id, `gm:${scope}:${m.gmThreadId}`);
    const mid = cleanId(m.messageId);
    if (mid) {
      const key = `mid:${scope}:${mid}`;
      uf.union(m.id, key);
      byMsgId.set(key, m.id);
    }
  }
  for (const m of messages) {
    const scope = m.accountId || '';
    const refs = [m.inReplyTo, ...(m.references || [])].map(cleanId).filter(Boolean);
    for (const r of refs) uf.union(m.id, `mid:${scope}:${r}`);
  }
  // Subject fallback: a "Re:" message joins the conversation that has the same subject,
  // in the same account, when headers didn't connect them (some servers drop References).
  for (const m of messages) {
    const ns = normalizeSubject(m.subject);
    if (!ns) continue;
    const key = `${m.accountId}|${ns}`;
    if (!bySubject.has(key)) bySubject.set(key, []);
    bySubject.get(key).push(m);
  }
  for (const group of bySubject.values()) {
    if (group.length < 2) continue;
    const anchor = group.find(m => !isReplySubject(m.subject)) || group[0];
    for (const m of group) {
      if (m !== anchor && isReplySubject(m.subject)) uf.union(anchor.id, m.id);
    }
  }

  const buckets = new Map();
  for (const m of messages) {
    const root = uf.find(m.id);
    if (!buckets.has(root)) buckets.set(root, []);
    buckets.get(root).push(m);
  }

  const threads = [];
  for (const list of buckets.values()) {
    list.sort((a, b) => (a.date || 0) - (b.date || 0));
    const latest = list[list.length - 1];
    const first = list[0];
    const senders = [];
    for (const m of list) {
      const name = (m.from && (m.from.name || m.from.address)) || '';
      if (name && !senders.includes(name)) senders.push(name);
    }
    threads.push({
      id: `t:${latest.id}`,
      accountId: latest.accountId,
      messageIds: list.map(m => m.id),
      latestId: latest.id,
      subject: first.subject || latest.subject || '',
      date: latest.date || 0,
      unread: list.filter(m => !(m.flags && m.flags.seen)).length,
      flagged: list.some(m => m.flags && m.flags.flagged),
      hasAttachments: list.some(m => m.hasAttachments),
      important: list.some(m => m.important),
      count: list.length,
      from: latest.from || null,
      bulk: !!latest.bulk,
      senders
    });
  }
  threads.sort((a, b) => b.date - a.date);
  return threads;
}

module.exports = { groupThreads, normalizeSubject, isReplySubject, cleanId };
