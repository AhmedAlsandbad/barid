'use strict';
// Smart Inbox classification, Spark-style, from headers and sender shape. Pure.

const NOTIFY_LOCAL = /^(no-?reply|do-?not-?reply|notifications?|alerts?|mailer-daemon|postmaster|bounce|auto-?reply|system|security|verify|otp|code)$/i;
const NEWS_LOCAL = /(newsletter|digest|weekly|daily|updates?|news|marketing|promo|offers?|deals|hello|team|info|mail|email|bulletin|roundup)/i;
const NOTIFY_SUBJECT = /(verification code|security alert|sign[- ]in|password|receipt|invoice|order (confirmed|shipped|delivered)|booking|reservation|reminder|statement|payment (received|due)|your (code|otp)|تنبيه|رمز التحقق|فاتورة|إيصال)/i;

function classify(m) {
  const from = (m && m.from) || {};
  const address = String(from.address || '').toLowerCase();
  const local = address.split('@')[0] || '';
  const subject = String((m && m.subject) || '');
  if (NOTIFY_LOCAL.test(local) || NOTIFY_SUBJECT.test(subject)) return 'notifications';
  if ((m && m.bulk) || NEWS_LOCAL.test(local)) return 'newsletters';
  return 'people';
}

module.exports = { classify };
