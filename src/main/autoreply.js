'use strict';

/**
 * Automatic replies ("Out of office"), the way Outlook and Mailbird do them,
 * with the safety rules of RFC 3834 so Barid never answers a robot, a mailing
 * list or itself, and never writes to the same person twice in a few days.
 */

const DAY = 864e5;
const NO_REPLY = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|notifications?|alerts?|news(letter)?|info-noreply)([+.\-_].*)?@/i;

/** Settings with every field filled in and in range. */
function clean(ar) {
  const a = ar && typeof ar === 'object' ? ar : {};
  const time = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  return {
    on: !!a.on,
    since: time(a.since),
    start: time(a.start),
    end: time(a.end),
    subject: String(a.subject || '').slice(0, 200),
    message: String(a.message || '').slice(0, 5000),
    accountIds: Array.isArray(a.accountIds) ? a.accountIds.filter(Boolean) : [],
    onlyContacts: !!a.onlyContacts,
    everyDays: Math.min(30, Math.max(1, Math.round(Number(a.everyDays) || 4)))
  };
}

/** On, with a message, and inside the chosen dates. */
function isActive(ar, now = Date.now()) {
  const a = clean(ar);
  if (!a.on || !a.message.trim()) return false;
  if (a.start && now < a.start) return false;
  if (a.end && now > a.end) return false;
  return true;
}

/**
 * Should this new email get an automatic reply? Returns '' for yes,
 * or a short reason for no (used by tests and logs).
 * @param m message summary  @param ctx {ar, accountId, own:[addresses of this account], contacts:{}, last: ms of last reply to this sender, now}
 */
function skipReason(m, ctx) {
  const a = clean(ctx.ar);
  const now = ctx.now || Date.now();
  if (!isActive(a, now)) return 'off';
  if (a.accountIds.length && !a.accountIds.includes(ctx.accountId)) return 'account';
  const from = String((m.from || {}).address || '').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(from)) return 'no sender';
  const own = (ctx.own || []).map(x => String(x).toLowerCase());
  if (own.includes(from)) return 'from me';
  if (NO_REPLY.test(from)) return 'robot';
  if (m.bulk) return 'list';
  if (m.auto) return 'automatic';
  const startedAt = Math.max(a.since || 0, a.start || 0);
  if ((m.date || 0) < startedAt) return 'older';
  const addressed = [...(m.to || []), ...(m.cc || [])].some(x => own.includes(String((x || {}).address || '').toLowerCase()));
  if (!addressed) return 'not to me';
  if (a.onlyContacts && !(ctx.contacts || {})[from]) return 'not a contact';
  if (ctx.last && now - ctx.last < a.everyDays * DAY) return 'recent';
  return '';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** The reply itself, ready for smtp.send. */
function buildReply(m, ar, from) {
  const a = clean(ar);
  const subject = a.subject.trim() || `Automatic reply: ${String(m.subject || '').replace(/^\s*(automatic reply|auto(-|\s)?reply|out of office)\s*:\s*/i, '')}`.trim();
  const references = [...(m.references || []), m.messageId].filter(Boolean);
  return {
    from,
    to: [{ name: (m.from || {}).name || '', address: (m.from || {}).address }],
    subject,
    text: a.message,
    html: `<div dir="auto">${escapeHtml(a.message).replace(/\n/g, '<br>')}</div>`,
    inReplyTo: m.messageId || undefined,
    references,
    headers: { 'Auto-Submitted': 'auto-replied', 'X-Autoreply': 'yes', 'Precedence': 'auto_reply' }
  };
}

/** Drop log entries older than a month so the list stays small. */
function prune(log, now = Date.now()) {
  const out = {};
  for (const [k, t] of Object.entries(log || {})) if (now - t < 31 * DAY) out[k] = t;
  return out;
}

module.exports = { clean, isActive, skipReason, buildReply, prune, NO_REPLY };
