'use strict';
// Web apps that can sit beside your mail. Each one runs in its own sealed-off
// browser space (no access to Barid or your mail) and remembers its own sign-in.

const CATALOG = [
  { id: 'whatsapp', name: 'WhatsApp', url: 'https://web.whatsapp.com/', color: '#25d366', glyph: 'chat', kind: 'chat', hosts: ['whatsapp.com', 'whatsapp.net'] },
  { id: 'telegram', name: 'Telegram', url: 'https://web.telegram.org/a/', color: '#2aabee', glyph: 'send', kind: 'chat', hosts: ['telegram.org'] },
  { id: 'slack', name: 'Slack', url: 'https://app.slack.com/client', color: '#611f69', glyph: 'chat', kind: 'chat', hosts: ['slack.com', 'slack-edge.com', 'google.com', 'apple.com'] },
  { id: 'teams', name: 'Microsoft Teams', url: 'https://teams.microsoft.com/', color: '#5b5fc7', glyph: 'chat', kind: 'chat', hosts: ['microsoft.com', 'microsoftonline.com', 'live.com', 'office.com', 'skype.com', 'teams.cloud.microsoft', 'cloud.microsoft'] },
  { id: 'gcal', name: 'Google Calendar', url: 'https://calendar.google.com/calendar/r', color: '#1a73e8', glyph: 'calendar', kind: 'calendar', hosts: ['google.com'] },
  { id: 'outlookcal', name: 'Outlook Calendar', url: 'https://outlook.office.com/calendar/', color: '#0f6cbd', glyph: 'calendar', kind: 'calendar', hosts: ['office.com', 'office365.com', 'microsoft.com', 'microsoftonline.com', 'live.com', 'cloud.microsoft'] },
  { id: 'outlookcal-personal', name: 'Outlook.com Calendar', url: 'https://outlook.live.com/calendar/', color: '#0078d4', glyph: 'calendar', kind: 'calendar', hosts: ['live.com', 'microsoft.com', 'microsoftonline.com', 'office.com'] }
];

const byId = id => CATALOG.find(a => a.id === id) || null;

/** May this app's window show this address, or should it open in the browser? */
function belongs(app, url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  return app.hosts.some(h => host === h || host.endsWith('.' + h));
}

/** Unread count from a page title like "(3) WhatsApp" or "Slack | 2 new items". */
function countFromTitle(title) {
  const m = String(title || '').match(/^\((\d+)\)|\b(\d+)\s+(?:new|unread)\b/i);
  return m ? Number(m[1] || m[2]) : 0;
}

/** A plain Chrome user agent: some sites turn away anything that says Electron. */
function cleanAgent(ua) {
  return String(ua || '').replace(/\s(?:Electron|barid|Barid)\/\S+/g, '');
}

module.exports = { CATALOG, byId, belongs, countFromTitle, cleanAgent };
