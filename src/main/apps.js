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
  { id: 'trello', name: 'Trello', url: 'https://trello.com/', color: '#0079bf', glyph: 'apps', kind: 'app', hosts: ['trello.com', 'atlassian.com', 'atlassian.net'] },
  { id: 'asana', name: 'Asana', url: 'https://app.asana.com/', color: '#f06a6a', glyph: 'apps', kind: 'app', hosts: ['asana.com'] },
  { id: 'todoist', name: 'Todoist', url: 'https://app.todoist.com/app/', color: '#e44332', glyph: 'apps', kind: 'app', hosts: ['todoist.com'] },
  { id: 'gdrive', name: 'Google Drive', url: 'https://drive.google.com/drive/my-drive', color: '#1fa463', glyph: 'folder', kind: 'app', hosts: ['google.com'] },
  { id: 'dropbox', name: 'Dropbox', url: 'https://www.dropbox.com/home', color: '#0061ff', glyph: 'folder', kind: 'app', hosts: ['dropbox.com'] },
  { id: 'notion', name: 'Notion', url: 'https://www.notion.so/', color: '#37352f', glyph: 'apps', kind: 'app', hosts: ['notion.so', 'notion.site'] },
  { id: 'evernote', name: 'Evernote', url: 'https://www.evernote.com/client/web', color: '#00a82d', glyph: 'apps', kind: 'app', hosts: ['evernote.com'] },
  { id: 'feedly', name: 'Feedly', url: 'https://feedly.com/i/my', color: '#2bb24c', glyph: 'apps', kind: 'app', hosts: ['feedly.com'] },
  { id: 'outlookcal-personal', name: 'Outlook.com Calendar', url: 'https://outlook.live.com/calendar/', color: '#0078d4', glyph: 'calendar', kind: 'calendar', hosts: ['live.com', 'microsoft.com', 'microsoftonline.com', 'office.com'] }
];

let customApps = [];

/** Apps the person added themselves (any https site), from settings. */
function setCustomApps(list) {
  customApps = (list || []).filter(a => a && a.id && a.name && /^https:\/\//.test(a.url || '')).map(a => {
    let host = '';
    try { host = new URL(a.url).hostname; } catch { /* filtered above */ }
    return { id: a.id, name: a.name, url: a.url, color: a.color || '#6b7280', glyph: 'apps', kind: 'app', custom: true, hosts: [host] };
  });
}

const allApps = () => [...CATALOG, ...customApps];
const byId = id => allApps().find(a => a.id === id) || null;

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

module.exports = { CATALOG, allApps, setCustomApps, byId, belongs, countFromTitle, cleanAgent };
