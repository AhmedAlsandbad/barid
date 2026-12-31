// Search queries as plain text (what you see in the search box) and as parts
// (what the filter panel and the chips under the search box show).

const TOKEN = /(-?)(\w+):("[^"]+"|\S+)|"[^"]+"|\S+/g;

/** "2026/12/30" or "2026-12-30" as the start of that day where you are (not midnight in London). */
export function localDay(v) {
  const m = String(v || '').match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  const t = Date.parse(v);
  return Number.isNaN(t) ? NaN : t;
}

const quote = v => (/\s/.test(v) ? `"${v}"` : v);
const unquote = v => String(v || '').replace(/^"|"$/g, '');

/** "from:sara -from:news has:attachment quote" → parts */
export function parseQuery(text) {
  const q = { from: [], notFrom: [], to: [], subject: '', words: '', hasAttachment: false, unread: false, read: false, starred: false, after: '', before: '' };
  const words = [];
  for (const m of String(text || '').matchAll(TOKEN)) {
    const [whole, neg, key, raw] = m;
    if (!key) { words.push(whole); continue; }
    const k = key.toLowerCase();
    const v = unquote(raw);
    if (k === 'from') (neg ? q.notFrom : q.from).push(v);
    else if (k === 'to' && !neg) q.to.push(v);
    else if (k === 'subject' && !neg) q.subject = v;
    else if (k === 'has' && /attach/i.test(v) && !neg) q.hasAttachment = true;
    else if (k === 'is' && /unread/i.test(v) && !neg) q.unread = true;
    else if (k === 'is' && /^read$/i.test(v) && !neg) q.read = true;
    else if (k === 'is' && /star|flag/i.test(v) && !neg) q.starred = true;
    else if (k === 'after' && !neg) q.after = v.replace(/\//g, '-');
    else if (k === 'before' && !neg) q.before = v.replace(/\//g, '-');
    else words.push(whole);
  }
  q.words = words.join(' ').trim();
  return q;
}

/** parts → "from:sara -from:news has:attachment quote" (dates as YYYY/MM/DD, which every server reads) */
export function buildQuery(q) {
  const out = [];
  for (const v of q.from || []) if (v) out.push('from:' + quote(v));
  for (const v of q.notFrom || []) if (v) out.push('-from:' + quote(v));
  for (const v of q.to || []) if (v) out.push('to:' + quote(v));
  if (q.subject) out.push('subject:' + quote(q.subject));
  if (q.hasAttachment) out.push('has:attachment');
  if (q.unread) out.push('is:unread');
  if (q.read) out.push('is:read');
  if (q.starred) out.push('is:starred');
  if (q.after) out.push('after:' + q.after.replace(/-/g, '/'));
  if (q.before) out.push('before:' + q.before.replace(/-/g, '/'));
  if (q.words) out.push(q.words.trim());
  return out.join(' ').trim();
}

/** Does a loaded message fit the query? Used to narrow the list while you type. */
export function matchesQuery(m, q) {
  if (!m) return false;
  const who = x => `${(x && x.name) || ''} ${(x && x.address) || ''}`.toLowerCase();
  const from = who(m.from);
  const to = (m.to || []).map(who).join(' ');
  if (q.from.length && !q.from.some(v => from.includes(v.toLowerCase()))) return false;
  if (q.notFrom.some(v => from.includes(v.toLowerCase()))) return false;
  if (q.to.length && !q.to.some(v => to.includes(v.toLowerCase()))) return false;
  if (q.subject && !String(m.subject || '').toLowerCase().includes(q.subject.toLowerCase())) return false;
  if (q.hasAttachment && !m.hasAttachments) return false;
  const flags = m.flags || {};
  const has = (name, imap) => (Array.isArray(flags) ? flags.includes(imap) : !!flags[name]);
  if (q.unread && has('seen', '\\Seen')) return false;
  if (q.read && !has('seen', '\\Seen')) return false;
  if (q.starred && !has('flagged', '\\Flagged')) return false;
  // after: that day and later; before: up to the start of that day, both in your own time zone (as IMAP SINCE/BEFORE)
  if (q.after && m.date < localDay(q.after)) return false;
  if (q.before && m.date >= localDay(q.before)) return false;
  if (q.words) {
    const hay = `${m.subject} ${from} ${to} ${m.preview || ''}`.toLowerCase();
    if (!q.words.toLowerCase().split(/\s+/).every(w => hay.includes(w.replace(/"/g, '')))) return false;
  }
  return true;
}

/** The chips under the search box: one per part, each can be taken off on its own. */
export function queryChips(q) {
  const chips = [];
  q.from.forEach((v, i) => chips.push({ label: `From ${v}`, kind: 'from', drop: x => { x.from.splice(i, 1); } }));
  q.notFrom.forEach((v, i) => chips.push({ label: `Not from ${v}`, kind: 'not', drop: x => { x.notFrom.splice(i, 1); } }));
  q.to.forEach((v, i) => chips.push({ label: `To ${v}`, kind: 'to', drop: x => { x.to.splice(i, 1); } }));
  if (q.subject) chips.push({ label: `Subject: ${q.subject}`, drop: x => { x.subject = ''; } });
  if (q.hasAttachment) chips.push({ label: 'Has files', drop: x => { x.hasAttachment = false; } });
  if (q.unread) chips.push({ label: 'Unread', drop: x => { x.unread = false; } });
  if (q.read) chips.push({ label: 'Read', drop: x => { x.read = false; } });
  if (q.starred) chips.push({ label: 'Starred', drop: x => { x.starred = false; } });
  if (q.after) chips.push({ label: `After ${q.after}`, drop: x => { x.after = ''; } });
  if (q.before) chips.push({ label: `Before ${q.before}`, drop: x => { x.before = ''; } });
  if (q.words) chips.push({ label: `“${q.words}”`, drop: x => { x.words = ''; } });
  return chips;
}

export function isFancy(q) {
  return q.from.length + q.notFrom.length + q.to.length > 0 || !!(q.subject || q.hasAttachment || q.unread || q.read || q.starred || q.after || q.before);
}
