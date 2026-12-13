'use strict';
// Mail rules: "when an email from / to / about X arrives, do Y".
// A rule: { id, field: 'from'|'to'|'subject', contains, action: 'move'|'archive'|'read'|'star'|'trash', folder, accountId, enabled }

const FIELDS = ['from', 'to', 'subject'];
const ACTIONS = ['move', 'archive', 'read', 'star', 'trash'];

function clean(rule) {
  const r = rule || {};
  const out = {
    id: String(r.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
    field: FIELDS.includes(r.field) ? r.field : 'from',
    contains: String(r.contains || '').trim().slice(0, 200),
    action: ACTIONS.includes(r.action) ? r.action : 'archive',
    folder: String(r.folder || '').slice(0, 300),
    accountId: String(r.accountId || ''),
    enabled: r.enabled !== false
  };
  if (out.action === 'move' && !out.folder) out.action = 'archive';
  if (r.pausedReason === 'too-broad' && !out.enabled) out.pausedReason = 'too-broad';
  return out;
}

const addrText = a => a ? `${a.name || ''} <${a.address || ''}>`.toLowerCase() : '';

/** Does this rule fit this message summary? */
function matches(rule, m, accountId) {
  if (!rule.enabled || !rule.contains) return false;
  if (rule.accountId && rule.accountId !== accountId) return false;
  const q = rule.contains.toLowerCase();
  if (rule.field === 'subject') return String(m.subject || '').toLowerCase().includes(q);
  if (rule.field === 'to') return [...(m.to || []), ...(m.cc || [])].some(a => addrText(a).includes(q));
  return addrText(m.from).includes(q);
}

/**
 * Group the messages by what should happen to them. The first rule that fits a
 * message decides a move; read and star can add up with a move.
 * Returns { moves: Map(dest -> ids), read: ids, star: ids }
 */
function plan(rules, messages, accountId) {
  const moves = new Map();
  const read = [];
  const star = [];
  for (const m of messages) {
    let moved = false;
    for (const r of rules) {
      if (!matches(r, m, accountId)) continue;
      if (r.action === 'read') { if (!m.flags || !m.flags.seen) read.push(m.id); }
      else if (r.action === 'star') { if (!m.flags || !m.flags.flagged) star.push(m.id); }
      else if (!moved) {
        const dest = r.action === 'move' ? r.folder : r.action === 'archive' ? '\\Archive' : '\\Trash';
        if (!moves.has(dest)) moves.set(dest, []);
        moves.get(dest).push(m.id);
        moved = true;
      }
    }
  }
  return { moves, read: [...new Set(read)], star: [...new Set(star)] };
}

const GENERIC = new Set(['@', '.', '.com', 'com', 'www', 'mail', 'email', 'gmail', 'gmail.com', 'http', 'https', 're', 'fw', 'fwd']);

/**
 * A rule that sends mail to Trash and would catch almost anything: a word of
 * one or two letters, a common piece of every address, or your own address on
 * a "to" rule. Barid won't run those on its own, so one typo can't empty an inbox.
 */
function tooBroad(rule, ownAddresses = []) {
  if (!rule || rule.action !== 'trash') return false;
  const q = String(rule.contains || '').trim().toLowerCase();
  if (q.length < 3 || GENERIC.has(q)) return true;
  if (rule.field === 'to') {
    for (const own of ownAddresses) {
      const a = String(own || '').toLowerCase();
      if (a && (a.includes(q) || q.includes(a))) return true;
    }
  }
  return false;
}

/** A Trash rule that matched every one of at least 5 new emails is almost certainly a mistake. */
function caughtEverything(rule, messages, accountId) {
  if (!rule || rule.action !== 'trash' || !messages || messages.length < 5) return false;
  // emails from one or two senders can all fit a real rule, so it takes several senders
  const senders = new Set(messages.map(m => String((m.from && m.from.address) || '').toLowerCase()));
  if (senders.size < 3) return false;
  return messages.every(m => matches(rule, m, accountId));
}

module.exports = { clean, matches, plan, tooBroad, caughtEverything, FIELDS, ACTIONS };
