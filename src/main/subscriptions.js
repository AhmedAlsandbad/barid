'use strict';
// The newsletters and mailing lists someone gets, grouped by sender, so they can see which
// ones they never read and stop or filter them in one place. Pure: works on cached summaries.

const { classify } = require('./smart');

const DAY = 24 * 3600 * 1000;
const lc = s => String(s || '').trim().toLowerCase();
const accountOf = id => String(id || '').split('|')[0];

/** Does this rule catch mail from this address? */
function ruleFor(rules, address) {
  return (rules || []).find(r => r && r.enabled !== false && r.field === 'from' && r.contains && address.includes(lc(r.contains)));
}

/**
 * messages: cached message summaries from every account and folder.
 * Returns one entry per sender, most mail first.
 */
function listSubscriptions(messages, { mine = [], unsubscribed = {}, blocked = [], rules = [], now = Date.now() } = {}) {
  const me = new Set(mine.map(lc));
  const blockedSet = new Set((blocked || []).map(lc));
  const seen = new Set();
  const by = new Map();
  for (const m of messages || []) {
    if (!m || !m.from) continue;
    const address = lc(m.from.address);
    if (!address || me.has(address)) continue;
    if (!m.bulk && classify(m) !== 'newsletters') continue;
    // the same email can sit in two folders (Gmail's All Mail and the inbox): count it once
    const key = `${accountOf(m.id)}|${m.messageId || m.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let s = by.get(address);
    if (!s) by.set(address, s = { address, name: '', count: 0, unread: 0, first: Infinity, last: 0, latestId: null, subject: '', unsubscribeId: null, unsubscribeDate: 0, accountIds: new Set() });
    s.count += 1;
    if (!(m.flags && m.flags.seen)) s.unread += 1;
    const date = Number(m.date) || 0;
    if (date >= s.last) { s.last = date; s.latestId = m.id; s.subject = m.subject || ''; if (m.from.name) s.name = m.from.name; }
    if (!s.name && m.from.name) s.name = m.from.name;
    if (date && date < s.first) s.first = date;
    if (m.bulk && date >= s.unsubscribeDate) { s.unsubscribeDate = date; s.unsubscribeId = m.id; }
    s.accountIds.add(accountOf(m.id));
  }
  const out = [];
  for (const s of by.values()) {
    const span = Math.max(30, (now - (s.first === Infinity ? now : s.first)) / DAY);
    const done = unsubscribed[s.address] || null;
    const rule = ruleFor(rules, s.address);
    out.push({
      address: s.address,
      name: s.name,
      count: s.count,
      unread: s.unread,
      opened: s.count - s.unread,
      neverOpened: s.count >= 2 && s.unread === s.count,
      perMonth: Math.max(1, Math.round((s.count * 30) / span)),
      last: s.last,
      latestId: s.latestId,
      subject: s.subject,
      canUnsubscribe: !!s.unsubscribeId,
      unsubscribeId: s.unsubscribeId,
      accountIds: [...s.accountIds],
      unsubscribedAt: done ? done.at : null,
      unsubscribeHow: done ? done.how : null,
      // still writing two days after you asked them to stop: worth filtering or blocking
      stillSending: !!(done && s.last > done.at + 2 * DAY),
      blocked: blockedSet.has(s.address),
      filter: rule ? { action: rule.action, folder: rule.folder || '' } : null
    });
  }
  return out.sort((a, b) => b.count - a.count || b.last - a.last);
}

module.exports = { listSubscriptions, ruleFor };
