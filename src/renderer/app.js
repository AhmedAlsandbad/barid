import { h, fill, icon, logo, avatar, displayName, fmtDate, fmtSize, toast, undoToast, popover, closePopover, extColor } from './util.js';
import { openCompose, handleMailto, buildFromMessage, sigHtml } from './compose.js';
import { parseQuery, buildQuery, queryChips, matchesQuery } from './query.js';
import { applyTheme, palette } from './themes.js';
import { startTour, endTour } from './tour.js';
import { initApps, openApp, closeApp, toggleSide, appInfo, appBadge, appTile, openAppId, sideAppId, refreshAppPanes } from './apps.js';
import { openSettings, openAddAccount, showWelcome, hideWelcome, showShortcuts } from './settings.js';

const api = window.barid;
// set when this window shows one email on its own (opened with a double-click)
const SOLO = (() => {
  try {
    const raw = new URLSearchParams(location.search).get('reader');
    if (!raw) return null;
    const t = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));
    return t && Array.isArray(t.messageIds) && t.messageIds.length ? t : null;
  } catch { return null; }
})();

export const S = {
  accounts: [],
  settings: {},
  view: { kind: 'unified', box: 'inbox' },
  accountFilter: null,
  listFilter: 'all', // all | unread | starred | files | people | newsletters
  subs: null,              // the Subscriptions page: one line per newsletter sender
  subFilter: 'all',        // all | never | done
  subPick: new Set(),
  threads: [],
  messages: {},
  errors: [],
  selected: null,          // thread id
  multi: new Set(),        // thread ids (cmd-click)
  thread: null,            // opened messages (details)
  threadFor: null,
  loading: false,
  folders: {},
  expanded: new Set(),
  query: '',
  searchMode: false,
  searchScope: 'all',      // all | folder, like Outlook's "All folders / Current folder"
  status: {},
  lastSync: 0,
  inboxUnread: 0,
  scheduled: [],
  renderLimit: 200,
  sync: null
};

const BOXES = [
  { box: 'inbox', label: 'Inbox', icon: 'inbox' },
  { box: 'unread', label: 'Unread', icon: 'unread' },
  { box: 'gatekeeper', label: 'Gatekeeper', icon: 'shield' },
  { box: 'flagged', label: 'Starred', icon: 'star' },
  { box: 'todo', label: 'To Do', icon: 'todo' },
  { box: 'toread', label: 'To Read', icon: 'bookOpen' },
  { box: 'snoozed', label: 'Snoozed', icon: 'clock' },
  { box: 'scheduled', label: 'Scheduled', icon: 'sendLater' },
  { box: 'drafts', label: 'Drafts', icon: 'draft' },
  { box: 'sent', label: 'Sent', icon: 'send' },
  { box: 'archive', label: 'Archive', icon: 'archive' },
  { box: 'trash', label: 'Trash', icon: 'trash' },
  { box: 'attachments', label: 'Attachments', icon: 'clip' },
  { box: 'subscriptions', label: 'Subscriptions', icon: 'unsubscribe' }
];
const SPECIAL_ICON = { '\\Inbox': 'inbox', '\\Sent': 'send', '\\Drafts': 'draft', '\\Trash': 'trash', '\\Junk': 'spam', '\\Archive': 'archive', '\\All': 'archive', '\\Flagged': 'star' };

const $ = id => document.getElementById(id);
const acct = id => S.accounts.find(a => a.id === id);

// ---------------------------------------------------------------- data

export async function reloadAccounts() {
  S.accounts = await api.call('listAccounts');
  if (!S.accounts.length) { showWelcome(); renderAll(); return; }
  hideWelcome();
  // every account's folders show open, like Outlook, unless you folded one away
  const folded = new Set(S.settings.collapsedAccounts || []);
  for (const a of S.accounts) if (!folded.has(a.id)) S.expanded.add(a.id);
  renderSidebar();
  refreshToday();
  for (const a of S.accounts) loadFolders(a.id);
  maybeTour();
}

/** The first time there's mail to show, walk through the main features once. */
let tourTimer = null;
export function maybeTour(force = false) {
  if (!force && (S.settings.tourDone || !S.accounts.length)) return;
  clearTimeout(tourTimer);
  tourTimer = setTimeout(() => {
    if (document.querySelector('.overlay, .welcome') && !force) return;
    closeApp();
    startTour(() => api.call('setSettings', { tourDone: true }).catch(() => {}));
  }, force ? 250 : 1500);
}

async function loadFolders(accountId) {
  try {
    S.folders[accountId] = await api.call('folders', accountId);
    S.status[accountId] = { state: 'online' };
  } catch (err) {
    S.status[accountId] = { state: 'error', error: cleanErr(err) };
  }
  renderSidebar();
  refreshToday();
}

// the Today panel follows the counts while nothing is open
function refreshToday() {
  if (!currentThread() && S.multi.size <= 1 && document.querySelector('#reader .today, #reader .reader-empty')) renderReader();
}

export function cleanErr(err) {
  return String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// many changes can arrive at once (a rule, a phone, a full sync): refresh once, then once more if needed
let quietLoad = null;
let quietAgain = false;
function refreshQuietly() {
  if (quietLoad) { quietAgain = true; return; }
  quietLoad = loadView({ silent: true, skipSame: true }).finally(() => {
    quietLoad = null;
    if (quietAgain) { quietAgain = false; refreshQuietly(); }
  });
}

let loadSeq = 0;
export async function loadView({ silent = false, cachedFirst = false, skipSame = false } = {}) {
  const seq = ++loadSeq;
  if (S.searchMode && S.query) return runSearch(S.query);
  if (S.view.kind === 'unified' && S.view.box === 'subscriptions') {
    if (!silent) { S.loading = true; renderListHead(); }
    try { S.subs = await api.call('subscriptions'); } catch (err) { toast(cleanErr(err), { error: true }); S.subs = S.subs || []; }
    S.loading = false; S.threads = []; S.errors = [];
    if (seq === loadSeq) { renderListHead(); renderRows(); }
    return;
  }
  if (S.view.kind === 'unified' && S.view.box === 'scheduled') {
    S.scheduled = await api.call('listScheduled');
    S.threads = []; S.errors = [];
    renderList(); renderSidebar();
    return;
  }
  if (!silent) { S.loading = true; renderListHead(); }
  try {
    if (cachedFirst) {
      const cached = await api.call('loadView', S.view, { cachedOnly: true });
      if (seq === loadSeq && Object.keys(cached.messages).length) applyResult(cached);
    }
    const viewKey = JSON.stringify(S.view);
    const since = skipSame && S.viewSig && S.viewSig.key === viewKey ? S.viewSig.sig : undefined;
    const res = await api.call('loadView', S.view, since ? { since } : {});
    if (seq !== loadSeq) return;
    S.viewSig = res.sig ? { key: viewKey, sig: res.sig } : null;
    // nothing changed since the last look: keep the list as it is, no redraw, no flicker
    if (res.unchanged) { S.lastSync = Date.now(); return; }
    applyResult(res);
    S.lastSync = Date.now();
    // read the newest conversations ahead of time so they open instantly
    api.call('prefetch', visibleThreads().slice(0, 6).map(t => t.latestId)).catch(() => {});
  } catch (err) {
    toast(cleanErr(err), { error: true });
  } finally {
    if (seq === loadSeq) { S.loading = false; renderListHead(); renderSidebarFoot(); }
  }
}

function applyResult(res) {
  S.sync = res.sync || null;
  S.threads = res.threads;
  S.messages = res.messages;
  S.errors = res.errors || [];
  for (const e of S.errors) S.status[e.accountId] = { state: 'error', error: e.error };
  if (S.view.kind === 'unified' && S.view.box === 'inbox') S.inboxUnread = S.threads.reduce((n, t) => n + (t.unread ? 1 : 0), 0);
  refreshToday();
  if (S.selected && !S.threads.find(t => t.id === S.selected)) {
    // the conversation got a new id (new reply) — follow it by its messages
    const prev = S.threadFor;
    const again = prev && S.threads.find(t => t.messageIds.some(id => prev.includes(id)));
    S.selected = again ? again.id : null;
    if (!again) { S.thread = null; S.threadFor = null; renderReader(); }
  }
  renderList();
  renderSidebar();
}

function visibleThreads() {
  let list = S.threads;
  if (S.listFilter === 'unread') list = list.filter(t => t.unread);
  if (S.listFilter === 'starred') list = list.filter(t => t.flagged);
  if (S.listFilter === 'files') list = list.filter(t => t.hasAttachments);
  if (S.listFilter === 'people') list = list.filter(t => (t.category || 'people') === 'people');
  if (S.listFilter === 'newsletters') list = list.filter(t => t.category === 'newsletters');
  if (S.accountFilter && S.view.kind === 'unified') list = list.filter(t => t.accountId === S.accountFilter);
  const pinned = new Set(S.settings.pinnedIds || []);
  if (pinned.size) list = [...list].sort((a, b) => (b.messageIds.some(id => pinned.has(id)) ? 1 : 0) - (a.messageIds.some(id => pinned.has(id)) ? 1 : 0));
  // while typing, narrow what's loaded using the same filters the server search understands (from:, has:attachment …)
  const q = S.query.trim();
  if (q && !S.searchMode) {
    const parts = parseQuery(q);
    list = list.filter(t => t.messageIds.some(id => matchesQuery(S.messages[id], parts)));
  }
  return list;
}

async function runSearch(q) {
  // each search (and each list load) takes a number; an answer that comes back after a newer one started is dropped,
  // so a slow search for Sara can never replace the results for Nadia
  const my = ++loadSeq;
  listEnter();
  S.searchMode = true;
  S.loading = true;
  renderListHead();
  try {
    const here = S.searchScope === 'folder' && !S.person ? folderScope() : null;
    const res = await api.call('search', q, S.person ? null : S.view.kind === 'folder' ? S.view.accountId : S.accountFilter, here ? here.scope : null);
    if (my !== loadSeq || !S.searchMode) return;
    applyResult(res);
    if (!S.person) rememberSearch(q);
  } catch (err) {
    if (my === loadSeq) toast(cleanErr(err), { error: true });
  } finally {
    if (my === loadSeq) {
      S.loading = false;
      renderListHead();
      if (savedSearches().length) renderSidebar();
    }
  }
}

// "This folder" for the folder you're in; boxes like Unread or Starred have no single folder, so only All folders
const BOX_SPECIAL = { inbox: '\\Inbox', sent: '\\Sent', drafts: '\\Drafts', archive: '\\Archive', trash: '\\Trash' };
function folderScope() {
  if (S.view.kind === 'folder') return { scope: { path: S.view.path }, label: S.view.name === 'INBOX' ? 'Inbox' : (S.view.name || S.view.path) };
  if (S.view.kind === 'unified' && BOX_SPECIAL[S.view.box]) return { scope: { special: BOX_SPECIAL[S.view.box] }, label: (BOXES.find(b => b.box === S.view.box) || {}).label };
  return null;
}

function scopeSwitch() {
  const here = folderScope();
  if (!here) return null;
  const pick = to => { if (S.searchScope === to) return; S.searchScope = to; renderList(); runSearch(S.query.trim()); };
  return h('span', { class: 'scope-switch', role: 'group', 'aria-label': 'Where to search' },
    h('button', { class: S.searchScope !== 'folder' ? 'on' : '', 'aria-pressed': String(S.searchScope !== 'folder'), onclick: () => pick('all') }, 'All folders'),
    h('button', { class: S.searchScope === 'folder' ? 'on' : '', 'aria-pressed': String(S.searchScope === 'folder'), title: `Only ${here.label}`, onclick: () => pick('folder') }, here.label));
}

// recent searches show when you click into an empty search box, like Outlook and Mailbird
function recentSearches() { return Array.isArray(S.settings.recentSearches) ? S.settings.recentSearches.filter(x => typeof x === 'string' && x) : []; }
function rememberSearch(q) {
  q = String(q || '').trim();
  if (!q || /^with:/.test(q)) return;
  const list = [q, ...recentSearches().filter(x => x !== q)].slice(0, 8);
  S.settings.recentSearches = list;
  api.call('setSettings', { recentSearches: list }).catch(() => {});
}
function forgetSearch(q) {
  const list = q == null ? [] : recentSearches().filter(x => x !== q);
  S.settings.recentSearches = list;
  api.call('setSettings', { recentSearches: list }).catch(() => {});
}
function showRecent(input) {
  closeSuggest();
  const list = recentSearches();
  if (input.value.trim() || isSubsView()) return;
  const run = q => { closeSuggest(); S.query = q; S.person = null; renderList(); runSearch(q); };
  // ready-made searches: a tap shows what the search box can do, with no words to remember
  const examples = exampleSearches().filter(x => !list.includes(x.q));
  if (!list.length && !examples.length) return;
  const box = h('div', { class: 'search-suggest recent', onmousedown: e => e.preventDefault() },
    list.length ? h('div', { class: 'sg-title sg-title-row' }, h('span', null, 'Recent searches'),
      h('button', { class: 'sg-clear', onclick: () => { forgetSearch(null); closeSuggest(); } }, 'Clear')) : null,
    list.map(q => h('div', { class: 'sg-row sg-recent', onclick: () => run(q) },
      icon('clock'), h('span', { class: 'grow', dir: 'auto' }, q),
      h('button', { class: 'icon-btn sg-x', title: 'Remove from recent searches', 'aria-label': `Remove ${q} from recent searches`, onclick: e => { e.stopPropagation(); forgetSearch(q); showRecent(input); } }, icon('x')))),
    examples.length ? h('div', { class: 'sg-title' }, 'Try a search') : null,
    examples.map(x => h('div', { class: 'sg-row sg-example', onclick: () => run(x.q) },
      icon(x.icon), h('span', { class: 'grow' }, x.label), h('code', { class: 'sg-q', dir: 'ltr' }, x.q))));
  input.closest('.search').appendChild(box);
}

/** A few searches worth a tap: unread from the person who writes most, files this month, starred, unread. */
function exampleSearches() {
  const d = new Date(); const monthStart = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/01`;
  const counts = new Map();
  for (const t of S.threads.slice(0, 400)) {
    const f = (S.messages[t.latestId] || {}).from;
    const a = ((f && f.address) || '').toLowerCase();
    if (a && !S.accounts.some(x => sameAddress(x.email, a)) && !/no-?reply|newsletter|notifications?@/i.test(a)) counts.set(a, { n: (counts.get(a)?.n || 0) + 1, f });
  }
  const top = [...counts.entries()].sort((a, b) => b[1].n - a[1].n)[0];
  return [
    top ? { q: `from:${top[0]} is:unread`, label: `Unread from ${displayName(top[1].f)}`, icon: 'user' } : null,
    { q: `has:attachment after:${monthStart}`, label: 'Files that came this month', icon: 'clip' },
    { q: 'is:starred', label: 'Everything you starred', icon: 'star' },
    { q: 'is:unread', label: 'All unread mail', icon: 'unread' }
  ].filter(Boolean);
}

// the words you searched for, lit up in the results like Outlook does
let termsFor = null, termsCache = [];
function searchTerms() {
  if (termsFor === S.query) return termsCache;
  termsFor = S.query;
  const p = parseQuery(S.query);
  termsCache = [...(p.words || '').split(/\s+/), p.subject, ...p.from].map(w => String(w || '').replace(/"/g, '').trim()).filter(w => w.length > 1 && !/^with:/.test(w)).slice(0, 8);
  return termsCache;
}
function lit(text, terms) {
  text = String(text || '');
  if (!terms.length || !text) return text;
  const esc = terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts = text.split(new RegExp(`(${esc.join('|')})`, 'gi'));
  if (parts.length === 1) return text;
  return parts.map((part, i) => (i % 2 ? h('mark', { class: 'hit' }, part) : part));
}

export function setView(view) {
  closeApp();
  S.renderLimit = 200;
  S.view = view;
  S.selected = null; S.multi.clear(); S.thread = null; S.threadFor = null;
  S.searchMode = false; S.query = ''; S.person = null;
  S.threads = []; S.messages = {};
  S.subPick.clear();
  renderAll();
  listEnter();
  loadView({ cachedFirst: true });
}

// rows slide in one after another when you open a folder or a search, then stay still while mail updates
let listEnterTimer = null;
function listEnter() {
  document.body.classList.add('list-enter');
  clearTimeout(listEnterTimer);
  listEnterTimer = setTimeout(() => document.body.classList.remove('list-enter'), 900);
}

// ---------------------------------------------------------------- sidebar

// ---------------------------------------------------------------- saved searches

function savedSearches() { return Array.isArray(S.settings.savedSearches) ? S.settings.savedSearches.filter(x => x && x.query) : []; }
function isSaved(q) { return savedSearches().some(x => x.query === q); }

async function storeSearches(list) {
  S.settings = { ...S.settings, savedSearches: list };
  renderSidebar(); renderList();
  try { await api.call('setSettings', { savedSearches: list }); } catch (err) { toast(cleanErr(err), { error: true }); }
}

function saveSearch(q) {
  q = String(q || '').trim();
  if (!q || isSaved(q)) return;
  storeSearches([...savedSearches(), { id: 's' + Date.now().toString(36), name: q.slice(0, 60), query: q }].slice(-30));
  toast('Saved. It is in the sidebar under Saved searches.');
}

/** Run a saved search across all inboxes, the same way typing it and pressing Enter would. */
function openSavedSearch(x) {
  closeApp();
  S.renderLimit = 200;
  S.view = { kind: 'unified', box: 'inbox' };
  S.selected = null; S.multi.clear(); S.thread = null; S.threadFor = null;
  S.person = null; S.threads = []; S.messages = {};
  S.subPick.clear();
  S.query = x.query; S.searchMode = true;
  renderAll();
  runSearch(x.query);
}

function savedSearchItem(x) {
  const active = S.searchMode && S.query === x.query && !S.person;
  const item = h('button', { class: 'nav-item saved-search' + (active ? ' active' : ''), title: `${x.query}  ·  right-click to rename or remove`, onclick: () => openSavedSearch(x) },
    icon('search'), h('span', { class: 'label' }, x.name || x.query));
  item.addEventListener('contextmenu', e => {
    e.preventDefault();
    popover(e.currentTarget, [
      { label: 'Rename…', icon: 'compose', run: () => renameSavedSearch(x) },
      { label: 'Remove saved search', icon: 'trash', danger: true, run: () => storeSearches(savedSearches().filter(y => y.id !== x.id)) }
    ]);
  });
  return item;
}

function renameSavedSearch(x) {
  const input = h('input', { class: 'input', value: x.name || x.query, maxlength: 60, spellcheck: false });
  const done = () => { overlay.remove(); };
  const form = h('form', { class: 'sheet folder-sheet saved-sheet', onsubmit: e => {
    e.preventDefault();
    const name = input.value.trim() || x.query;
    storeSearches(savedSearches().map(y => y.id === x.id ? { ...y, name: name.slice(0, 60) } : y));
    done();
  } },
  h('div', { class: 'sheet-head' }, icon('search'), h('h2', null, 'Rename saved search'), h('button', { class: 'icon-btn', type: 'button', title: 'Close', onclick: done }, icon('x'))),
  h('div', { class: 'sheet-body' },
    h('label', { class: 'field' }, h('span', null, 'Name'), input),
    h('div', { class: 'check-line' }, h('span', null, `Searches for: ${x.query}`))),
  h('div', { class: 'sheet-foot' }, h('span', { class: 'grow' }), h('button', { type: 'button', class: 'btn', onclick: done }, 'Cancel'), h('button', { type: 'submit', class: 'btn primary' }, 'Rename')));
  const overlay = h('div', { class: 'overlay', onclick: e => { if (e.target === overlay) done(); } }, form);
  form.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); done(); } });
  document.body.appendChild(overlay);
  setTimeout(() => { input.focus(); input.select(); }, 30);
}

function renderAppsNav() {
  const apps = (S.settings.apps || []).map(appInfo).filter(Boolean);
  return [
    h('h6', null, 'Apps'),
    apps.map(a => {
      const b = appBadge(a.id);
      return h('button', { class: 'nav-item app-item' + (openAppId() === a.id ? ' active' : ''), title: a.name, onclick: () => { openApp(a.id); renderSidebar(); } },
        appTile(a, 18), h('span', { class: 'label' }, a.name), b.count ? h('span', { class: 'count' }, b.count) : b.error ? h('span', { class: 'app-warn', title: b.error }, '!') : null);
    }),
    h('button', { class: 'nav-item', onclick: () => openSettings('apps') }, icon('apps'), h('span', { class: 'label' }, apps.length ? 'Add or remove apps' : 'Add apps like WhatsApp'))
  ];
}

// unread counts give a small bump when they go up, so new mail is easy to spot in a folder
const lastCounts = new Map();
function countBadge(key, n) {
  const before = lastCounts.get(key);
  lastCounts.set(key, n);
  return h('span', { class: 'count' + (before !== undefined && n > before ? ' bump' : '') }, n);
}

function boxItems(names) {
  return BOXES.filter(b => names.includes(b.box)).map(b => {
    const active = S.view.kind === 'unified' && S.view.box === b.box && !(S.searchMode && !S.person && isSaved(S.query));
    const count = b.box === 'inbox' ? S.inboxUnread : b.box === 'scheduled' ? S.scheduled.length : null;
    if (b.box === 'scheduled' && !S.scheduled.length && !active) return null;
    if (b.box === 'gatekeeper' && !(S.settings.gatekeeper && S.settings.gatekeeper.on) && !active) return null;
    const item = h('button', { class: 'nav-item' + (active ? ' active' : ''), dataset: { box: b.box }, onclick: () => setView({ kind: 'unified', box: b.box }) },
      icon(b.icon), h('span', { class: 'label' }, b.label), count ? countBadge('box:' + b.box, count) : null);
    item.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); popover({ x: e.clientX, y: e.clientY }, [{ label: 'New folder…', icon: 'folderPlus', hint: '\u21e7N', run: () => newFolderDialog() }]); });
    return item;
  });
}

function renderSidebar() {
  const sb = $('sidebar');
  if (!sb._menu) {
    sb._menu = true;
    sb.addEventListener('contextmenu', e => {
      if (e.defaultPrevented || e.target.closest('input, textarea')) return;
      e.preventDefault();
      popover({ x: e.clientX, y: e.clientY }, [
        { label: 'New folder…', icon: 'folderPlus', hint: '\u21e7N', run: () => newFolderDialog() },
        { label: 'Rules…', icon: 'rules', run: () => openSettings('rules') }
      ]);
    });
  }
  fill(sb, 
    h('div', { class: 'sidebar-top drag' }),
    h('button', { class: 'compose-btn', onclick: () => openCompose({ mode: 'new' }) }, icon('compose'), 'New message'),
    h('nav', { class: 'nav' },
      h('h6', null, 'Favourites'),
      boxItems(['inbox', 'unread', 'flagged', 'todo', 'toread', 'drafts', 'sent']),
      favoriteFolders().length ? favoriteFolders().map(({ a, f }) => folderNavItem(a, f, true)) : null,
      h('h6', null, 'Accounts'),
      S.accounts.map(renderAccountNav),
      h('button', { class: 'nav-item', onclick: () => openAddAccount() }, icon('plus'), h('span', { class: 'label' }, 'Add account')),
      h('button', { class: 'nav-more', onclick: () => { S.moreOpen = !S.moreOpen; renderSidebar(); } },
        icon(S.moreOpen ? 'down' : 'chevron'), h('span', null, 'More')),
      S.moreOpen ? boxItems(['gatekeeper', 'snoozed', 'scheduled', 'archive', 'trash', 'attachments', 'subscriptions']) : null,
      h('button', { class: 'nav-item', dataset: { box: 'contacts' }, onclick: () => openContacts() }, icon('book'), h('span', { class: 'label' }, 'Contacts')),
      (S.settings.snippets || []).length ? [
        h('h6', null, 'Snippets'),
        (S.settings.snippets || []).map(sn => h('button', { class: 'nav-item', title: sn.subject || sn.name, onclick: () => openCompose({
          mode: 'new',
          restore: { to: (sn.to || '').split(',').map(x => x.trim()).filter(Boolean).map(address => ({ address })), cc: [], bcc: [], subject: sn.subject || '', bodyHtml: '<div>' + String(sn.body || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>') + '</div>' }
        }) }, icon('draft'), h('span', { class: 'label' }, sn.name)))
      ] : null,
      savedSearches().length ? [
        h('h6', null, 'Saved searches'),
        savedSearches().map(savedSearchItem)
      ] : null,
      renderAppsNav()
    ),
    autoReplyBar(),
    h('div', { class: 'sidebar-foot', id: 'sidebarFoot' })
  );
  renderSidebarFoot();
}

/** What to do about an account error, as a button: the right fix for the kind of problem. */
export function fixFor(error, accountId) {
  const e = String(error || '');
  if (/password|rejected|sign in|signed out|token|expired|app password/i.test(e)) return { label: 'Sign in again', run: () => openSettings('accounts', accountId) };
  if (/connection|internet|did not answer|find that mail server|offline|refused|network/i.test(e)) {
    return { label: 'Try again', run: async () => { toast('Trying again…'); await api.call('reconnect').catch(() => {}); refresh(); } };
  }
  if (/certificate/i.test(e)) return { label: 'Check server settings', run: () => openSettings('accounts', accountId) };
  return { label: 'Fix', run: () => openSettings('accounts', accountId) };
}

function fixButton(error, accountId) {
  const f = fixFor(error, accountId);
  return h('button', { class: 'link-btn', onclick: e => { e.stopPropagation(); f.run(); } }, f.label);
}

function renderAccountNav(a) {
  const open = S.expanded.has(a.id);
  const st = S.status[a.id] || a.status || {};
  const folders = S.folders[a.id] || [];
  const inbox = folders.find(f => f.specialUse === '\\Inbox');
  const isActive = p => S.view.kind === 'folder' && S.view.accountId === a.id && S.view.path === p;
  return [
    h('button', {
      class: 'nav-item' + (open ? ' open' : ''), title: a.email,
      onclick: () => {
        open ? S.expanded.delete(a.id) : S.expanded.add(a.id);
        if (!open && !S.folders[a.id]) loadFolders(a.id);
        renderSidebar();
        const folded = S.accounts.filter(x => !S.expanded.has(x.id)).map(x => x.id);
        S.settings = { ...S.settings, collapsedAccounts: folded };
        api.call('setSettings', { collapsedAccounts: folded }).catch(() => {});
      }
    },
    icon('chevron', 'chev'), h('span', { class: 'dot acct-dot', style: { background: a.color } }),
    h('span', { class: 'label acct-label' }, h('span', { class: 'acct-name' }, a.label || a.email.split('@')[0]),
      a.label && a.label !== a.email ? h('span', { class: 'acct-mail' }, a.email) : null),
    st.state === 'error' ? h('span', { class: 'acct-err', title: st.error }, '!') : (inbox && inbox.unseen ? countBadge('acct:' + a.id, inbox.unseen) : null)),
    open && folders.length > 8 ? h('div', { class: 'folder-filter' },
      h('input', { class: 'input', placeholder: 'Find a folder…', value: S.folderFilter?.[a.id] || '',
        oninput: e => { S.folderFilter = { ...(S.folderFilter || {}), [a.id]: e.target.value }; renderSidebar();
          const el = document.querySelector(`.folder-filter input[data-acct="${a.id}"]`); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } },
        dataset: { acct: a.id } })) : null,
    open ? folders.filter(f => {
      const q = String(S.folderFilter?.[a.id] || '').trim().toLowerCase();
      return !q || folderLabel(f).toLowerCase().includes(q) || f.path.toLowerCase().includes(q);
    }).map(f => folderNavItem(a, f)) : null,
    open && st.state === 'error' ? h('div', { class: 'acct-err', style: { padding: '2px 12px 6px 32px' } }, st.error, ' ', fixButton(st.error, a.id)) : null
  ];
}

function folderMeta(accountId, path) {
  return (S.settings.folderMeta || {})[accountId + '|' + path] || {};
}

function favoriteFolders() {
  const out = [];
  for (const a of S.accounts) {
    for (const f of S.folders[a.id] || []) {
      if (folderMeta(a.id, f.path).fav) out.push({ a, f });
    }
  }
  return out;
}

function folderNavItem(a, f, inFavorites = false) {
  const meta = folderMeta(a.id, f.path);
  const active = S.view.kind === 'folder' && S.view.accountId === a.id && S.view.path === f.path;
  const item = h('button', {
    class: 'nav-item' + (inFavorites ? '' : ' sub') + (active ? ' active' : ''),
    style: !inFavorites && f.depth ? { paddingLeft: 32 + f.depth * 12 + 'px' } : null,
    title: `${folderLabel(f)} · ${a.email}${f.total ? ` · ${f.total.toLocaleString()} emails` : ''}${f.unseen ? ` · ${f.unseen} unread` : ''}`,
    onclick: () => setView({ kind: 'folder', accountId: a.id, path: f.path, name: f.name })
  },
  meta.color ? h('span', { class: 'dot', style: { background: meta.color } }) : icon(SPECIAL_ICON[f.specialUse] || 'folder'),
  h('span', { class: 'label' }, folderLabel(f) + (inFavorites && S.accounts.length > 1 ? ` · ${a.label || a.email}` : '')),
  f.unseen && f.specialUse !== '\\Sent' && f.specialUse !== '\\Trash' ? countBadge('f:' + a.id + '|' + f.path, f.unseen) : null);
  item.addEventListener('contextmenu', e => { e.preventDefault(); folderMenu(e.currentTarget, a, f); });
  item.addEventListener('dragover', e => { e.preventDefault(); item.classList.add('drop-target'); });
  item.addEventListener('dragleave', () => item.classList.remove('drop-target'));
  item.addEventListener('drop', async e => {
    e.preventDefault();
    item.classList.remove('drop-target');
    try {
      const data = JSON.parse(e.dataTransfer.getData('application/x-barid-threads') || '{}');
      if (!data.ids || !data.ids.length) return;
      if (data.accountId === a.id) undoable(`Moved to ${folderLabel(f)}`, await api.call('moveTo', data.ids, f.path));
      else { await api.call('copyToAccount', data.ids, a.id, f.path, true); toast(`Moved to ${folderLabel(f)}`); }
      loadView({ silent: true });
    } catch (err) { toast(cleanErr(err), { error: true }); }
  });
  return item;
}

function folderMenu(anchor, a, f) {
  const meta = folderMeta(a.id, f.path);
  const key = a.id + '|' + f.path;
  const setMeta = async patch => {
    await api.call('setSettings', { folderMeta: { ...(S.settings.folderMeta || {}), [key]: { ...meta, ...patch } } });
    renderSidebar();
  };
  const colors = ['#e4574d', '#d9a83c', '#9db89a', '#5b8def', '#9b7ede', '#e07bb0', ''];
  popover(anchor, [
    { label: meta.fav ? 'Remove from Favourites' : 'Add to Favourites', icon: 'star', run: () => setMeta({ fav: !meta.fav }) },
    { label: 'New folder…', icon: 'folderPlus', run: () => newFolderDialog({ accountId: a.id }) },
    f.unseen ? { label: 'Mark all as read', icon: 'mailOpen', run: async () => {
      try { await api.call('markFolderRead', a.id, f.path); toast(`Everything in ${folderLabel(f)} is read`); await reloadFolders(); loadView({ silent: true }); }
      catch (err) { toast(cleanErr(err), { error: true }); }
    } } : null,
    ['\\Trash', '\\Junk'].includes(f.specialUse) ? { label: `Empty ${f.specialUse === '\\Trash' ? 'Trash' : 'Junk'}…`, icon: 'trash', run: async () => {
      const what = f.specialUse === '\\Trash' ? 'Trash' : 'Junk';
      if (!(await api.confirm(`Empty ${what}?`, `Everything in ${what} for ${a.email} is deleted for good.`, `Empty ${what}`))) return;
      try { const n = await api.call('emptyFolder', a.id, f.path); toast(`${what} emptied (${n} message${n === 1 ? '' : 's'})`); await reloadFolders(); loadView({ silent: true }); }
      catch (err) { toast(cleanErr(err), { error: true }); }
    } } : null,
    !f.specialUse && f.path !== 'INBOX' ? { label: 'Rename…', icon: 'compose', run: () => renameFolderDialog(a, f) } : null,
    !f.specialUse && f.path !== 'INBOX' ? { label: 'Delete folder…', icon: 'trash', run: async () => {
      if (!(await api.confirm(`Delete “${folderLabel(f)}”?`, 'The folder and every email in it are deleted from the server. This can\u2019t be undone.', 'Delete folder'))) return;
      try {
        await api.call('deleteFolder', a.id, f.path);
        toast(`Folder “${folderLabel(f)}” deleted`);
        if (S.view.kind === 'folder' && S.view.accountId === a.id && S.view.path === f.path) setView({ kind: 'unified', box: 'inbox' });
        await reloadFolders();
      } catch (err) { toast(cleanErr(err), { error: true }); }
    } } : null,
    '-',
    { title: 'Folder colour' },
    { el: h('div', { style: { display: 'flex', gap: '6px', padding: '2px 4px' } },
      colors.map(c => h('button', {
        title: c || 'No colour',
        style: { width: '20px', height: '20px', borderRadius: '50%', border: '1px solid var(--border)', background: c || 'transparent', cursor: 'pointer' },
        onclick: () => { closePopover(); setMeta({ color: c }); }
      }))) }
  ], { width: 220 });
}

async function reloadFolders() {
  await Promise.all(S.accounts.map(a => loadFolders(a.id)));
  renderSidebar();
}

function renameFolderDialog(a, f) {
  if (document.querySelector('.folder-sheet')) return;
  const nameInput = h('input', { class: 'input', value: f.name || folderLabel(f), maxLength: 120, spellcheck: false, dir: 'auto' });
  const err = h('div', { class: 'form-error hidden' });
  const parent = f.delimiter && f.path.includes(f.delimiter) ? f.path.slice(0, f.path.lastIndexOf(f.delimiter) + 1) : '';
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const form = h('form', { class: 'sheet folder-sheet', onsubmit: async e => {
    e.preventDefault();
    const name = nameInput.value.trim();
    if (!name || name === (f.name || folderLabel(f))) return close();
    try {
      await api.call('renameFolder', a.id, f.path, parent + name);
      const metas = { ...(S.settings.folderMeta || {}) };
      const oldKey = a.id + '|' + f.path;
      if (metas[oldKey]) { metas[a.id + '|' + parent + name] = metas[oldKey]; delete metas[oldKey]; await api.call('setSettings', { folderMeta: metas }); }
      close();
      toast(`Renamed to \u201c${name}\u201d`);
      if (S.view.kind === 'folder' && S.view.accountId === a.id && S.view.path === f.path) setView({ kind: 'folder', accountId: a.id, path: parent + name, name });
      await reloadFolders();
    } catch (x) { err.textContent = cleanErr(x); err.classList.remove('hidden'); }
  } },
  h('div', { class: 'sheet-head' }, icon('folder'), h('h2', null, 'Rename folder'), h('button', { class: 'icon-btn', type: 'button', title: 'Close', onclick: close }, icon('x'))),
  h('div', { class: 'sheet-body' }, nameInput, err),
  h('div', { class: 'sheet-foot' }, h('span', { class: 'grow' }), h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'), h('button', { type: 'submit', class: 'btn primary' }, 'Rename')));
  const overlay = h('div', { class: 'overlay' }, form);
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });
  document.body.appendChild(overlay);
  document.addEventListener('keydown', onKey, true);
  setTimeout(() => { nameInput.focus(); nameInput.select(); }, 40);
}

// ---------------------------------------------------------------- new folder

/**
 * Make a folder: pick the account and where it goes, name it, done. When emails are passed,
 * they move into the new folder right away.
 */
export async function newFolderDialog({ accountId, threads, onMade } = {}) {
  if (!S.accounts.length) return;
  if (document.querySelector('.folder-sheet')) return;
  let account = accountId || (threads && threads[0] && threads[0].accountId) || (S.view.kind === 'folder' && S.view.accountId) || S.accountFilter || S.accounts[0].id;
  const nameInput = h('input', { class: 'input', placeholder: 'Folder name, like Clients or Receipts', maxLength: 120, spellcheck: false, dir: 'auto' });
  const accountSel = h('select', { class: 'input' }, S.accounts.map(a => h('option', { value: a.id, selected: a.id === account }, a.label || a.email)));
  const parentSel = h('select', { class: 'input' });
  const fav = h('input', { type: 'checkbox', checked: true });
  const err = h('div', { class: 'field-err' });
  const createBtn = h('button', { class: 'btn primary', type: 'submit' }, threads ? `Create and move ${threads.length === 1 ? 'the email' : threads.length + ' emails'}` : 'Create folder');
  const fillParents = async () => {
    if (!S.folders[account]) await loadFolders(account);
    const list = (S.folders[account] || []).filter(f => !f.specialUse || f.specialUse === '\\Inbox');
    fill(parentSel, h('option', { value: '' }, 'Top level'), list.map(f => h('option', { value: f.path }, ' '.repeat(f.depth || 0) + folderLabel(f))));
  };
  accountSel.onchange = () => { account = accountSel.value; fillParents(); };
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = e => { if (e.key === 'Escape' && !document.querySelector('.popover')) { e.stopPropagation(); close(); } };
  const form = h('form', { class: 'sheet folder-sheet', onsubmit: async e => {
    e.preventDefault();
    const name = nameInput.value.trim();
    const all = S.folders[account] || [];
    const parent = all.find(f => f.path === parentSel.value);
    const delim = (parent && parent.delimiter) || (all.find(f => f.delimiter) || {}).delimiter || '/';
    const sameLevel = all.filter(f => parent ? f.path.startsWith(parent.path + delim) && (f.depth || 0) === (parent.depth || 0) + 1 : !(f.depth || 0));
    const problem = !name ? 'Give the folder a name.'
      : name.includes(delim) ? `A folder name can't have "${delim}" in it.`
        : sameLevel.some(f => String(f.name).toLowerCase() === name.toLowerCase()) ? 'There is already a folder with this name here.' : '';
    if (problem) { err.textContent = problem; nameInput.focus(); return; }
    err.textContent = '';
    createBtn.disabled = true; createBtn.textContent = 'Creating…';
    try {
      const list = await api.call('createFolder', account, parent ? parent.path + delim + name : name);
      const made = (list || []).find(f => String(f.name).toLowerCase() === name.toLowerCase() && (!parent || f.path.startsWith(parent.path)))
        || { path: parent ? parent.path + delim + name : name, name };
      if (fav.checked) await api.call('setSettings', { folderMeta: { ...(S.settings.folderMeta || {}), [account + '|' + made.path]: { ...folderMeta(account, made.path), fav: true } } });
      close();
      S.expanded.add(account);
      await loadFolders(account);
      renderSidebar();
      if (onMade) { onMade(made); return; }
      if (threads && threads.length) {
        removeThreads(threads);
        try {
          if (threads[0].accountId === account) undoable(`Moved to ${name}`, await api.call('moveTo', idsOf(threads), made.path));
          else { await api.call('copyToAccount', idsOf(threads), account, made.path, true); toast(`Moved to ${name}`); }
        } catch (er) { toast(cleanErr(er), { error: true }); loadView({ silent: true }); }
      } else toast(`Folder “${name}” is ready. Drag emails onto it, or press V to move.`);
    } catch (er) {
      err.textContent = cleanErr(er);
      createBtn.disabled = false; createBtn.textContent = 'Create folder';
    }
  } },
  h('div', { class: 'sheet-head' }, icon('folderPlus'), h('h2', null, 'New folder'), h('button', { class: 'icon-btn', type: 'button', title: 'Close', onclick: close }, icon('x'))),
  h('div', { class: 'sheet-body' },
    h('label', { class: 'field' }, h('span', null, 'Name'), nameInput),
    S.accounts.length > 1 ? h('label', { class: 'field' }, h('span', null, 'Account'), accountSel) : null,
    h('label', { class: 'field' }, h('span', null, 'Inside'), parentSel),
    h('label', { class: 'check-line' }, fav, h('span', null, 'Show it in Favourites at the top of the sidebar')),
    err),
  h('div', { class: 'sheet-foot' }, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), createBtn));
  const overlay = h('div', { class: 'overlay' }, form);
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  nameInput.focus();
  await fillParents();
}

function folderLabel(f) {
  if (f.specialUse === '\\Inbox') return 'Inbox';
  if (f.specialUse === '\\All') return 'All Mail';
  return f.name;
}

/** Outlook's reminder that automatic replies are on, with a one-click way out. */
function autoReplyBar() {
  const ar = S.settings.autoReply || {};
  if (!ar.on) return null;
  const waiting = ar.start && Date.now() < ar.start;
  const over = ar.end && Date.now() > ar.end;
  const when = waiting ? `Start ${fmtDate(ar.start)}` : ar.end ? (over ? 'Ended' : `Until ${fmtDate(ar.end)}`) : 'Until you turn it off';
  return h('div', { class: 'autoreply-bar' + (over ? ' over' : '') },
    h('button', { class: 'ar-text', title: 'Change your automatic reply', onclick: () => openSettings('autoreply') }, icon('reply'),
      h('span', null, h('b', null, 'Out of office on'), h('small', null, when))),
    h('button', { class: 'btn small', onclick: async () => {
      const next = await api.call('setSettings', { autoReply: { on: false } });
      S.settings = next; renderSidebar(); toast('Automatic replies are off');
    } }, 'Turn off'));
}

function renderSidebarFoot() {
  const foot = $('sidebarFoot');
  if (!foot) return;
  fill(foot, 
    h('button', { class: 'icon-btn', title: 'Settings (⌘,)', onclick: () => openSettings() }, icon('settings')),
    h('button', { class: 'icon-btn refresh-btn' + (S.loading || S.refreshingAll ? ' spinning' : ''), title: 'Check for new mail', onclick: () => refresh() }, icon('refresh')),
    syncNote()
  );
  const u = S.update || {};
  if (u.state === 'ready') {
    foot.append(h('button', { class: 'update-pill', title: 'A new version of Barid is ready', onclick: () => window.barid.update.install() }, icon('sparkle'), 'Restart to update'));
  } else if (u.state === 'downloading') {
    foot.append(h('span', { class: 'update-pill quiet', title: 'Downloading the new version' }, `Updating ${Math.round((u.progress || 0) * 100)}%`));
  }
}

// what the bottom of the sidebar says while every folder is brought up to date, like Outlook's status bar
function syncNote() {
  const p = S.folderSync;
  if (p && p.running && p.total) {
    const pct = Math.round((p.done / p.total) * 100);
    return h('span', { class: 'sync-note folders-sync', title: `Updating ${p.folder}` },
      h('span', { class: 'sync-line', dir: 'auto' }, `Updating ${p.folder}\u2026 ${p.done + 1} of ${p.total}`),
      h('span', { class: 'sync-bar' }, h('i', { style: { width: pct + '%' } })));
  }
  if (S.loading) return h('span', { class: 'sync-note' }, 'Checking mail\u2026');
  if (S.refreshingAll) return h('span', { class: 'sync-note' }, 'Updating every folder\u2026');
  if (p && !p.running && p.at && Date.now() - p.at < 60000) return h('span', { class: 'sync-note ok' }, icon('check'), 'All folders are up to date');
  return h('span', { class: 'sync-note' }, S.lastSync ? `Updated ${fmtDate(S.lastSync)}` : '');
}

async function checkForUpdates() {
  const st = await window.barid.update.check();
  const msg = { current: 'Barid is up to date.', unsupported: 'Updates work in the installed Mac app.', ready: 'A new version is ready. Restart Barid to use it.', downloading: 'Downloading the new version…', error: `Couldn't check for updates: ${st.error || 'unknown error'}` }[st.state];
  if (msg) toast(msg);
}

// ---------------------------------------------------------------- list

function viewTitle() {
  if (S.person) return 'Email with ' + String(S.person.name || S.person.address).split(/[\s@]/)[0];
  if (S.searchMode) return 'Search';
  if (S.view.kind === 'folder') return S.view.name === 'INBOX' ? 'Inbox' : (S.view.name || S.view.path);
  return (BOXES.find(b => b.box === S.view.box) || {}).label || 'Inbox';
}

/** Empty Trash or Junk, from the list header: every account in the unified box, or this account's folder. */
function emptyButton() {
  if (!S.threads.length || S.searchMode) return null;
  let what, run;
  if (S.view.kind === 'unified' && (S.view.box === 'trash' || S.view.box === 'junk')) {
    what = S.view.box === 'trash' ? 'Trash' : 'Junk';
    run = () => api.call('emptyBox', S.view.box);
  } else if (S.view.kind === 'folder') {
    const f = (S.folders[S.view.accountId] || []).find(x => x.path === S.view.path);
    if (!f || !['\\Trash', '\\Junk'].includes(f.specialUse)) return null;
    what = f.specialUse === '\\Trash' ? 'Trash' : 'Junk';
    run = () => api.call('emptyFolder', S.view.accountId, f.path);
  } else return null;
  return h('button', { class: 'btn small danger', onclick: async () => {
    const where = S.view.kind === 'unified' && S.accounts.length > 1 ? `, in every account,` : '';
    if (!(await api.confirm(`Empty ${what}?`, `Everything in ${what}${where} is deleted for good.`, `Empty ${what}`))) return;
    try { const n = await run(); toast(`${what} emptied (${n} message${n === 1 ? '' : 's'})`); loadView({ silent: true }); reloadFolders(); }
    catch (e) { toast(cleanErr(e), { error: true }); }
  } }, `Empty ${what}`);
}

function renderListHead() {
  const head = $('listHead');
  if (!head) return renderList();
  const sub = S.view.kind === 'folder' ? (acct(S.view.accountId) || {}).label : (S.accounts.length > 1 ? 'All accounts' : '');
  fill(head, 
    h('h1', null, viewTitle(), sub ? h('span', { class: 'sub' }, sub) : null),
    S.settings.calendarApp && appInfo(S.settings.calendarApp) ? h('button', { class: 'icon-btn' + (sideAppId() ? ' active' : ''), title: (sideAppId() ? 'Hide ' : 'Show ') + appInfo(S.settings.calendarApp).name + ' beside your mail', onclick: () => { toggleSide(S.settings.calendarApp); renderListHead(); } }, icon('calendar')) : null,
    emptyButton(),
    (() => {
      // only what the list shows: with a filter on (Files, Unread, a search) the rest stays as it is
      if (S.searchMode) return null;
      const shown = visibleThreads().filter(t => t.unread);
      if (!shown.length) return null;
      const narrowed = shown.length !== S.threads.filter(t => t.unread).length;
      const label = narrowed ? `Mark ${shown.length} as read` : 'Mark all read';
      return h('button', { class: 'btn small', title: narrowed ? `Mark the ${shown.length} unread conversation${shown.length === 1 ? '' : 's'} shown as read` : 'Mark every conversation here as read', onclick: () => act('read', shown) }, label);
    })(),
    h('button', { class: 'icon-btn refresh-btn' + (S.loading || S.refreshingAll ? ' spinning' : ''), title: 'Check for new mail', onclick: () => refresh() }, icon('refresh'))
  );
  const bar = $('loadingBar');
  if (bar) bar.classList.toggle('hidden', !S.loading);
}

export function dayLabel(ts) {
  const d = new Date(ts), now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, now)) return 'Today';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (same(d, y)) return 'Yesterday';
  if (now - d < 7 * 864e5) return 'This week';
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'long' });
  return String(d.getFullYear());
}

function renderList() {
  const pane = $('listPane');
  const threads = visibleThreads();
  const searchInput = h('input', {
    id: 'searchInput', placeholder: isSubsView() ? 'Find a newsletter' : 'Search mail or a person', value: S.query, spellcheck: false,
    oninput: e => {
      S.query = e.target.value; S.person = null;
      clearBtn.hidden = !S.query; // the clear button shows with the first letter, not after a redraw
      clearTimeout(typingTimer);
      if (!S.query) { S.searchMode = false; showRecent(e.target); loadView({ silent: true }); return; }
      // changing the words after Enter leaves the old results: the list narrows the mail again until the next Enter
      if (S.searchMode) { S.searchMode = false; loadView({ silent: true }); }
      // the list filters and people are looked up once typing pauses; only the first screenful is redrawn
      // a short wait on a big mailbox, almost none on a small one
      typingTimer = setTimeout(() => { S.renderLimit = 200; renderRows(); $('list') && ($('list').scrollTop = 0); suggestSenders(e.target); }, S.threads.length > 1500 ? 120 : 25);
    },
    onfocus: e => showRecent(e.target),
    onblur: () => setTimeout(closeSuggest, 150),
    onkeydown: e => {
      if (e.key === 'Enter' && S.query.trim() && !isSubsView()) { closeSuggest(); runSearch(S.query.trim()); }
      if (e.key === 'Escape') { clearSearch(); e.target.blur(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); e.target.blur(); move(1); }
    }
  });
  const clearBtn = h('button', { class: 'icon-btn clear', title: 'Clear search', 'aria-label': 'Clear search', hidden: !S.query, onclick: clearSearch }, icon('x'));
  fill(pane, 
    h('div', { class: 'loading-bar' + (S.loading ? '' : ' hidden'), id: 'loadingBar' }),
    h('div', { class: 'list-head drag', id: 'listHead' }),
    h('div', { class: 'search' }, icon('search'), searchInput, clearBtn,
      isSubsView() ? null : h('button', { class: 'icon-btn search-opts' + (S.searchMode && !S.person ? ' on' : ''), title: 'Search options: pick a sender, leave one out, dates, files', onclick: e => searchPanel(e.currentTarget) }, icon('sliders'))),
    S.person ? null : filterRow(),
    S.person ? personCard()
      : S.searchMode ? h('div', { class: 'filters search-chips' }, scopeSwitch(), searchChips(), h('span', { class: 'result-count' }, `${threads.length} result${threads.length === 1 ? '' : 's'}`),
        isSaved(S.query.trim()) ? h('span', { class: 'chip saved-chip' }, icon('check'), 'Saved')
          : h('button', { class: 'chip save-search', title: 'Keep this search in the sidebar', onclick: () => saveSearch(S.query) }, icon('star'), 'Save search')) : null,
    !navigator.onLine ? h('div', { class: 'banner' }, icon('info'), h('span', null, 'You are offline. Your mail is still here, and Barid catches up when you are back online.'), fixButton('offline', null)) :
    S.errors.length ? h('div', { class: 'banner' }, icon('spam'),
      h('span', null, S.errors.length === 1 ? `${(acct(S.errors[0].accountId) || {}).label || 'An account'}: ${S.errors[0].error}` : `${S.errors.length} accounts could not be checked: ${S.errors.map(e => (acct(e.accountId) || {}).label || 'an account').join(', ')}.`),
      fixButton(S.errors[0].error, S.errors[0].accountId)) : null,
    h('div', { class: 'list', id: 'list', role: 'listbox', 'aria-label': 'Conversations', onwheel: onListWheel, onscroll: e => {
      const el = e.currentTarget;
      if (el.scrollTop > 0) pull.lastScroll = Date.now();
    } })
  );
  renderListHead();
  renderRows();
  // a redraw while Barid is checking keeps the envelope where it was
  if (pull.state && pull.state !== 'leaving') { pull.el = null; drawPull(pull.state, pull.message); }
}

let typingTimer = 0;
function clearSearch() {
  clearTimeout(typingTimer);
  S.renderLimit = 200;
  if (S.person) S.listFilter = '';
  S.query = ''; S.searchMode = false; S.person = null;
  renderList();
  if (savedSearches().length) renderSidebar();
  loadView({ silent: true });
}

// ---------------------------------------------------------------- search: pick a sender, or leave one out

function searchFor(parts) {
  const q = buildQuery(parts);
  closeSuggest(); closePopover();
  if (!q) { clearSearch(); return; }
  S.query = q; S.person = null;
  renderList();
  runSearch(q);
}

// each part of the search is a chip you can take off on its own
function searchChips() {
  const parts = parseQuery(S.query);
  return queryChips(parts).map(c => h('span', { class: 'chip on q-chip' + (c.kind === 'not' ? ' not' : '') },
    c.kind === 'not' ? icon('userX') : c.kind === 'from' ? icon('user') : null, h('span', { dir: 'auto' }, c.label),
    h('button', { class: 'chip-x', title: 'Take this off the search', onclick: () => { const next = parseQuery(S.query); c.drop(next); searchFor(next); } }, icon('x'))));
}

let suggestSeq = 0;
function closeSuggest() { document.querySelector('.search-suggest')?.remove(); }
// while you type a name, offer the people it matches: search their mail, or leave them out
async function suggestSenders(input) {
  const text = input.value.trim();
  const seq = ++suggestSeq;
  if (text.length < 2 || /:/.test(text) || isSubsView()) { closeSuggest(); return; }
  let people = [];
  try { people = await api.call('suggestContacts', text); } catch { people = []; }
  if (seq !== suggestSeq || document.activeElement !== input) return;
  closeSuggest();
  if (!people.length) return;
  const parts = parseQuery(S.query.replace(text, '').trim());
  const pick = (address, not) => { const next = { ...parts, words: '' }; (not ? next.notFrom : next.from).push(address); searchFor(next); };
  const box = h('div', { class: 'search-suggest', onmousedown: e => e.preventDefault() },
    h('button', { class: 'sg-row sg-words', onclick: () => { closeSuggest(); runSearch(S.query.trim()); } }, icon('search'), h('span', { class: 'grow', dir: 'auto' }, `Search for \u201c${text}\u201d`), h('kbd', null, '\u21b5')),
    h('div', { class: 'sg-title' }, 'People'),
    people.slice(0, 6).map(p => h('div', { class: 'sg-row sg-person', onclick: () => pick(p.address, false) },
      avatar(p, 26),
      h('div', { class: 'grow sg-who' }, h('b', { dir: 'auto' }, p.name || p.address), p.name ? h('span', null, p.address) : null),
      h('button', { class: 'sg-btn', title: `Only email from ${p.name || p.address}`, onclick: e => { e.stopPropagation(); pick(p.address, false); } }, icon('user'), 'From'),
      h('button', { class: 'sg-btn not', title: `Everything except email from ${p.name || p.address}`, onclick: e => { e.stopPropagation(); pick(p.address, true); } }, icon('userX'), 'Not from'))));
  input.closest('.search').appendChild(box);
}

// the options panel: every part of a search as a field, like Outlook's search filters
function searchPanel(anchor) {
  closeSuggest();
  const parts = parseQuery(S.searchMode && !S.person ? S.query : '');
  const people = (kind, list) => {
    const wrap = h('div', { class: 'sp-people' });
    const inputEl = h('input', { class: 'input', placeholder: kind === 'notFrom' ? 'Leave out a sender' : 'Name or address', spellcheck: false });
    const draw = () => {
      fill(wrap, list.map((v, i) => h('span', { class: 'chip on q-chip' + (kind === 'notFrom' ? ' not' : '') }, h('span', null, v),
        h('button', { class: 'chip-x', type: 'button', title: `Remove ${v}`, onclick: () => { list.splice(i, 1); draw(); } }, icon('x')))), inputEl);
    };
    const add = v => { v = v.trim(); if (v && !list.includes(v)) list.push(v); inputEl.value = ''; draw(); inputEl.focus(); };
    const dl = h('datalist', { id: 'sp-' + kind });
    inputEl.setAttribute('list', 'sp-' + kind);
    inputEl.addEventListener('input', async () => {
      const t = inputEl.value.trim();
      if (t.length < 2) return;
      const found = await api.call('suggestContacts', t).catch(() => []);
      fill(dl, found.map(p => h('option', { value: p.address }, p.name || '')));
      if (found.some(p => p.address === t)) add(t);
    });
    inputEl.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ',') && inputEl.value.trim()) { e.preventDefault(); add(inputEl.value); } });
    draw();
    return h('div', null, wrap, dl);
  };
  const from = [...parts.from], notFrom = [...parts.notFrom], to = [...parts.to];
  const subject = h('input', { class: 'input', value: parts.subject, placeholder: 'Words in the subject', dir: 'auto' });
  const words = h('input', { class: 'input', value: parts.words, placeholder: 'Words anywhere in the email', dir: 'auto' });
  const box = (label, on) => { const c = h('input', { type: 'checkbox', checked: on }); return [c, h('label', { class: 'sp-check' }, c, label)]; };
  const [files, filesEl] = box('Has files', parts.hasAttachment);
  const [unread, unreadEl] = box('Unread', parts.unread);
  const [starred, starredEl] = box('Starred', parts.starred);
  const after = h('input', { class: 'input', type: 'date', value: parts.after });
  const before = h('input', { class: 'input', type: 'date', value: parts.before });
  const row = (label, el) => h('div', { class: 'sp-row' }, h('span', { class: 'sp-k' }, label), el);
  // Outlook's "Folders": all mail, or just the folder you're in
  const here = folderScope();
  const where = here ? h('select', { class: 'input' },
    h('option', { value: 'all', selected: S.searchScope !== 'folder' }, 'All folders'),
    h('option', { value: 'folder', selected: S.searchScope === 'folder' }, `Only ${here.label}`)) : null;
  // quick dates, so nobody has to type them
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const presetDays = (days, label) => h('button', { class: 'chip', type: 'button', onclick: () => {
    if (days == null) { after.value = ''; before.value = ''; return; }
    const d = days === 'year' ? new Date(new Date().getFullYear(), 0, 1) : new Date(Date.now() - days * 864e5);
    after.value = ymd(d); before.value = '';
  } }, label);
  const presets = h('div', { class: 'sp-presets' }, presetDays(null, 'Any time'), presetDays(7, 'Last 7 days'), presetDays(30, 'Last 30 days'), presetDays('year', 'This year'));
  const collect = () => ({ from, notFrom, to, subject: subject.value.trim(), words: words.value.trim(), hasAttachment: files.checked, unread: unread.checked, starred: starred.checked, after: after.value, before: before.value });
  const panel = h('form', { class: 'search-panel', onsubmit: e => { e.preventDefault(); if (where) S.searchScope = where.value; searchFor(collect()); } },
    h('div', { class: 'sp-head' }, icon('sliders'), h('b', null, 'Search options')),
    where ? row('Search in', where) : null,
    row('From', people('from', from)),
    row('Not from', people('notFrom', notFrom)),
    row('To', people('to', to)),
    row('Subject', subject),
    row('Has words', words),
    row('Date', h('div', null, presets, h('div', { class: 'sp-dates' }, after, h('span', null, 'to'), before))),
    h('div', { class: 'sp-checks' }, filesEl, unreadEl, starredEl),
    h('div', { class: 'sp-foot' },
      h('button', { class: 'link-btn', type: 'button', onclick: () => { closePopover(); clearSearch(); } }, 'Clear'),
      h('button', { class: 'btn primary', type: 'submit' }, icon('search'), 'Search')));
  const pop = popover(anchor, [{ el: panel }], { width: 340 });
  pop.classList.add('search-pop');
  setTimeout(() => panel.querySelector('input')?.focus(), 30);
}

// ---------------------------------------------------------------- quick filters

const QUICK = [['unread', 'Unread'], ['files', 'Files'], ['people', 'People'], ['newsletters', 'Newsletters']];

/** One row under the search box: which account, then a tap to narrow the list. */
function filterRow() {
  if (S.searchMode || S.person || (S.view.kind === 'unified' && S.view.box === 'scheduled')) return null;
  const multi = S.view.kind === 'unified' && S.accounts.length > 1;
  const a = S.accountFilter && acct(S.accountFilter);
  const subs = isSubsView();
  if (subs && !multi) return null;
  return h('div', { class: 'filters quick' },
    multi ? h('button', { class: 'chip acct-chip' + (a ? ' on' : ''), title: 'Show one account', onclick: e => popover(e.currentTarget, [
      { label: 'All accounts', icon: S.accountFilter ? null : 'check', run: () => { S.accountFilter = null; renderList(); } },
      '-',
      ...S.accounts.map(x => ({ label: x.label || x.email, dot: x.color, hint: S.accountFilter === x.id ? '\u2713' : '', run: () => { S.accountFilter = x.id; renderList(); } }))
    ], { width: 220 }) }, a ? h('span', { class: 'dot', style: { background: a.color } }) : null, a ? (a.label || a.email) : 'All', icon('down')) : null,
    subs ? null : QUICK.map(([k, label]) => h('button', {
      class: 'chip' + (S.listFilter === k ? ' on' : ''), 'data-filter': k,
      onclick: () => { S.listFilter = S.listFilter === k ? 'all' : k; S.renderLimit = 200; renderList(); }
    }, label)));
}

// ---------------------------------------------------------------- subscriptions

function isSubsView() { return S.view.kind === 'unified' && S.view.box === 'subscriptions' && !S.searchMode; }

function visibleSubs() {
  let list = S.subs || [];
  if (S.accountFilter) list = list.filter(x => x.accountIds.includes(S.accountFilter));
  const q = S.query.trim().toLowerCase();
  if (q) list = list.filter(x => `${x.name} ${x.address} ${x.subject}`.toLowerCase().includes(q));
  if (S.subFilter === 'never') list = list.filter(x => x.neverOpened && !x.unsubscribedAt);
  if (S.subFilter === 'done') list = list.filter(x => x.unsubscribedAt || x.filter || x.blocked);
  if (S.subFilter === 'all') list = [...list].sort((x, y) => (x.unsubscribedAt || x.blocked ? 1 : 0) - (y.unsubscribedAt || y.blocked ? 1 : 0));
  return list;
}

const FILTER_WORDS = { move: 'Goes to', archive: 'Archived by itself', read: 'Marked read by itself', trash: 'Goes to Trash' };
function filterWords(f) { return f.action === 'move' ? `Goes to ${f.folder.split(/[/.]/).pop() || 'a folder'}` : FILTER_WORDS[f.action] || 'Filtered'; }

function renderSubscriptions(list) {
  if (!S.subs) { fill(list, h('div', { class: 'empty' }, 'Finding your newsletters\u2026')); return; }
  const all = S.subs.filter(x => !S.accountFilter || x.accountIds.includes(S.accountFilter));
  if (!all.length) {
    fill(list, h('div', { class: 'empty' }, icon('unsubscribe'), h('b', null, 'No newsletters yet'), 'Newsletters and mailing lists in your mail show up here, so you can stop the ones you don\u2019t read.'));
    return;
  }
  const never = all.filter(x => x.neverOpened && !x.unsubscribedAt);
  const done = all.filter(x => x.unsubscribedAt || x.filter || x.blocked);
  const emails = all.reduce((n, x) => n + x.count, 0);
  const shownList = visibleSubs();
  const picked = shownList.filter(x => S.subPick.has(x.address));
  const tab = (k, label, n) => h('button', { class: 'tab' + (S.subFilter === k ? ' on' : ''), 'data-sub': k, onclick: () => { S.subFilter = k; S.subPick.clear(); renderRows(); } }, label, n != null ? h('span', { class: 'n' }, String(n)) : null);
  fill(list,
    h('div', { class: 'subs-hero' },
      h('div', { class: 'subs-big' }, h('b', null, String(all.length)), h('span', null, all.length === 1 ? 'newsletter' : 'newsletters'), h('i', null, '\u00b7'), h('b', null, String(emails)), h('span', null, 'emails')),
      h('div', { class: 'subs-line' }, never.length ? `You never opened ${never.length} of them. Stopping those is a quick win.` : 'You open something from all of them. Nice.')),
    h('div', { class: 'filters tabs subs-tabs' }, tab('all', 'All', all.length), tab('never', 'Never opened', never.length), tab('done', 'Handled', done.length)),
    picked.length ? h('div', { class: 'subs-bulk' },
      h('span', { class: 'grow' }, `${picked.length} selected`),
      h('button', { class: 'btn small primary', onclick: () => unsubscribeMany(picked) }, 'Unsubscribe'),
      h('button', { class: 'btn small', onclick: e => filterMenu(e.currentTarget, picked) }, 'Filter', icon('down')),
      h('button', { class: 'icon-btn', title: 'Clear selection', onclick: () => { S.subPick.clear(); renderRows(); } }, icon('x'))) : null,
    shownList.length ? shownList.map(subRow) : h('div', { class: 'empty small' }, S.subFilter === 'never' ? 'Nothing here: you have opened mail from every newsletter.' : S.subFilter === 'done' ? 'Newsletters you unsubscribe from or filter show up here.' : 'No newsletter matches that.'));
}

function subRow(x) {
  const pickedNow = S.subPick.has(x.address);
  const status = x.blocked ? ['bad', 'Blocked']
    : x.stillSending ? ['warn', 'Still sending since you unsubscribed']
    : x.unsubscribedAt ? ['ok', x.unsubscribeHow === 'browser' ? 'Finish on their page' : 'Unsubscribed ' + fmtDate(x.unsubscribedAt)]
    : x.filter ? ['ok', filterWords(x.filter)] : null;
  const openShare = x.count ? Math.round((x.opened / x.count) * 100) : 0;
  return h('div', { class: 'sub-row' + (pickedNow ? ' picked' : '') + (x.unsubscribedAt || x.blocked ? ' quiet' : ''), 'data-address': x.address },
    h('label', { class: 'pick', title: 'Select' }, h('input', { type: 'checkbox', checked: pickedNow, onchange: e => { if (e.target.checked) S.subPick.add(x.address); else S.subPick.delete(x.address); renderRows(); } })),
    avatar({ name: x.name, address: x.address }, 36),
    h('div', { class: 'main' },
      h('div', { class: 'top' },
        h('button', { class: 'who link-btn', dir: 'auto', title: 'See all their email', onclick: () => showPerson({ name: x.name, address: x.address }) }, x.name || x.address),
        h('span', { class: 'when' }, fmtDate(x.last))),
      h('div', { class: 'sub-meta' },
        h('span', null, `${x.count} email${x.count === 1 ? '' : 's'} \u00b7 about ${x.perMonth} a month`),
        h('span', { class: 'opened' + (x.opened ? '' : ' none') }, x.opened ? h('span', { class: 'meter', title: `You opened ${openShare}%` }, h('span', { style: { width: Math.max(openShare, 8) + '%' } })) : null, x.opened ? `opened ${x.opened}` : 'never opened')),
      status ? h('div', { class: 'sub-status ' + status[0] }, status[1]) : h('div', { class: 'prev', dir: 'auto' }, x.subject),
      h('div', { class: 'sub-actions' },
        x.unsubscribedAt && !x.stillSending ? null
          : x.canUnsubscribe && !x.stillSending ? h('button', { class: 'btn small primary', 'data-act': 'unsub', onclick: () => unsubscribeMany([x]) }, 'Unsubscribe')
            : h('button', { class: 'btn small' + (x.blocked ? '' : ' danger'), onclick: () => toggleBlock(x.address).then(reloadSubs) }, x.blocked ? 'Unblock' : 'Block'),
        h('button', { class: 'btn small', 'data-act': 'filter', onclick: e => filterMenu(e.currentTarget, [x]) }, x.filter ? 'Filtered' : 'Filter', icon('down')),
        h('button', { class: 'icon-btn', title: 'More', onclick: e => popover(e.currentTarget, [
          { label: 'All email from them', icon: 'search', run: () => showPerson({ name: x.name, address: x.address }) },
          '-',
          { label: x.blocked ? 'Unblock this sender' : 'Block this sender', icon: 'spam', run: () => toggleBlock(x.address).then(reloadSubs) }
        ], { width: 230 }) }, icon('more')))));
}

async function reloadSubs() {
  try { S.subs = await api.call('subscriptions'); } catch { /* keep what is on screen */ }
  if (isSubsView()) renderRows();
}

/** Unsubscribe from one or many: one-click where the sender allows it, otherwise their way. */
async function unsubscribeMany(list) {
  const can = list.filter(x => x.canUnsubscribe && !x.unsubscribedAt);
  if (!can.length) { toast('These newsletters have no unsubscribe link. Filter or block them instead.'); return; }
  const names = can.slice(0, 3).map(x => x.name || x.address).join(', ') + (can.length > 3 ? ` and ${can.length - 3} more` : '');
  if (!(await api.confirm(can.length === 1 ? `Unsubscribe from ${names}?` : `Unsubscribe from ${can.length} newsletters?`,
    `Barid asks ${names} to stop emailing you. Some senders take an email from your account or open their page in your browser. Your old emails stay where they are.`, 'Unsubscribe'))) return;
  let ok = 0, page = 0;
  const failed = [];
  const note = toast(`Unsubscribing\u2026 0 of ${can.length}`, { ms: 60000 });
  for (const x of can) {
    try {
      const res = await api.call('unsubscribe', x.unsubscribeId);
      if (res && res.done === 'browser') page += 1; else ok += 1;
    } catch { failed.push(x); }
    note.setText(`Unsubscribing\u2026 ${ok + page + failed.length} of ${can.length}`);
  }
  note.remove();
  S.subPick.clear();
  await reloadSubs();
  const parts = [];
  if (ok) parts.push(`Unsubscribed from ${ok}`);
  if (page) parts.push(`${page} opened their page to finish`);
  if (failed.length) parts.push(`${failed.length} didn\u2019t answer, try Filter instead`);
  toast(parts.join('. ') + '.', { error: !ok && !page, action: ok || page ? 'Tidy old mail' : null, onAction: () => filterMenu(document.querySelector('#list') || document.body, can.filter(x => !failed.includes(x))), ms: 8000 });
}

/** Choose what happens to a sender's email from now on; their mail already in the inbox follows too. */
function filterMenu(anchor, list) {
  const go = action => filterMany(list, action);
  const any = list.some(x => x.filter);
  popover(anchor, [
    { title: list.length === 1 ? 'Their email from now on' : `Email from these ${list.length} from now on` },
    { label: 'Move to a Newsletters folder', icon: 'folder', run: () => go('folder') },
    { label: 'Skip the inbox (archive)', icon: 'archive', run: () => go('archive') },
    { label: 'Keep it, but mark it read', icon: 'mailOpen', run: () => go('read') },
    { label: 'Send it to Trash', icon: 'trash', run: () => go('trash') },
    any ? '-' : null,
    any ? { label: 'Stop filtering', icon: 'x', run: () => go('none') } : null
  ].filter(Boolean), { width: 260 });
}

async function filterMany(list, action) {
  if (action === 'trash' && !(await api.confirm(list.length === 1 ? `Send ${list[0].name || list[0].address} to Trash?` : `Send these ${list.length} senders to Trash?`,
    'Their email in your inbox goes to Trash now, and new email from them goes there too. You can stop this here any time.', 'Send to Trash'))) return;
  let moved = 0;
  const failed = [];
  for (const x of list) {
    try { moved += (await api.call('filterSender', x.address, action, { accountIds: x.accountIds })).moved || 0; }
    catch (err) { failed.push(err); }
  }
  S.subPick.clear();
  await reloadSubs();
  for (const a of S.accounts) if (S.expanded.has(a.id)) loadFolders(a.id);
  if (failed.length) { toast(cleanErr(failed[0]), { error: true }); return; }
  const where = { folder: 'go to Newsletters', archive: 'skip the inbox', read: 'come in already read', trash: 'go to Trash', none: 'come to your inbox again' }[action];
  toast(`${list.length === 1 ? 'Their email' : 'Email from these senders'} will ${where}.${moved ? ` ${moved} email${moved === 1 ? '' : 's'} moved now.` : ''}`, { ms: 6000 });
}

function renderScheduled(list) {
  if (!S.scheduled.length) {
    fill(list, h('div', { class: 'empty' }, icon('sendLater'), h('b', null, 'Nothing scheduled'), 'Use the arrow next to Send to send a message later.'));
    return;
  }
  fill(list, ...S.scheduled.map(o => {
    const a = acct(o.accountId) || {};
    const first = o.to[0] || o.cc[0];
    return h('div', { class: 'row sched' },
      avatar(first),
      h('div', { class: 'main' },
        h('div', { class: 'top' }, h('span', { class: 'who', dir: 'auto' }, o.to.map(displayName).join(', ') || '(no recipient)'),
          h('span', { class: 'when' + (o.error && !o.offline ? ' bad' : '') }, schedState(o))),
        h('div', { class: 'subj', dir: 'auto' }, o.subject || '(no subject)'),
        h('div', { class: 'prev' }, o.accountGone ? h('span', { class: 'err-inline' }, 'The account this was sending from was removed. Choose Edit to send it from another account.')
          : o.error ? h('span', { class: 'err-inline' }, o.error) : `From ${a.label || a.email || ''}`),
        h('div', { class: 'sched-actions' },
          h('button', { class: 'btn', disabled: o.accountGone || o.sending, title: o.accountGone ? 'Pick another account with Edit first' : null, onclick: e => sendNow(o, e.currentTarget) },
            icon('send'), o.sending ? 'Sending…' : 'Send now'),
          h('button', { class: 'btn', onclick: async () => { const d = await api.call('cancelScheduled', o.id); if (d) openCompose(draftToCompose(d)); } }, icon('compose'), 'Edit'),
          h('button', { class: 'btn danger', onclick: async () => { if (await api.confirm('Cancel this scheduled email?', 'It will not be sent.', 'Cancel email')) api.call('cancelScheduled', o.id, { keepFiles: false }); } }, icon('trash'), 'Cancel'))));
  }));
}

/** What a scheduled email is doing right now, in a few words. */
function schedState(o) {
  if (o.sending) return 'Sending…';
  if (o.accountGone || o.stopped) return 'Not sent';
  if (o.offline) return 'Waiting for connection';
  if (o.error && o.retryAt) return `Trying again ${fmtDate(o.retryAt, true)}`;
  if (o.error) return 'Not sent';
  return fmtDate(o.at, true);
}
/** Send now, then say what really happened instead of a hopeful "Sending". */
async function sendNow(o, btn) {
  btn.disabled = true; fill(btn, h('span', { class: 'spinner' }), 'Sending…');
  try {
    const r = await api.call('sendScheduledNow', o.id) || {};
    const msg = {
      sent: [`Sent to ${o.to.map(displayName).join(', ') || 'your recipient'}`, false],
      sending: ['It is already on its way.', false],
      gone: ['That email was already sent or cancelled.', false],
      waiting: ['Not sent yet: no connection. Barid sends it as soon as you are back online.', true],
      retry: [`Not sent: ${r.error || 'the mail server refused it'}. Barid tries again ${r.retryAt ? fmtDate(r.retryAt, true) : 'soon'}.`, true],
      failed: [`Not sent: ${r.error || 'something went wrong'}`, true]
    }[r.state] || ['Not sent.', true];
    toast(msg[0], { error: msg[1] });
  } catch (err) { toast(`Not sent: ${cleanErr(err)}`, { error: true }); }
  finally { if (btn.isConnected) { btn.disabled = false; fill(btn, icon('send'), 'Send now'); } }
}

/** A message taken back from the outbox, ready to edit again. */
export function draftToCompose(d) {
  return { mode: 'new', restore: d, accountId: d.accountId };
}

// what the list showed last time, so new mail can slide in and a new folder can fade in
const shown = { key: '', ids: new Set() };
function markArrivals(list) {
  const key = JSON.stringify(S.view) + '|' + (S.searchMode ? S.query : '');
  const rows = [...list.querySelectorAll('.row[data-id]')];
  if (key !== shown.key) {
    list.classList.remove('enter'); void list.offsetWidth; list.classList.add('enter');
  } else if (shown.ids.size) {
    // new mail lands near the top; rows loaded further down as you scroll just appear
    const fresh = rows.slice(0, 20).filter(r => !shown.ids.has(r.dataset.id));
    if (fresh.length <= 6) for (const r of fresh) r.classList.add('arrived');
  }
  shown.key = key;
  shown.ids = new Set(rows.map(r => r.dataset.id));
}

function renderRows() {
  const list = $('list');
  if (S.view.kind === 'unified' && S.view.box === 'scheduled' && !S.searchMode) { if (list) renderScheduled(list); return; }
  if (isSubsView()) { if (list) renderSubscriptions(list); return; }
  if (!list) return;
  const threads = visibleThreads();
  if (!threads.length) {
    // while typing we've only looked through what's loaded, so don't say "nothing found" before the real search
    if (S.query.trim() && !S.searchMode && !isSubsView()) {
      fill(list, h('div', { class: 'empty' }, icon('search'),
        h('b', null, 'Not in the mail shown here'),
        'Press Enter to search all your mail.',
        h('button', { class: 'btn small primary', style: { marginTop: '10px' }, onclick: () => { closeSuggest(); runSearch(S.query.trim()); } }, 'Search all mail')));
      return;
    }
    fill(list, S.loading && !S.threads.length ? h('div', { class: 'empty' }, 'Loading your mail…') : h('div', { class: 'empty' },
      icon(S.searchMode ? 'search' : 'mailOpen'),
      h('b', null, S.searchMode ? 'Nothing found' : ({ snoozed: 'Nothing snoozed', attachments: 'No attachments' }[S.view.box] || 'All caught up')),
      S.searchMode ? 'Try other words, or take a filter off.' : ({ snoozed: 'Snooze a message and it comes back when you choose.', attachments: 'Files in your recent mail show up here.' }[S.view.box] || 'No messages here.')));
    return;
  }
  const multiAccount = S.accounts.length > 1 && S.view.kind === 'unified';
  const frag = document.createDocumentFragment();
  const items = []; // a conversation, or a function that draws a group heading
  if (S.view.kind === 'unified' && S.view.box === 'gatekeeper' && !S.searchMode) {
    const senders = [...new Map(threads.map(t => [((t.from || {}).address || '').toLowerCase(), t.from || {}])).values()].filter(x => x.address);
    frag.appendChild(h('div', { class: 'banner', style: { flexDirection: 'column', alignItems: 'stretch' } },
      h('span', null, 'New senders wait here. Approve the ones you want in your inbox, block the rest.'),
      senders.slice(0, 8).map(p => h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
        h('span', { class: 'grow', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis' } }, `${p.name || p.address} <${p.address}>`),
        h('button', { class: 'btn small primary', onclick: async () => { await api.call('approveSender', p.address); toast('Approved. Their mail goes to your inbox now.'); loadView({ silent: true }); } }, 'Approve'),
        h('button', { class: 'btn small danger', onclick: async () => { await api.call('setSettings', { blockedSenders: [...new Set([...(S.settings.blockedSenders || []), p.address.toLowerCase()])] }); toast('Blocked'); loadView({ silent: true }); } }, 'Block')))));
  }
  const smart = S.settings.smartInbox !== false && S.view.kind === 'unified' && S.view.box === 'inbox' && !S.searchMode && !S.query && S.listFilter === 'all';
  if (smart) {
    const order = ['people', 'notifications', 'newsletters'];
    const labels = { people: 'People', notifications: 'Notifications', newsletters: 'Newsletters' };
    const pinned = new Set(S.settings.pinnedIds || []);
    const sorted = [...threads].sort((a, b) => {
      const pa = a.messageIds.some(id => pinned.has(id)) ? 0 : 1;
      const pb = b.messageIds.some(id => pinned.has(id)) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return order.indexOf(a.category || 'people') - order.indexOf(b.category || 'people');
    });
    let last = null;
    const counts = {};
    for (const t of threads) { const c = t.category || 'people'; counts[c] = (counts[c] || 0) + 1; }
    for (const t of sorted) {
      const cat = t.category || 'people';
      if (cat !== last) { last = cat; items.push(() => h('div', { class: 'smart-head' }, labels[cat], h('span', null, String(counts[cat])))); }
      items.push(t);
    }
  } else {
    let lastDay = null;
    for (const t of threads) {
      const day = dayLabel(t.date);
      if (day !== lastDay && !S.searchMode) { const d = day; lastDay = day; items.push(() => h('div', { class: 'smart-head' }, d)); }
      items.push(t);
    }
  }
  // only the part of the list near the screen exists as rows; the rest are empty blocks of the right height
  windowRows(list, frag, items, multiAccount);
  if (S.sync && !S.sync.complete && S.sync.total) {
    frag.appendChild(h('div', { class: 'empty', style: { padding: '14px' } }, `Loading all your mail\u2026 ${S.sync.loaded.toLocaleString()} of ${S.sync.total.toLocaleString()} messages so far.`));
  }
  // a redraw (new mail, a refresh) keeps your place: the same scroll position, and keyboard focus on the same row
  const focusedId = list.contains(document.activeElement) ? document.activeElement.closest('.row')?.dataset.id : null;
  const top = list.scrollTop;
  // the email at the top of the view stays at the top, even when row heights changed (density, window size).
  // Positions come from layout, not the screen, so a row sliding in or a swipe in progress can't skew them,
  // and the jump is instant (the list otherwise scrolls smoothly)
  const yIn = el => { let y = 0, n = el; while (n && n !== list) { y += n.offsetTop; n = n.offsetParent; } return y; };
  const anchor = top > 0 ? [...list.querySelectorAll('.row[data-id]')].find(r => yIn(r) + r.offsetHeight > top) : null;
  const anchorId = anchor?.dataset.id, anchorOff = anchor ? yIn(anchor) - top : 0;
  fill(list, frag);
  const again = anchorId && (list.querySelector(`.row[data-id="${CSS.escape(anchorId)}"]`) || list._drawChunkFor?.(anchorId));
  list.scrollTo({ top: again ? yIn(again) - anchorOff : top, behavior: 'instant' });
  if (focusedId) list.querySelector(`.row[data-id="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true });
  // one tab stop into the list: the selected row, or the first row
  if (!list.querySelector('.row[tabindex="0"]')) list.querySelector('.row')?.setAttribute('tabindex', '0');
  markArrivals(list);
}

// ---------------------------------------------------------------- the list draws only what's near the screen
const CHUNK = 50;
let chunkObserver = null;
const chunkHeights = new Map(); // remembered height of each block, so the scrollbar stays honest
/** Split the list into blocks of 50; a block far from view is emptied and keeps its height. */
function windowRows(list, frag, items, multiAccount) {
  if (chunkObserver) chunkObserver.disconnect();
  const key = JSON.stringify(S.view) + '|' + S.query + '|' + S.listFilter + '|' + S.settings.density + '|' + S.settings.previewLines + '|' + Math.round(list.clientWidth / 40);
  if (key !== windowRows.key) { chunkHeights.clear(); windowRows.key = key; }
  const est = S.settings.density === 'compact' ? 56 : S.settings.density === 'spacious' ? 92 : 74;
  const draw = el => {
    if (el.dataset.drawn) return;
    el.dataset.drawn = '1';
    const part = items.slice(Number(el.dataset.from), Number(el.dataset.from) + CHUNK);
    fill(el, ...part.map(it => (typeof it === 'function' ? it() : threadRow(it, multiAccount))));
    el.style.height = '';
    // the list always keeps one Tab stop, even after the block that held it was emptied and drawn again
    if (!list.querySelector('.row[tabindex="0"]')) list.querySelector('.row')?.setAttribute('tabindex', '0');
  };
  const empty = el => {
    if (!el.dataset.drawn || el.contains(document.activeElement)) return;
    const hgt = el.offsetHeight;
    if (!hgt) return;
    chunkHeights.set(el.dataset.from, hgt);
    el.style.height = hgt + 'px';
    el.replaceChildren();
    delete el.dataset.drawn;
  };
  chunkObserver = new IntersectionObserver(entries => {
    for (const e of entries) (e.isIntersecting ? draw : empty)(e.target);
  }, { root: list, rootMargin: '2500px 0px' });
  for (let i = 0; i < items.length; i += CHUNK) {
    const el = h('div', { class: 'chunk', dataset: { from: String(i) } });
    const n = Math.min(CHUNK, items.length - i);
    if (i < CHUNK * 2) draw(el); // the top is there straight away, with no flash
    else el.style.height = (chunkHeights.get(String(i)) || n * est) + 'px';
    frag.appendChild(el);
    chunkObserver.observe(el);
  }
  list._drawChunkFor = id => {
    const k = items.findIndex(it => typeof it !== 'function' && it.id === id);
    if (k < 0) return null;
    const el = list.querySelector(`.chunk[data-from="${Math.floor(k / CHUNK) * CHUNK}"]`);
    if (el) draw(el);
    return list.querySelector(`.row[data-id="${CSS.escape(id)}"]`);
  };
}
/** The row for a conversation, drawing its block first if it was far from view. */
function rowFor(id) {
  const list = $('list');
  return list?.querySelector(`.row[data-id="${CSS.escape(id)}"]`) || list?._drawChunkFor?.(id) || null;
}

let lastRowClick = null;
function threadRow(t, multiAccount) {
  const latest = S.messages[t.latestId] || {};
  const a = acct(t.accountId) || {};
  const isSent = S.view.box === 'sent' || (S.view.kind === 'folder' && /sent/i.test(S.view.path));
  const people = isSent ? (latest.to || []).map(displayName) : t.senders;
  const who = people.length > 2 ? `${people[0]}, ${people[1]} +${people.length - 2}` : people.join(', ');
  const person = isSent ? (latest.to || [])[0] : latest.from;
  const sel = S.selected === t.id || S.multi.has(t.id);
  const terms = S.query.trim() ? searchTerms() : [];
  const row = h('div', {
    class: 'row' + (t.unread ? ' unread' : '') + (sel ? ' sel' : ''), dataset: { id: t.id },
    tabindex: sel ? 0 : -1, role: 'option', 'aria-selected': String(!!sel),
    'aria-label': `${t.unread ? 'Unread, ' : ''}${who || '(unknown)'}, ${t.subject || '(no subject)'}`,
    draggable: true,
    onkeydown: e => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); openThread(t); }
    },
    onclick: e => {
      // the second click of a double-click belongs to the email the first one picked
      if (e.detail > 1 && lastRowClick && lastRowClick.id !== t.id && Date.now() - lastRowClick.at < 800) return;
      if (e.detail <= 1) lastRowClick = { id: t.id, at: Date.now() };
      onRowClick(e, t);
    },
    // the list can refresh between the two clicks: open the email the first click landed on
    ondblclick: e => {
      if (e.target.closest('button')) return;
      const first = lastRowClick && Date.now() - lastRowClick.at < 800 ? S.threads.find(x => x.id === lastRowClick.id) : null;
      openInWindow(first || t);
    }
  },
  multiAccount ? h('span', { class: 'acct-bar', style: { background: a.color } }) : null,
  t.unread ? h('span', { class: 'unread-dot' }) : null,
  h('button', { class: 'sender-link row-avatar', title: person?.address ? `All email with ${person.address}` : '', 'aria-label': person?.address ? `All email with ${person.address}` : 'Sender', tabindex: -1,
    onclick: e => { e.stopPropagation(); if (person?.address) showPerson(person); },
    ondblclick: e => e.stopPropagation() }, avatar(person)),
  h('div', { class: 'main' },
    h('div', { class: 'top' },
      h('button', { class: 'who sender-link', tabindex: -1, dir: 'auto', title: person?.address ? `All email with ${person.address}` : '',
        onclick: e => { e.stopPropagation(); if (person?.address) showPerson(person); },
        ondblclick: e => e.stopPropagation() }, lit(who || '(unknown)', terms)),
      t.count > 1 ? h('span', { class: 'count-pill' }, t.count) : null,
      h('span', { class: 'badges' }, t.important ? h('span', { class: 'imp', title: 'Marked important by the sender' }, icon('important')) : null, t.hasAttachments ? icon('clip') : null, t.flagged ? icon('starFill', 'star') : null),
      h('span', { class: 'when' }, latest.snoozedUntil ? '' : fmtDate(t.date))),
    h('div', { class: 'subj', dir: 'auto' }, lit(t.subject || '(no subject)', terms)),
    h('div', { class: 'prev', dir: 'auto' },
      latest.snoozedUntil ? h('span', { class: 'snz' }, `Back ${fmtDate(latest.snoozedUntil, true)} · `) : null,
      lit(latest.preview || '', terms))),
  h('div', { class: 'hover-actions', onclick: e => e.stopPropagation(), ondblclick: e => e.stopPropagation() },
    h('button', { class: 'icon-btn', title: t.unread ? 'Mark as read (u)' : 'Mark as unread (u)', tabindex: -1, dataset: { act: 'unread' }, onclick: () => act(t.unread ? 'read' : 'unread', [t]) }, icon(t.unread ? 'mailOpen' : 'unread')),
    h('button', { class: 'icon-btn' + (t.flagged ? ' on' : ''), title: t.flagged ? 'Remove star (s)' : 'Star (s)', 'aria-pressed': String(!!t.flagged), tabindex: -1, dataset: { act: 'star' }, onclick: () => act('star', [t]) }, icon(t.flagged ? 'starFill' : 'star')),
    h('button', { class: 'icon-btn', title: 'Archive (e)', tabindex: -1, dataset: { act: 'archive' }, onclick: () => act('archive', [t]) }, icon('archive')),
    h('button', { class: 'icon-btn', title: 'Delete (#)', tabindex: -1, dataset: { act: 'trash' }, onclick: () => act('trash', [t]) }, icon('trash')),
    h('button', { class: 'icon-btn', title: 'More: move, snooze, rules… (or right-click)', tabindex: -1, dataset: { act: 'more' }, onclick: e => rowMenu(e.currentTarget, t) }, icon('more')))
  );
  row.addEventListener('contextmenu', e => {
    e.preventDefault();
    rowMenu({ x: e.clientX, y: e.clientY }, t);
  });
  row.addEventListener('dragstart', e => {
    const threads = S.multi.has(t.id) && S.multi.size > 1 ? selectedThreads() : [t];
    e.dataTransfer.setData('application/x-barid-threads', JSON.stringify({ accountId: t.accountId, ids: idsOf(threads) }));
    e.dataTransfer.effectAllowed = 'move';
  });
  return row;
}

// ---------------------------------------------------------------- trackpad swipes
// Two fingers left or right on a row, like Mail on the Mac. What each way does is a setting.
const SWIPE_ACTS = {
  archive: { label: 'Archive', icon: 'archive', cls: 'ok' },
  trash: { label: 'Delete', icon: 'trash', cls: 'danger' },
  read: { label: 'Read / unread', icon: 'mailOpen', cls: 'accent' },
  star: { label: 'Star', icon: 'star', cls: 'star' }
};
const swipe = { row: null, x: 0, bg: null, timer: null, done: false };

function swipeAction(dir) {
  const k = dir < 0 ? (S.settings.swipeLeft ?? 'archive') : (S.settings.swipeRight ?? 'read');
  return SWIPE_ACTS[k] ? k : null;
}

function endSwipe(commit) {
  const { row, x, bg } = swipe;
  clearTimeout(swipe.timer);
  swipe.row = null; swipe.x = 0; swipe.bg = null; swipe.done = false;
  if (!row) return;
  const kind = commit ? swipeAction(x) : null;
  const t = kind && S.threads.find(th => th.id === row.dataset.id);
  if (t && (kind === 'archive' || kind === 'trash')) {
    row.style.transition = 'transform .16s ease-out';
    row.classList.add('swiped');
    row.style.transform = `translateX(${x < 0 ? -110 : 110}%)`;
    setTimeout(() => { bg && bg.remove(); act(kind, [t]); }, 150);
    return;
  }
  row.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1)';
  row.style.transform = '';
  setTimeout(() => { row.classList.remove('swiping'); row.style.transition = ''; bg && bg.remove(); }, 230);
  if (t) act(kind === 'read' ? (t.unread ? 'read' : 'unread') : kind, [t]);
}

// Pull down at the top of the list to check for new mail, like on a phone.
// Barid's little envelope drops in as you pull, flies off to fetch while it checks,
// and comes back to say what it found.
const pull = { y: 0, timer: null, el: null, lastScroll: 0, doneTimer: null };
const PULL_AT = 64;
const PULL_GAP = 84; // room the list makes for the envelope and its line while it works
const MASCOT = `<svg class="mascot" viewBox="0 0 72 48" aria-hidden="true">
  <g class="speed"><path d="M2 20h11"/><path d="M5 27h9"/><path d="M1 34h12"/></g>
  <g class="bob">
    <path class="wing wl" d="M20 26c-6-1-11-5-12-10 5 0 10 2 13 6z"/>
    <path class="wing wr" d="M52 26c6-1 11-5 12-10-5 0-10 2-13 6z"/>
    <rect class="body" x="18" y="14" width="36" height="25" rx="6"/>
    <path class="flap" d="M21 18l15 10 15-10"/>
    <g class="eyes"><circle cx="31" cy="33" r="1.7"/><circle cx="41" cy="33" r="1.7"/></g>
  </g>
</svg>`;
function onPull(e) {
  const list = e.currentTarget;
  if (swipe.row || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return false;
  if (pull.el && /\b(busy|done|leaving)\b/.test(pull.el.className)) return false; // already checking
  // only once the list has come to rest at the top, so a fast scroll up doesn't set it off
  const resting = Date.now() - pull.lastScroll > 280;
  if (!(pull.y > 0 || (list.scrollTop <= 0 && e.deltaY < 0 && resting))) return false;
  e.preventDefault();
  pull.y = Math.max(0, Math.min(120, pull.y - e.deltaY * 0.4));
  drawPull();
  clearTimeout(pull.timer);
  pull.timer = setTimeout(releasePull, 170);
  return true;
}
function drawPull(state, message) {
  pull.state = state; pull.message = message;
  const pane = $('listPane');
  if (!pane) return;
  if (!pull.el || !pull.el.isConnected) {
    pull.el = h('div', { class: 'pull' }, h('span', { class: 'pull-icon' }), h('span', { class: 'pull-text' }));
    pull.el.firstChild.innerHTML = MASCOT;
    pane.appendChild(pull.el);
  }
  const armed = pull.y >= PULL_AT;
  pull.el.className = 'pull' + (pull.y > 2 || state ? ' show' : '') + (armed && !state ? ' armed' : '') + (state ? ' ' + state : '');
  const y = state ? PULL_GAP : pull.y;
  pull.el.style.setProperty('--pull', y + 'px');
  pull.el.style.setProperty('--gap', (state === 'leaving' ? 0 : state ? PULL_GAP : pull.y * 0.7) + 'px');
  pull.el.style.setProperty('--pull-p', Math.min(1, pull.y / PULL_AT).toFixed(3));
  pull.el.querySelector('.pull-text').textContent = message
    || (state === 'busy' ? 'Barid is bringing your mail…' : armed ? 'Let go to check for new mail' : 'Pull to check for new mail');
  const list = $('list');
  if (!list) return;
  // the list slides down and the envelope sits in the gap it leaves
  pull.el.style.top = list.offsetTop + 'px';
  const gap = state ? PULL_GAP : pull.y * 0.7;
  list.style.transition = state === 'leaving' || (!state && !pull.y) ? 'transform .28s cubic-bezier(.2,.8,.2,1)' : '';
  list.style.transform = gap > 0 && state !== 'leaving' ? `translateY(${gap}px)` : '';
}
async function releasePull() {
  const go = pull.y >= PULL_AT;
  pull.y = 0;
  if (!go) { drawPull(); return; }
  clearTimeout(pull.doneTimer);
  drawPull('busy');
  const before = new Set(S.threads.filter(t => t.unread).map(t => t.id));
  const started = Date.now();
  let failed = false;
  try { await refresh(); } catch { failed = true; }
  // let the envelope finish at least one trip, so a fast check doesn't just flash
  const wait = 900 - (Date.now() - started);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  const fresh = S.threads.filter(t => t.unread && !before.has(t.id)).length;
  const offline = !navigator.onLine;
  drawPull('done', failed || offline ? 'Could not check right now' : fresh ? `${fresh} new email${fresh === 1 ? '' : 's'}` : 'You’re all caught up');
  pull.doneTimer = setTimeout(() => {
    drawPull('leaving');
    pull.doneTimer = setTimeout(() => { pull.y = 0; drawPull(); }, 280);
  }, 1100);
}

function onListWheel(e) {
  if (onPull(e)) return;
  if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.2 && !swipe.row) return;
  const row = swipe.row || e.target.closest('.row[data-id]');
  if (!row || row.classList.contains('sched')) return;
  if (!swipe.row) {
    if (Math.abs(e.deltaX) < 2) return;
    swipe.row = row;
    row.classList.add('swiping');
    swipe.bg = h('div', { class: 'swipe-bg' });
    swipe.bg.style.top = row.offsetTop + 'px';
    swipe.bg.style.height = row.offsetHeight + 'px';
    row.parentNode.insertBefore(swipe.bg, row);
  }
  e.preventDefault();
  swipe.x = Math.max(-220, Math.min(220, swipe.x - e.deltaX));
  const kind = swipeAction(swipe.x);
  const far = Math.abs(swipe.x) > 90;
  const a = kind && SWIPE_ACTS[kind];
  if (a) {
    swipe.bg.className = 'swipe-bg ' + a.cls + (swipe.x < 0 ? ' left' : ' right') + (far ? ' armed' : '');
    fill(swipe.bg, h('span', null, icon(a.icon), a.label));
  } else fill(swipe.bg);
  row.style.transform = `translateX(${a ? swipe.x : swipe.x / 4}px)`;
  clearTimeout(swipe.timer);
  // the gesture is over once the wheel events stop
  swipe.timer = setTimeout(() => endSwipe(!!a && Math.abs(swipe.x) > 90), 140);
}

function onRowClick(e, t) {
  if (e.metaKey || e.ctrlKey) {
    if (S.selected && !S.multi.size) S.multi.add(S.selected);
    S.multi.has(t.id) ? S.multi.delete(t.id) : S.multi.add(t.id);
    S.selected = null;
    renderRows(); renderReader();
    return;
  }
  if (e.shiftKey && (S.selected || S.multi.size)) {
    const list = visibleThreads();
    const anchor = S.selected || [...S.multi].pop();
    const i = list.findIndex(x => x.id === anchor), j = list.findIndex(x => x.id === t.id);
    S.multi = new Set(list.slice(Math.min(i, j), Math.max(i, j) + 1).map(x => x.id));
    S.selected = null;
    renderRows(); renderReader();
    return;
  }
  S.multi.clear();
  openThread(t);
}

// ---------------------------------------------------------------- reading

/** Move the highlight to the picked row without redrawing the whole list (smooth on big mailboxes). */
function syncSelection() {
  const list = $('list');
  if (!list || S.multi.size || !list.querySelector('.row[data-id]')) return false;
  // the look, the screen-reader selection and the single Tab stop move together
  for (const r of list.querySelectorAll('.row[data-id]')) {
    const on = r.dataset.id === S.selected;
    r.classList.toggle('sel', on);
    r.setAttribute('aria-selected', String(on));
    r.setAttribute('tabindex', on ? '0' : '-1');
  }
  return true;
}
/** Redraw one row in place, for example after it was read. */
function redrawRow(t) {
  const old = document.querySelector(`#list .row[data-id="${CSS.escape(t.id)}"]`);
  if (!old) return false;
  const row = threadRow(t, S.accounts.length > 1 && S.view.kind === 'unified');
  const hadFocus = old.contains(document.activeElement);
  old.replaceWith(row);
  if (hadFocus) row.focus({ preventScroll: true });
  return true;
}

export async function openThread(t) {
  const hadMulti = S.multi.size > 0;
  S.selected = t.id;
  S.threadFor = t.messageIds;
  S.thread = null;
  if (hadMulti || !syncSelection()) renderRows();
  renderReader(true);
  rowFor(t.id)?.scrollIntoView({ block: 'nearest' });
  try {
    const msgs = await api.call('openThread', t.messageIds);
    if (S.selected !== t.id) return;
    S.thread = msgs && msgs.length ? msgs : [{ error: "Couldn't open this email. Try again, or refresh the list." }];
    if (S.settings.markReadOnOpen && t.unread) {
      t.unread = 0;
      for (const id of t.messageIds) if (S.messages[id]) S.messages[id].flags.seen = true;
      if (S.view.kind === 'unified' && S.view.box === 'inbox') S.inboxUnread = Math.max(0, S.inboxUnread - 1);
      // the Unread view drops read mail, so it needs the whole list; elsewhere one row is enough
      if (S.view.box === 'unread' || S.listFilter === 'unread' || !redrawRow(t)) renderRows();
      renderSidebar();
    }
    renderReader();
    const list = visibleThreads();
    const i = list.findIndex(x => x.id === t.id);
    const near = [list[i + 1], list[i - 1]].filter(Boolean).map(x => x.latestId);
    if (near.length) api.call('prefetch', near).catch(() => {});
  } catch (err) {
    if (S.selected === t.id) { S.thread = [{ error: cleanErr(err) }]; renderReader(); }
  }
}

function currentThread() { return S.threads.find(t => t.id === S.selected); }
function selectedThreads() {
  if (S.multi.size) return S.threads.filter(t => S.multi.has(t.id));
  const t = currentThread();
  return t ? [t] : [];
}

function closeReader() {
  if (SOLO) { window.close(); return; }
  S.selected = null; S.thread = null;
  renderRows(); renderReader();
  $('list')?.focus();
}

function renderReader(loading = false) {
  const r = $('reader');
  document.body.classList.toggle('reading', !!currentThread() || S.multi.size > 1);
  const sel = selectedThreads();
  if (S.multi.size > 1) {
    fill(r, h('div', { class: 'toolbar drag' }), h('div', { class: 'reader-empty' },
      h('b', null, `${S.multi.size} conversations selected`),
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '8px' } },
        h('button', { class: 'btn', onclick: () => act('archive', sel) }, icon('archive'), 'Archive'),
        h('button', { class: 'btn', onclick: () => act('read', sel) }, icon('mailOpen'), 'Mark read'),
        h('button', { class: 'btn', onclick: e => snoozeMenu(e.currentTarget, sel) }, icon('clock'), 'Snooze'),
        h('button', { class: 'btn danger', onclick: () => act('trash', sel) }, icon('trash'), 'Delete'))));
    return;
  }
  const t = currentThread();
  if (!t) {
    if (S.person) { fill(r, h('div', { class: 'toolbar drag' }), personPanel()); return; }
    if (S.accounts.length) { const again = !!r.querySelector('.today'); fill(r, h('div', { class: 'toolbar drag' }), todayPanel(!again)); return; }
    fill(r, h('div', { class: 'toolbar drag' }), h('div', { class: 'reader-empty' }, logo(),
      h('b', null, 'Welcome to Barid'),
      h('span', { class: 'kbd-hint' }, 'Press ', h('kbd', null, 'C'), ' to write, ', h('kbd', null, 'J'), ' ', h('kbd', null, 'K'), ' to move, ', h('kbd', null, '?'), ' for all shortcuts')));
    return;
  }
  const latest = S.messages[t.latestId] || {};
  const isSnoozed = S.view.box === 'snoozed';
  const tb = h('div', { class: 'toolbar drag' },
    h('button', { class: 'icon-btn back-btn', title: 'Back to list (Esc)', onclick: closeReader }, icon('back')),
    h('button', { class: 'icon-btn', title: 'Reply (r)', onclick: () => reply('reply') }, icon('reply'), h('span', { class: 'tb-label' }, 'Reply')),
    h('button', { class: 'icon-btn', title: 'Reply all (a)', onclick: () => reply('replyAll') }, icon('replyAll'), h('span', { class: 'tb-label' }, 'Reply all')),
    h('button', { class: 'icon-btn', title: 'Forward (f)', onclick: () => reply('forward') }, icon('forward'), h('span', { class: 'tb-label' }, 'Forward')),
    h('span', { class: 'sep' }),
    h('button', { class: 'icon-btn', title: 'Archive (e)', onclick: () => act('archive', [t]) }, icon('archive')),
    h('button', { class: 'icon-btn', title: S.view.box === 'trash' ? 'Delete forever' : 'Delete (#)', onclick: () => act(S.view.box === 'trash' ? 'deleteForever' : 'trash', [t]) }, icon('trash')),
    h('button', { class: 'icon-btn', title: 'Junk (!)', onclick: () => act('spam', [t]) }, icon('spam'), h('span', { class: 'tb-label minor' }, 'Junk')),
    h('button', { class: 'icon-btn', title: 'Move to folder (v)', onclick: e => moveMenu(e.currentTarget, [t]) }, icon('move'), h('span', { class: 'tb-label minor' }, 'Move')),
    h('span', { class: 'sep' }),
    isSnoozed
      ? h('button', { class: 'icon-btn', title: 'Unsnooze', onclick: () => act('unsnooze', [t]) }, icon('inbox'))
      : h('button', { class: 'icon-btn', title: 'Snooze (b)', onclick: e => snoozeMenu(e.currentTarget, [t]) }, icon('clock')),
    h('button', { class: 'icon-btn' + (t.flagged ? ' on' : ''), title: 'Star (s)', 'aria-label': 'Star', 'aria-pressed': String(!!t.flagged), onclick: () => act('star', [t]) }, icon(t.flagged ? 'starFill' : 'star')),
    h('button', { class: 'icon-btn', title: 'Mark unread (u)', onclick: () => act('unread', [t]) }, icon('unread')),
    ...[['todoIds', 'todo', 'To Do'], ['toreadIds', 'bookOpen', 'To Read']].map(([key, ic, label]) =>
      h('button', { class: 'icon-btn' + ((S.settings[key] || []).some(id => t.messageIds.includes(id)) ? ' on' : ''),
        title: (S.settings[key] || []).some(id => t.messageIds.includes(id)) ? `Remove from ${label}` : `Add to ${label}`, 'aria-label': `${label} list`, 'aria-pressed': String((S.settings[key] || []).some(id => t.messageIds.includes(id))), onclick: async () => {
          const cur = S.settings[key] || [];
          const on = cur.some(id => t.messageIds.includes(id));
          const next = on ? cur.filter(id => !t.messageIds.includes(id)) : [...cur, t.latestId];
          S.settings = { ...S.settings, [key]: next };
          await api.call('setSettings', { [key]: next });
          toast(on ? `Removed from ${label}` : `Added to ${label}`);
          renderReader(); renderSidebar();
        } }, icon(ic))),
    h('button', { class: 'icon-btn' + ((S.settings.pinnedIds || []).some(id => t.messageIds.includes(id)) ? ' on' : ''), title: (S.settings.pinnedIds || []).some(id => t.messageIds.includes(id)) ? 'Unpin from the top' : 'Pin to top of the list', 'aria-label': 'Pinned to the top', 'aria-pressed': String((S.settings.pinnedIds || []).some(id => t.messageIds.includes(id))), onclick: async () => {
      const cur = S.settings.pinnedIds || [];
      const on = cur.some(id => t.messageIds.includes(id));
      const next = on ? cur.filter(id => !t.messageIds.includes(id)) : [...cur, t.latestId];
      S.settings = { ...S.settings, pinnedIds: next };
      await api.call('setSettings', { pinnedIds: next });
      renderRows(); renderReader();
      toast(on ? 'Unpinned' : 'Pinned to the top');
    } }, icon((S.settings.pinnedIds || []).some(id => t.messageIds.includes(id)) ? 'pinFill' : 'pin')),
    h('span', { class: 'spacer' }),
    S.view.box === 'drafts' ? h('button', { class: 'btn small', onclick: () => editDraft(t) }, icon('draft'), 'Edit draft') : null,
    h('button', { class: 'icon-btn', title: 'More', onclick: e => moreMenu(e.currentTarget, t) }, icon('down'))
  );
  const a = acct(t.accountId) || {};
  const fresh = lastShownThread !== S.selected;
  lastShownThread = S.selected;
  const body = h('div', { class: 'read-scroll' + (fresh ? ' enter' : ''), id: 'readScroll' },
    h('h2', { class: 'read-subject', dir: 'auto' }, t.subject || '(no subject)'),
    h('div', { class: 'read-meta' }, h('span', { class: 'dot', style: { background: a.color } }), a.label || a.email || '',
      t.count > 1 ? ` · ${t.count} messages` : '', latest.snoozedUntil ? ` · snoozed until ${fmtDate(latest.snoozedUntil, true)}` : ''));
  if (loading || !S.thread) {
    // a quiet outline of the email while it loads, so the pane never looks empty or frozen
    const who = latest.from ? displayName(latest.from) : '';
    body.appendChild(h('div', { class: 'msg skeleton', role: 'status', 'aria-label': 'Opening the email' },
      h('div', { class: 'msg-head' }, avatar(latest.from, 40),
        h('div', { class: 'who' }, h('div', { class: 'from-line' }, h('b', { dir: 'auto' }, who || '\u00a0')), h('div', { class: 'sk-line w30' }))),
      h('div', { class: 'msg-body' }, h('div', { class: 'sk-line w90' }), h('div', { class: 'sk-line w80' }), h('div', { class: 'sk-line w60' }),
        latest.preview ? h('p', { class: 'sk-preview', dir: 'auto' }, latest.preview) : null)));
  }
  else {
    const n = S.thread.length;
    const newestFirst = S.settings.newestFirst !== false && n > 1;
    // Inline quick reply, Mailbird/Outlook style: write here, no window opens
    const target = [...S.thread].reverse().find(m => !m.error) || S.thread[n - 1];
    const quick = h('div', { class: 'quick-reply' + (newestFirst ? ' top' : '') });
    // what you type in the quick reply is kept per conversation, so starring, a refresh or switching
    // away and back never loses it, and it travels with you into the full editor
    const key = S.selected;
    const showBar = () => (quick.classList.remove('open'), fill(quick,
      h('button', { class: 'qr-open grow', onclick: () => showEditor('reply') }, icon('reply'),
        h('span', null, `Reply to ${displayName(target?.from) || 'sender'}…`)),
      h('button', { class: 'link-btn', onclick: () => showEditor('replyAll') }, 'Reply all'),
      h('button', { class: 'link-btn', onclick: () => reply('forward') }, 'Forward')));
    const showEditor = (mode, { focus = true } = {}) => {
      const base = buildFromMessage(mode, target);
      const acct = S.accounts.find(a => a.id === target.accountId);
      const kept = quickDrafts.get(key);
      const editor = h('div', { class: 'qr-editor', contentEditable: 'true', dir: 'auto', role: 'textbox', 'aria-multiline': 'true',
        'data-placeholder': 'Write your reply…', 'aria-label': mode === 'replyAll' ? 'Reply all' : 'Reply' });
      if (kept && kept.mode === mode) editor.innerHTML = kept.html;
      const remember = () => { if (editor.innerText.trim()) quickDrafts.set(key, { mode, html: editor.innerHTML }); else quickDrafts.delete(key); };
      editor.addEventListener('input', remember);
      const putAway = () => { quickDrafts.delete(key); showBar(); };
      // ⌘↩ sends, Esc puts an empty reply away; keys typed here never reach the mail shortcuts
      editor.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendBtn.click(); }
        else if (e.key === 'Escape' && !editor.innerText.trim()) { e.preventDefault(); putAway(); }
      });
      const reallySend = async html => {
        try {
          const res = await api.call('send', { accountId: target.accountId, to: base.to, cc: base.cc, bcc: [],
            subject: base.subject, html: `<div dir="auto" style="font-family:-apple-system,'Segoe UI',sans-serif;font-size:14px">${html}</div>`,
            text: editor.innerText, bodyHtml: html, inReplyTo: base.inReplyTo, references: base.references,
            replyToId: base.replyToId, attachments: [], forwardAttachments: [], forwardMessages: [] });
          quickDrafts.delete(key);
          const refused = (res && res.rejected) || [];
          if (refused.length) toast(`Reply sent, but ${refused.join(', ')} ${refused.length === 1 ? 'was' : 'were'} refused by the mail server.`, { error: true, ms: 15000 });
          else toast('Reply sent');
          loadView({ silent: true });
        } catch (err) {
          // not sent: the words come back so nothing is lost
          quickDrafts.set(key, { mode, html: html.slice(0, html.length - (sigHtml(acct) + base.quoted).length) });
          if (S.selected === key && quick.isConnected) showEditor(mode);
          toast(`Your reply was not sent. ${cleanErr(err)}`, { error: true });
        }
      };
      const sendBtn = h('button', { class: 'btn primary', onclick: () => {
        if (!editor.innerText.trim()) { editor.focus(); return; }
        const typed = editor.innerHTML;
        const html = typed + sigHtml(acct) + base.quoted;
        quickDrafts.delete(key); // on its way: a refresh during the countdown must not show it as unsent
        // the same few seconds to take it back as a full email has
        const wait = Number(S.settings.undoSeconds ?? 10);
        showBar();
        if (wait <= 0) { reallySend(html); return; }
        let left = wait;
        const t = toast(`Sending in ${left}s…`, { action: 'Undo', spoken: `Sending in ${left} seconds`, ms: (wait + 1) * 1000,
          onAction: () => { clearInterval(tick); quickDrafts.set(key, { mode, html: typed }); if (S.selected === key && quick.isConnected) showEditor(mode); } });
        const tick = setInterval(() => {
          left -= 1;
          if (left > 0) { t.setText(`Sending in ${left}s…`); return; }
          clearInterval(tick); t.close(); reallySend(html);
        }, 1000);
      } }, icon('send'), 'Send');
      const openFull = () => {
        const text = editor.innerText;
        quickDrafts.delete(key);
        showBar();
        openCompose({ mode, message: target, accountId: target.accountId, body: text });
      };
      fill(quick, h('div', { class: 'qr-box' },
        h('div', { class: 'qr-to' }, icon('reply'),
          h('span', null, `${mode === 'replyAll' ? 'Reply all to' : 'Reply to'} ${base.to.map(a => displayName(a)).join(', ')}${base.cc.length ? ` · cc ${base.cc.length}` : ''}`),
          h('button', { class: 'link-btn grow-end', onclick: openFull }, 'Open full editor')),
        editor,
        h('div', { class: 'qr-actions' },
          h('span', { class: 'qr-hint' }, h('kbd', null, '\u2318'), h('kbd', null, '\u21a9'), ' to send'),
          h('button', { class: 'btn', onclick: putAway }, 'Discard'), sendBtn)));
      quick.classList.add('open');
      if (focus) {
        editor.focus();
        const r = document.createRange(); r.selectNodeContents(editor); r.collapse(false);
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      }
    };
    const kept = quickDrafts.get(key);
    if (kept) showEditor(kept.mode, { focus: false }); else showBar();
    // the newest message is always open, and so are the last few you haven't read
    const cards = S.thread.map((m, i) => messageCard(m, i === n - 1 || (!m.flags?.seen && i >= n - 3)));
    if (newestFirst) { body.appendChild(quick); cards.reverse().forEach(c => body.appendChild(c)); }
    else { cards.forEach(c => body.appendChild(c)); body.appendChild(quick); }
  }
  fill(r, tb, body);
}

// What the reading pane shows before an email is picked: today at a glance, per account
function todayCounts(a) {
  const folders = S.folders[a.id] || [];
  const inbox = folders.find(f => f.specialUse === '\\Inbox');
  const drafts = folders.find(f => f.specialUse === '\\Drafts');
  const listed = S.view.kind === 'unified' && S.view.box === 'inbox' ? S.threads.filter(t => t.accountId === a.id && t.unread).length : 0;
  return { unread: inbox ? inbox.unseen || 0 : listed, drafts: drafts ? drafts.total || 0 : 0, inbox, draftsFolder: drafts };
}

function todayPanel(enter = true) {
  const now = new Date();
  const hour = now.getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const rows = S.accounts.map(a => ({ a, ...todayCounts(a) }));
  const unread = rows.reduce((n, x) => n + x.unread, 0);
  const drafts = rows.reduce((n, x) => n + x.drafts, 0);
  const firstUnread = S.threads.find(t => t.unread);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const open = (a, f, box) => f ? setView({ kind: 'folder', accountId: a.id, path: f.path, name: f.name }) : setView({ kind: 'unified', box });
  const tile = (label, n, ic, run, hint) => h('button', { class: 'today-tile', onclick: run, title: hint, 'aria-label': `${label}: ${n}` },
    h('span', { class: 'tt-icon' }, icon(ic)), h('span', { class: 'tt-num' }, n), h('span', { class: 'tt-label' }, label));
  return h('section', { class: 'today' + (enter ? ' enter' : ''), 'aria-label': 'Today' },
    h('div', { class: 'today-head' },
      h('div', { class: 'today-date' }, now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })),
      h('h2', null, firstName() ? `${hello}, ${firstName()}` : hello),
      h('p', { class: 'today-sum' }, unread ? `${plural(unread, 'unread email', 'unread emails')} across ${plural(rows.length, 'account', 'accounts')}.` : 'You are all caught up.')),
    startCard(),
    h('div', { class: 'today-tiles' },
      tile('Unread', unread, 'unread', () => setView({ kind: 'unified', box: 'unread' }), 'Show unread mail from every account'),
      tile('Drafts', drafts, 'draft', () => setView({ kind: 'unified', box: 'drafts' }), 'Show your drafts'),
      S.scheduled.length ? tile('Scheduled', S.scheduled.length, 'clock', () => setView({ kind: 'unified', box: 'scheduled' }), 'Mail waiting to be sent later') : null),
    h('div', { class: 'today-accts', role: 'list' }, rows.map(x => h('div', { class: 'today-acct', role: 'listitem' },
      h('span', { class: 'dot', style: { background: x.a.color } }),
      h('span', { class: 'ta-name', title: x.a.email }, x.a.label || x.a.email),
      h('button', { class: 'ta-count' + (x.unread ? ' has' : ''), title: `Open ${x.a.label || x.a.email} inbox`, onclick: () => open(x.a, x.inbox, 'inbox') }, plural(x.unread, 'unread', 'unread')),
      h('button', { class: 'ta-count', title: `Open ${x.a.label || x.a.email} drafts`, onclick: () => open(x.a, x.draftsFolder, 'drafts') }, plural(x.drafts, 'draft', 'drafts'))))),
    h('div', { class: 'today-actions' },
      firstUnread ? h('button', { class: 'btn primary', onclick: () => openThread(firstUnread) }, icon('mailOpen'), 'Read the newest unread') : null,
      h('button', { class: 'btn', onclick: () => openCompose({ mode: 'new' }) }, icon('compose'), 'New message')),
    h('span', { class: 'kbd-hint' }, 'Press ', h('kbd', null, 'C'), ' to write, ', h('kbd', null, 'J'), ' ', h('kbd', null, 'K'), ' to move, ', h('kbd', null, '?'), ' for all shortcuts'));
}

/** The name to greet: the default account's own name, first word only. */
function firstName() {
  const a = S.accounts.find(x => x.id === S.settings.defaultAccountId) || S.accounts[0];
  const n = String((a && a.name) || '').trim().split(/\s+/)[0];
  return n && !n.includes('@') && !/^(you|me)$/i.test(n) ? n : '';
}

// First steps, as a card you can finish or hide: each step ticks itself when it's really done
const START_STEPS = [
  { key: 'tour', label: 'Take the quick tour', icon: 'sparkle', done: () => !!S.settings.tourDone, run: () => maybeTour(true) },
  { key: 'account', label: 'Add another email account', icon: 'plus', done: () => S.accounts.length > 1, run: () => openAddAccount() },
  { key: 'signature', label: 'Add your signature', icon: 'draft', done: () => S.accounts.some(a => (a.signature || '').trim() || a.signatureImage), run: () => openSettings('accounts', (S.accounts[0] || {}).id) },
  { key: 'later', label: 'Schedule an email to send later', icon: 'sendLater', done: () => !!S.settings.triedSendLater || S.scheduled.length > 0,
    run: () => { openCompose({ mode: 'new' }); toast('Write your email, then pick a time from the arrow next to Send.'); } },
  { key: 'theme', label: 'Pick a look you like', icon: 'palette', done: () => !!S.settings.pickedTheme || (S.settings.palette && S.settings.palette !== 'barid'), run: () => openSettings('appearance') }
];
function startCard() {
  if (S.settings.startHidden || !S.accounts.length) return null;
  const steps = START_STEPS.map(x => ({ ...x, ok: x.done() }));
  const done = steps.filter(x => x.ok).length;
  if (done === steps.length) return null;
  const next = steps.find(x => !x.ok);
  return h('div', { class: 'start-card', role: 'region', 'aria-label': 'Getting started' },
    h('div', { class: 'sc-head' },
      h('div', { class: 'grow' }, h('b', null, 'Getting started'), h('span', { class: 'sc-count' }, `${done} of ${steps.length} done`)),
      h('button', { class: 'link-btn', onclick: () => { S.settings = { ...S.settings, startHidden: true }; api.call('setSettings', { startHidden: true }).catch(() => {}); renderReader(); } }, 'Hide')),
    h('div', { class: 'sc-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': steps.length, 'aria-valuenow': done },
      h('span', { style: { width: `${(done / steps.length) * 100}%` } })),
    h('ul', { class: 'sc-steps' }, steps.map(x => h('li', { class: x.ok ? 'ok' : '' },
      h('button', { class: 'sc-step', disabled: x.ok, onclick: x.run }, icon(x.ok ? 'check' : x.icon), h('span', null, x.label))))),
    h('button', { class: 'btn primary small', onclick: next.run }, 'Continue', icon('chevron')));
}

function messageCard(m, expanded) {
  if (m.error && !m.from) return h('div', { class: 'msg' }, h('div', { class: 'error-box' }, m.error));
  const card = h('div', { class: 'msg' + (expanded ? '' : ' collapsed') });
  const redraw = () => card.replaceWith(messageCard(m, true));
  const isMe = p => !!p?.address && S.accounts.some(a => sameAddress(a.email, p.address));
  const nameOf = p => (isMe(p) ? 'me' : displayName(p));
  const recipients = [...(m.to || []), ...(m.cc || [])];
  const fromAddr = m.from?.address || '';
  const openPerson = e => { e.stopPropagation(); if (fromAddr) showPerson(m.from); };
  const personTitle = fromAddr ? `All email with ${fromAddr}` : '';
  const msgBtn = (ic, title, run, cls = '') => h('button', { class: 'icon-btn ' + cls, title, onclick: e => { e.stopPropagation(); run(e); } }, icon(ic));
  const head = h('div', { class: 'msg-head' },
    h('button', { class: 'sender-link', title: personTitle, onclick: openPerson }, avatar(m.from, expanded ? 40 : 32)),
    h('div', { class: 'who' },
      h('div', { class: 'from-line' },
        h('button', { class: 'sender-link name', dir: 'auto', title: personTitle, onclick: openPerson }, displayName(m.from) || '(unknown sender)'),
        m.from?.name && fromAddr ? h('span', { class: 'addr' }, fromAddr) : null,
        m.important ? h('span', { class: 'imp-chip', title: 'The sender marked this email important' }, icon('important'), 'Important') : null),
      expanded
        ? h('button', { class: 'to-line', dir: 'auto', title: 'Show details', onclick: e => { e.stopPropagation(); m._details = !m._details; redraw(); } },
          h('span', null, recipients.length ? `to ${recipients.map(nameOf).join(', ')}` : 'to undisclosed recipients'), icon('down', m._details ? 'flip' : ''))
        : h('div', { class: 'snip', dir: 'auto' }, (m.text || '').replace(/\s+/g, ' ').slice(0, 140))),
    h('div', { class: 'msg-side' },
      m.attachments?.length && !expanded ? icon('clip', 'side-clip') : null,
      h('div', { class: 'date', title: fmtDate(m.date, true) }, fmtDate(m.date, expanded)),
      expanded && !m.error ? h('div', { class: 'msg-actions' },
        msgBtn('reply', 'Reply', () => openCompose({ mode: 'reply', message: m, accountId: m.accountId })),
        recipients.some(p => !isMe(p) && !sameAddress(p.address, fromAddr)) ? msgBtn('replyAll', 'Reply all', () => openCompose({ mode: 'replyAll', message: m, accountId: m.accountId })) : null,
        msgBtn('forward', 'Forward', () => openCompose({ mode: 'forward', message: m, accountId: m.accountId })),
        msgBtn('more', 'More', e => messageMenu(e.currentTarget, m, redraw))) : null));
  if (expanded && m._details) {
    const row = (label, list) => list && list.length ? h('div', { class: 'd-row' }, h('span', { class: 'd-k' }, label), h('span', { class: 'd-v', dir: 'auto' }, list.map(p => p.name ? `${p.name} <${p.address}>` : p.address).join(', '))) : null;
    const a = acct(m.accountId) || {};
    card._details = h('div', { class: 'msg-details' },
      row('From', m.from ? [m.from] : []), row('Reply to', (m.replyTo || []).filter(r => !sameAddress(r.address, fromAddr))), row('To', m.to), row('Cc', m.cc),
      h('div', { class: 'd-row' }, h('span', { class: 'd-k' }, 'Date'), h('span', { class: 'd-v' }, new Date(m.date).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }))),
      h('div', { class: 'd-row' }, h('span', { class: 'd-k' }, 'Account'), h('span', { class: 'd-v' }, h('span', { class: 'dot', style: { background: a.color } }), ' ', a.email || '')));
  }
  if (expanded && m.receiptTo && !m._receiptDone) card._receipt = h('div', { class: 'unsub-bar receipt-bar' }, icon('receipt'),
    h('span', { class: 'grow', dir: 'auto' }, `${displayName(m.from) || m.receiptTo} asked to know when you read this.`),
    h('button', { class: 'link-btn', onclick: async e => {
      e.stopPropagation();
      try { const r = await api.call('answerReceipt', m.id, true); m._receiptDone = true; redraw(); toast(r.sent ? `Read receipt sent to ${r.to}` : 'Done'); }
      catch (err) { toast(cleanErr(err), { error: true }); }
    } }, 'Send receipt'),
    h('button', { class: 'link-btn', onclick: async e => { e.stopPropagation(); await api.call('answerReceipt', m.id, false).catch(() => {}); m._receiptDone = true; redraw(); } }, 'Don\u2019t send'));
  if (expanded && m.labels && m.labels.length) card._labels = h('div', { class: 'label-row' }, ...m.labels.map(l => h('span', { class: 'label-chip' }, icon('tag'), l.replace(/^\[(Gmail|Google Mail)\]\//, ''))),
    h('button', { class: 'link-btn', onclick: e => { e.stopPropagation(); labelMenu(e.currentTarget, [m.id], m.accountId, m.labels, redraw, m); } }, 'Change'));
  if (expanded && m.unsubscribe) card._unsub = h('div', { class: 'unsub-bar' }, icon('unsubscribe'), h('span', { class: 'grow' }, 'This is a mailing list.'), h('button', { class: 'link-btn', onclick: () => unsubscribe(m) }, 'Unsubscribe'));
  head.addEventListener('contextmenu', e => { e.preventDefault(); messageMenu({ x: e.clientX, y: e.clientY }, m, redraw); });
  card.appendChild(head);
  if (card._details) card.appendChild(card._details);
  if (card._labels) card.appendChild(card._labels);
  if (card._receipt) card.appendChild(card._receipt);
  if (card._unsub) card.appendChild(card._unsub);
  if (!expanded) {
    card.addEventListener('click', async () => {
      if (m.lazy) {
        card.classList.add('loading-card');
        try { const full = await api.call('openMessage', m.id); Object.assign(m, full, { lazy: false }); }
        catch { m.lazy = false; }
      }
      const open = messageCard(m, true); open.classList.add('opening'); card.replaceWith(open);
    });
    return card;
  }
  head.style.cursor = 'pointer';
  head.addEventListener('click', e => { if (!e.target.closest('button')) card.replaceWith(messageCard(m, false)); });
  const bodyEl = h('div', { class: 'msg-body' });
  if (m.error) bodyEl.appendChild(h('div', { class: 'error-box' }, m.error));
  else {
    let allow = m.trustedSender || m._allowRemote;
    if (m.remoteCount && !allow) {
      bodyEl.appendChild(h('div', { class: 'img-banner' }, icon('image'), h('span', { class: 'grow' }, 'Pictures from the internet are blocked to protect your privacy.'),
        h('button', { class: 'link-btn', onclick: () => { m._allowRemote = true; card.replaceWith(messageCard(m, true)); } }, 'Show'),
        m.from?.address ? h('button', { class: 'link-btn', onclick: async () => { await api.call('trustSender', m.from.address); m.trustedSender = true; card.replaceWith(messageCard(m, true)); } }, 'Always from this sender') : null,
        h('button', { class: 'link-btn', title: 'Show pictures in every email from now on', onclick: async () => {
          S.settings = await api.call('setSettings', { loadRemoteImages: true });
          for (const x of S.thread || []) x.trustedSender = true;
          renderReader();
          toast('Pictures now show in every email. You can change this in Settings, Reading.');
        } }, 'Always for everyone')));
    }
    if (m.offline) bodyEl.appendChild(h('div', { class: 'img-banner' }, icon('info'), h('span', { class: 'grow' }, 'Showing the copy saved on this Mac (you are offline).')));
    if (m._showHeaders && m.headers) bodyEl.appendChild(h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: '11px', color: 'var(--muted)', overflowX: 'auto' } }, m.headers));
    if (m.invite) bodyEl.appendChild(inviteCard(m));
    bodyEl.appendChild(mailFrame(m, allow));
    if (m.attachments?.length) {
      if (m.attachments.length > 1) bodyEl.appendChild(h('button', { class: 'btn small', style: { marginBottom: '8px' }, onclick: () => api.saveAllAttachments(m.id, 50).catch(e => toast(cleanErr(e), { error: true })) }, icon('download'), `Save all ${m.attachments.length} attachments`));
      const canPreview = att => previewable(att.filename, att.contentType);
      const previewList = m.attachments.filter(canPreview);
      bodyEl.appendChild(h('div', { class: 'atts' }, m.attachments.map(att => h('div', {
        class: 'att' + (canPreview(att) ? ' can-preview' : ''), title: att.filename,
        // reachable with Tab: the whole name shows while it has focus, and Enter or Space previews it
        tabindex: '0', role: 'group', 'aria-label': `${att.filename}, ${fmtSize(att.size)}`,
        onclick: e => { if (!e.target.closest('button') && canPreview(att)) quickLook(m, previewList, previewList.indexOf(att)); },
        onkeydown: e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && canPreview(att)) { e.preventDefault(); quickLook(m, previewList, previewList.indexOf(att)); } }
      },
        h('div', { class: 'ext', style: { background: extColor(att.filename) } }, (att.filename.split('.').pop() || '').slice(0, 4)),
        h('div', { class: 'meta' }, h('div', { class: 'fn', dir: 'auto' }, att.filename), h('div', { class: 'sz' }, fmtSize(att.size))),
        canPreview(att)
          ? h('button', { class: 'icon-btn', title: 'Preview', onclick: () => quickLook(m, previewList, previewList.indexOf(att)) }, icon('eye'))
          : null,
        h('button', { class: 'icon-btn', title: 'Open', onclick: () => api.openAttachment(m.id, att.index).catch(err => toast(cleanErr(err), { error: true })) }, icon('external')),
        h('button', { class: 'icon-btn', title: 'Save', onclick: () => api.saveAttachment(m.id, att.index).catch(err => toast(cleanErr(err), { error: true })) }, icon('download'))))));
    }
  }
  card.appendChild(bodyEl);
  return card;
}

// ---------------------------------------------------------------- meeting invites

const ANSWER_WORDS = { yes: 'Going', maybe: 'Maybe', no: 'Not going' };

function inviteWhen(inv) {
  if (!inv.start) return '';
  const d = new Date(inv.start), e = inv.end ? new Date(inv.end) : null;
  const day = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  if (inv.allDay) {
    const days = e ? Math.round((e - d) / 864e5) : 1;
    return days > 1 ? `${day}, ${days} days` : `${day}, all day`;
  }
  const time = x => x.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (!e) return `${day} at ${time(d)}`;
  const sameDay = e.toDateString() === d.toDateString();
  return sameDay ? `${day}, ${time(d)} to ${time(e)}` : `${day} ${time(d)} to ${e.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time(e)}`;
}

function inviteCard(m) {
  const inv = m.invite;
  const card = h('div', { class: 'invite' + (inv.method === 'CANCEL' || inv.status === 'CANCELLED' ? ' cancelled' : '') });
  const draw = () => {
    const d = inv.start ? new Date(inv.start) : null;
    const going = inv.attendees.filter(a => a.status === 'ACCEPTED').length;
    const people = inv.attendees.length;
    const cancelled = inv.method === 'CANCEL' || inv.status === 'CANCELLED';
    const replyFrom = inv.method === 'REPLY' && inv.attendees[0];
    const answers = inv.canAnswer ? h('div', { class: 'invite-answers' }, ['yes', 'maybe', 'no'].map(k => h('button', {
      class: 'btn small' + (inv.answer === k ? ' chosen ' + k : ''), dataset: { answer: k },
      onclick: async e => {
        if (inv.answer === k || card.classList.contains('busy')) return;
        const btn = e.currentTarget;
        card.classList.add('busy');
        btn.textContent = 'Sending…';
        try {
          await api.call('respondInvite', m.id, k);
          inv.answer = k;
          toast(`${inv.organizer.name || inv.organizer.address} will see that you said ${k === 'yes' ? 'yes' : k === 'maybe' ? 'maybe' : 'no'}.`);
        } catch (err) { toast(cleanErr(err), { error: true }); }
        card.classList.remove('busy');
        draw();
      }
    }, k === 'yes' ? icon('check') : k === 'no' ? icon('x') : icon('question'), k === 'yes' ? 'Yes' : k === 'maybe' ? 'Maybe' : 'No'))) : null;
    fill(card,
      h('div', { class: 'invite-date' }, d ? [h('span', { class: 'mon' }, d.toLocaleDateString([], { month: 'short' })), h('span', { class: 'day' }, String(d.getDate())), h('span', { class: 'wd' }, d.toLocaleDateString([], { weekday: 'short' }))] : icon('calendar')),
      h('div', { class: 'invite-main' },
        h('div', { class: 'invite-kicker' }, cancelled ? 'Meeting cancelled' : replyFrom ? 'Answer to your invite' : inv.method === 'REQUEST' ? 'Meeting invite' : 'Event'),
        h('div', { class: 'invite-title', dir: 'auto' }, inv.summary || '(no title)'),
        h('div', { class: 'invite-line' }, icon('clock'), h('span', null, inviteWhen(inv) + (inv.recurring ? ' · repeats' : ''))),
        inv.location ? h('div', { class: 'invite-line', dir: 'auto' }, icon('mapPin'), h('span', null, inv.location)) : null,
        inv.organizer ? h('div', { class: 'invite-line' }, icon('users'), h('span', null, `From ${inv.organizer.name || inv.organizer.address}` + (people ? ` · ${people} invited${going ? `, ${going} going` : ''}` : ''))) : null,
        replyFrom ? h('div', { class: 'invite-line strong' }, `${replyFrom.name || replyFrom.address} said ${{ ACCEPTED: 'yes', TENTATIVE: 'maybe', DECLINED: 'no' }[replyFrom.status] || 'nothing yet'}`) : null,
        inv.canAnswer ? h('div', { class: 'invite-ask' }, inv.answer ? `You said: ${ANSWER_WORDS[inv.answer]}. Change it?` : 'Going?') : null,
        answers,
        h('div', { class: 'invite-foot' },
          h('button', { class: 'link-btn', title: 'Open it in your calendar app', onclick: () => api.openAttachment(m.id, inv.attachmentIndex).catch(err => toast(cleanErr(err), { error: true })) }, icon('calendar'), 'Add to calendar'))));
  };
  draw();
  return card;
}

// ---------------------------------------------------------------- attachment preview

function previewable(filename, contentType) {
  const n = String(filename || '').toLowerCase(), t = String(contentType || '').toLowerCase();
  return /\.(pdf|png|jpe?g|gif|webp|bmp|txt|csv|log|md|json|ics|vcf|xml)$/.test(n) || /^(application\/pdf|image\/(png|jpe?g|gif|webp|bmp)|text\/(plain|csv|calendar|markdown))/.test(t);
}

/** A look at an attachment without leaving the email: pictures, PDFs and text. Arrow keys go to the next one. */
async function quickLook(m, list, start = 0) {
  if (!list.length) return;
  document.querySelector('.quicklook')?.closest('.overlay')?.remove();
  let i = Math.max(0, start);
  let url = null;
  const stage = h('div', { class: 'ql-stage' });
  const title = h('div', { class: 'ql-title', dir: 'auto' });
  const count = h('span', { class: 'ql-count' });
  const prev = h('button', { class: 'icon-btn', title: 'Previous (←)', onclick: () => go(-1) }, icon('chevLeft'));
  const next = h('button', { class: 'icon-btn', title: 'Next (→)', onclick: () => go(1) }, icon('chevRight'));
  const close = () => { if (url) URL.revokeObjectURL(url); overlay.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = e => {
    if (e.key === 'Escape' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); go(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(-1); }
  };
  const box = h('div', { class: 'sheet quicklook' },
    h('div', { class: 'sheet-head' }, list.length > 1 ? prev : null, list.length > 1 ? next : null, title, count,
      h('button', { class: 'btn small', onclick: () => api.openAttachment(m.id, list[i].index).catch(err => toast(cleanErr(err), { error: true })) }, icon('external'), 'Open'),
      h('button', { class: 'btn small', onclick: () => api.saveAttachment(m.id, list[i].index).catch(err => toast(cleanErr(err), { error: true })) }, icon('download'), 'Save'),
      h('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: close }, icon('x'))),
    stage);
  const overlay = h('div', { class: 'overlay ql-overlay' }, box);
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  const show = async () => {
    const att = list[i];
    title.textContent = att.filename;
    count.textContent = list.length > 1 ? `${i + 1} of ${list.length}` : fmtSize(att.size);
    fill(stage, h('div', { class: 'ql-wait' }, 'Opening…'));
    try {
      const d = await api.attachmentData(m.id, att.index);
      if (list[i] !== att || !overlay.isConnected) return;
      if (url) { URL.revokeObjectURL(url); url = null; }
      const bytes = Uint8Array.from(atob(d.data), c => c.charCodeAt(0));
      if (d.kind === 'text') {
        fill(stage, h('pre', { class: 'ql-text', dir: 'auto' }, new TextDecoder().decode(bytes).slice(0, 400000)));
      } else {
        url = URL.createObjectURL(new Blob([bytes], { type: d.contentType }));
        fill(stage, d.kind === 'image' ? h('img', { class: 'ql-img', src: url, alt: att.filename }) : h('iframe', { class: 'ql-pdf', src: url + '#toolbar=0&navpanes=0&view=FitH', title: att.filename }));
      }
    } catch (err) {
      if (list[i] === att) fill(stage, h('div', { class: 'ql-wait' }, cleanErr(err)));
    }
  };
  const go = step => { if (list.length < 2) return; i = (i + step + list.length) % list.length; show(); };
  show();
}

// ---------------------------------------------------------------- an email in its own window

function openInWindow(t) {
  if (SOLO) return;
  api.openWindow({ id: t.id, messageIds: t.messageIds, latestId: t.latestId, subject: t.subject, accountId: t.accountId, flagged: !!t.flagged, unread: !!t.unread, date: t.date })
    .catch(err => toast(cleanErr(err), { error: true }));
}

function messageMenu(anchor, m, redraw) {
  const from = m.from || {};
  const mine = !from.address || S.accounts.some(a => sameAddress(a.email, from.address));
  const blocked = (S.settings.blockedSenders || []).includes(from.address);
  popover(anchor, [
    ...(from.address ? [
      { label: `All email with ${displayName(from)}`, icon: 'user', run: () => showPerson(from) },
      { label: 'Rules', icon: 'rules', hint: '\u203a', run: () => rulesMenu(anchor, from, m.accountId) },
      { label: 'Copy sender address', icon: 'clip', run: () => navigator.clipboard.writeText(from.address).then(() => toast('Address copied')).catch(() => {}) },
      mine ? null : { label: blocked ? `Unblock ${from.address}` : 'Block this sender', icon: 'spam', run: () => toggleBlock(from.address) },
      '-'] : []),
    { label: 'Forward as attachment', icon: 'attachMail', run: () => openCompose({ mode: 'forwardAttachment', message: m, accountId: m.accountId }) },
    m.labels ? { label: 'Labels…', icon: 'tag', run: () => labelMenu(anchor, [m.id], m.accountId, m.labels, redraw, m) } : null,
    '-',
    { label: 'Print', icon: 'external', run: () => api.printMessage(m.html, m.subject).catch(e => toast(cleanErr(e), { error: true })) },
    { label: 'Save as PDF', icon: 'download', run: () => api.savePdf(m.html, m.subject).catch(e => toast(cleanErr(e), { error: true })) },
    { label: 'Export .eml', icon: 'download', run: () => api.exportEml(m.id).catch(e => toast(cleanErr(e), { error: true })) },
    { label: 'Show original', icon: 'code', run: () => showOriginal(m) },
    { label: m._showHeaders ? 'Hide headers' : 'Show headers', icon: 'info', run: () => { m._showHeaders = !m._showHeaders; redraw(); } }
  ].filter(Boolean), { width: 270 });
}

/** Gmail labels: tick the ones this email should have. It stays where it is. */
async function labelMenu(anchor, ids, accountId, current, redraw, m) {
  let choices;
  try { choices = await api.call('labelChoices', accountId); } catch (e) { toast(cleanErr(e), { error: true }); return; }
  if (!choices) { toast('Labels only work with Gmail accounts.'); return; }
  const has = new Set(current || []);
  const items = choices.length
    ? choices.map(l => ({ label: l.replace(/^\[(Gmail|Google Mail)\]\//, ''), icon: has.has(l) ? 'check' : 'tag', run: async () => {
        const on = has.has(l);
        try {
          await api.call('setLabels', ids, on ? [] : [l], on ? [l] : []);
          if (m) m.labels = on ? (m.labels || []).filter(x => x !== l) : [...(m.labels || []), l];
          toast(on ? `Label ${l} removed` : `Labelled ${l}`);
          if (redraw) redraw();
        } catch (e) { toast(cleanErr(e), { error: true }); }
      } }))
    : [{ title: 'No labels yet. Right-click your account in the sidebar and choose New folder to make one.' }];
  popover(anchor, [{ title: 'Labels' }, ...items], { width: 260 });
}

/** The email exactly as it arrived, and whether the sender passed the checks mail servers run. */
async function showOriginal(m) {
  let o;
  try { o = await api.call('showOriginal', m.id); } catch (e) { toast(cleanErr(e), { error: true }); return; }
  const word = { pass: 'Passed', fail: 'Failed', softfail: 'Weak fail', neutral: 'No answer', none: 'Not set', temperror: 'Error', permerror: 'Error' };
  const tone = v => v === 'pass' ? 'ok' : /fail/.test(v || '') ? 'bad' : 'meh';
  const keys = ['spf', 'dkim', 'dmarc'].filter(k => o.checks[k]);
  const failed = keys.some(k => /fail/.test(o.checks[k]));
  const verdict = !keys.length ? 'This server didn\u2019t record any sender checks for this email.'
    : failed ? 'Careful: this email failed a sender check, so it may not really be from who it says.'
      : keys.every(k => o.checks[k] === 'pass') ? 'The sender passed every check, so it really came from their domain.' : 'Some checks gave no clear answer.';
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const sheet = h('div', { class: 'sheet orig-sheet' },
    h('div', { class: 'sheet-head' }, icon('code'), h('h2', null, 'Original email'),
      h('button', { class: 'icon-btn', title: 'Close', onclick: close }, icon('x'))),
    h('div', { class: 'orig-checks' },
      h('div', { class: 'orig-verdict ' + (failed ? 'bad' : keys.length ? 'ok' : 'meh') }, verdict),
      keys.length ? h('div', { class: 'orig-pills' }, ...keys.map(k => h('span', { class: 'orig-pill ' + tone(o.checks[k]) }, `${k.toUpperCase()}: ${word[o.checks[k]] || o.checks[k]}`))) : null),
    h('pre', { class: 'orig-source' }, o.source),
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn', onclick: () => navigator.clipboard.writeText(o.source).then(() => toast('Copied')).catch(() => {}) }, icon('clip'), 'Copy'),
      h('button', { class: 'btn', onclick: () => api.exportEml(m.id).catch(e => toast(cleanErr(e), { error: true })) }, icon('download'), 'Download .eml'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn primary', onclick: close }, 'Done')));
  const overlay = h('div', { class: 'overlay', onclick: e => { if (e.target === overlay) close(); } }, sheet);
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
}

async function unsubscribe(m) {
  const who = displayName(m.from);
  const how = m.unsubscribe.oneClick ? `Barid will ask ${who} to stop emailing you.`
    : m.unsubscribe.mail ? `Barid will send a short unsubscribe email from your account to ${who}.`
      : `${who}'s unsubscribe page will open in your browser.`;
  if (!(await api.confirm(`Unsubscribe from ${who}?`, how, 'Unsubscribe'))) return;
  try {
    const res = await api.call('unsubscribe', m.id);
    const t = currentThread();
    if (res.done === 'browser') toast('Finish on the page that opened in your browser.');
    else toast(`Unsubscribed from ${who}`, t ? { action: 'Archive', onAction: () => act('archive', [t]) } : {});
  } catch (err) { toast(cleanErr(err), { error: true }); }
}

/** How far to invert mail in dark mode so white paper lands exactly on the card colour, not on black. */
function paperInvertAmount(color) {
  const probe = document.createElement('span');
  probe.style.color = color; document.body.appendChild(probe);
  const rgb = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g); probe.remove();
  if (!rgb || rgb.length < 3) return 1;
  const light = rgb.slice(0, 3).reduce((sum, n) => sum + Number(n), 0) / 765;
  return Math.min(1, Math.max(0.8, 1 - light));
}

function mailFrame(m, allowRemote) {
  const css = getComputedStyle(document.documentElement);
  const v = name => css.getPropertyValue(name).trim();
  const isPlain = /^<div style="white-space:pre-wrap/.test(m.html || '');
  const paper = !isPlain; // HTML mail is designed for white paper; plain text follows the theme
  // in dark mode, turn the white paper dark the way Outlook does (pictures keep their real colours)
  const invert = paper && isDark() && S.settings.darkMessages !== false;
  const remote = allowRemote ? ' https: http:' : '';
  const fg = paper ? '#1b1c1f' : v('--text') || '#1b1c1f';
  const link = paper ? palette(S.settings.palette, false)['accent-strong'] : v('--accent-strong') || '#c9531f';
  const doc = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:${remote}; style-src 'unsafe-inline'${remote}; font-src data:${remote}">
<style>html,body{margin:0;background:transparent}body{padding:${paper ? (invert ? '6px 12px 12px' : '2px 2px 10px') : '2px 0'};font:14px/1.55 -apple-system,BlinkMacSystemFont,'SF Pro Text','SF Arabic','Geeza Pro','Segoe UI',sans-serif;color:${fg};word-wrap:break-word;overflow-wrap:anywhere;overflow-x:auto}
img{max-width:100%;height:auto}a{color:${link}}${invert ? 'img,video,picture,svg,[style*=background-image],[background]{filter:invert(1) hue-rotate(180deg)}' : ''}table{max-width:100%}pre{white-space:pre-wrap}body>:first-child,body>:first-child>:first-child{margin-top:0}blockquote{margin:8px 0;padding-left:12px;border-left:3px solid #d9d5cd;color:#6b6f76}</style></head>
<body dir="auto">${m.html || ''}</body></html>`;
  const frame = h('iframe', { class: 'mail-frame' + (paper ? ' paper' : '') + (invert ? ' invert' : ''), sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox', srcdoc: doc, title: 'Message' });
  // the turned-dark paper should melt into the card, not sit on it as a black block
  if (invert) { frame.style.background = '#fff'; frame.style.filter = `invert(${paperInvertAmount(v('--raised'))}) hue-rotate(180deg)`; }
  frame.addEventListener('load', () => {
    const d = frame.contentDocument;
    if (!d) return;
    // measure the body, not the page: the page is never shorter than the frame, which left a big gap under short emails
    // an email built wider than the pane (fixed-width newsletters, order mails) is shrunk to fit, like Apple Mail,
    // instead of showing scrollbars inside the message
    const fitWidth = () => {
      const b = d.body, de = d.documentElement;
      if (!b) return;
      b.style.zoom = '';
      const need = de.scrollWidth, have = de.clientWidth;
      if (need > have + 1) b.style.zoom = Math.max(0.5, have / need).toFixed(3);
    };
    const fit = () => {
      fitWidth();
      const b = d.body;
      // a shrunk email is measured as it shows on screen, so no gap is left under it
      const h = !b ? d.documentElement.scrollHeight : b.style.zoom ? Math.ceil(b.getBoundingClientRect().height) : Math.max(b.scrollHeight, b.offsetHeight);
      frame.style.height = Math.min(Math.max(h, 24), 20000) + 'px';
    };
    collapseQuote(d, m, fit);
    fit();
    new ResizeObserver(fit).observe(d.body);
    setTimeout(fit, 300);
    d.addEventListener('click', e => {
      const aEl = e.target.closest && e.target.closest('a[href]');
      if (!aEl) return;
      e.preventDefault();
      const href = aEl.getAttribute('href');
      if (/^mailto:/i.test(href)) handleMailto(href);
      else if (/^https?:/i.test(href)) api.openExternal(href);
    });
    d.addEventListener('keydown', e => document.dispatchEvent(new KeyboardEvent('keydown', e)));
  });
  return frame;
}

// Replies carry the whole conversation under them. In a thread you already see it above,
// so fold the old part behind a small ••• button, like Gmail and Mailbird.
function collapseQuote(d, m, fit) {
  if (m._showQuote || !S.thread || S.thread.length < 2) return;
  const q = d.querySelector('.gmail_quote, .yahoo_quoted, blockquote[type="cite"], .moz-cite-prefix');
  if (!q || !q.parentNode) return;
  const before = document.createRange();
  before.setStart(d.body, 0); before.setEndBefore(q);
  if (!before.toString().trim()) return; // the quote is all there is: keep it
  const parts = [q];
  if (q.classList.contains('moz-cite-prefix') && q.nextElementSibling) parts.push(q.nextElementSibling);
  parts.forEach(el => { el.style.display = 'none'; });
  const btn = d.createElement('button');
  btn.textContent = '•••';
  btn.title = 'Show the earlier messages';
  btn.setAttribute('style', 'display:block;margin:8px 0;padding:0 8px;height:18px;line-height:14px;border:1px solid #d9d5cd;border-radius:9px;background:#f2f0ec;color:#55585e;font:600 12px/14px -apple-system,sans-serif;cursor:pointer');
  btn.addEventListener('click', () => { m._showQuote = true; parts.forEach(el => { el.style.display = ''; }); btn.remove(); fit(); });
  q.parentNode.insertBefore(btn, q);
}

function reply(mode) {
  if (!S.thread || !S.thread.length) return;
  const target = [...S.thread].reverse().find(m => !m.error) || S.thread[S.thread.length - 1];
  openCompose({ mode, message: target, accountId: target.accountId });
}

// ---------------------------------------------------------------- actions

function idsOf(threads) { return threads.flatMap(t => t.messageIds); }

let lastShownThread = null;
const quickDrafts = new Map(); // conversation id -> { mode, html } typed in the quick reply
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function removeThreads(threads) {
  // the email was moved away: its own window has nothing left to show
  if (SOLO) setTimeout(() => window.close(), 350);
  // let the rows slide away before the list closes up (skipped when the Mac asks for less motion)
  const rows = threads.map(t => document.querySelector(`.row[data-id="${CSS.escape(t.id)}"]`)).filter(Boolean);
  if (rows.length && rows.length <= 30 && !reduceMotion.matches) {
    rows.forEach(r => { r.style.height = r.offsetHeight + 'px'; r.classList.add('leaving'); });
    setTimeout(() => dropThreads(threads), 190);
  } else dropThreads(threads);
}

function dropThreads(threads) {
  const gone = new Set(threads.map(t => t.id));
  const list = visibleThreads();
  const idx = list.findIndex(t => t.id === S.selected);
  S.threads = S.threads.filter(t => !gone.has(t.id));
  S.multi.clear();
  if (S.selected && gone.has(S.selected)) {
    const after = list.slice(idx + 1).find(t => !gone.has(t.id)) || list.slice(0, idx).reverse().find(t => !gone.has(t.id));
    S.selected = null; S.thread = null;
    renderRows();
    if (after) openThread(after); else renderReader();
  } else { renderRows(); renderReader(); }
}

// a message that offers to put the mail back where it was, for a slip of the finger
function undoable(text, token) {
  if (typeof token !== 'string') { toast(text); return; }
  toast(text, { action: 'Undo', ms: 7000, onAction: async () => {
    try { await api.call('undoMove', token); toast('Put back'); } catch (err) { toast(cleanErr(err), { error: true }); }
    refreshQuietly();
  } });
}

export async function act(kind, threads) {
  if (!threads.length) return;
  const ids = idsOf(threads);
  try {
    if (kind === 'deleteForever') {
      if (!(await api.confirm('Delete forever?', 'This cannot be undone.', 'Delete forever'))) return;
      removeThreads(threads);
      await api.call('deleteForever', ids);
      toast('Deleted forever');
    } else if (kind === 'archive' || kind === 'trash' || kind === 'spam') {
      removeThreads(threads);
      const token = await api.call(kind, ids);
      undoable(kind === 'archive' ? `Archived ${threads.length > 1 ? threads.length + ' conversations' : ''}`.trim() : kind === 'trash' ? 'Moved to Trash' : 'Marked as junk', token);
    } else if (kind === 'star') {
      const on = !threads.every(t => t.flagged);
      threads.forEach(t => { t.flagged = on; });
      renderRows(); renderReader();
      const targets = on ? threads.map(t => t.latestId) : ids;
      await api.call('setFlags', targets, { flagged: on });
    } else if (kind === 'unread' || kind === 'read') {
      const seen = kind === 'read';
      threads.forEach(t => { t.unread = seen ? 0 : 1; t.messageIds.forEach(id => { if (S.messages[id]) S.messages[id].flags.seen = seen; }); });
      if (!seen && threads.some(x => x.id === S.selected)) { S.selected = null; S.thread = null; }
      renderRows(); renderReader();
      await api.call('setFlags', seen ? ids : [threads[0].latestId, ...threads.slice(1).map(t => t.latestId)], { seen });
    } else if (kind === 'unsnooze') {
      removeThreads(threads);
      await api.call('unsnooze', ids);
      toast('Back in your inbox');
    }
  } catch (err) {
    toast(cleanErr(err), { error: true });
    loadView({ silent: true });
  }
}

function muteKeyOf(m) {
  const subj = String((m && m.subject) || '').replace(/^(re|fwd?)\s*:\s*/i, '').trim().toLowerCase();
  return `${((m && m.from) || {}).address || ''}|${subj}`;
}

async function editDraft(t) {
  const m = (S.thread || []).find(x => !x.error) || {};
  // everything the draft holds comes back: hidden copies and its files too (the files travel from the saved draft)
  const files = (m.attachments || []).filter(a => !a.inline);
  openCompose({
    mode: 'new', accountId: t.accountId,
    restore: {
      accountId: t.accountId, to: m.to || [], cc: m.cc || [], bcc: m.bcc || [],
      subject: m.subject || '', bodyHtml: m.html || '', text: m.text || '',
      forwardAttachments: files.map(a => ({ fromMessage: m.id, index: a.index, filename: a.filename })),
      serverDraftId: t.latestId
    }
  });
}

function moreMenu(anchor, t) {
  const latest = S.messages[t.latestId] || {};
  const from = (latest.from || {}).address || '';
  const blocked = (S.settings.blockedSenders || []).includes(from);
  const muted = (S.settings.mutedThreads || []).includes(muteKeyOf(latest));
  const m = (S.thread || []).filter(x => !x.error).pop() || {};
  popover(anchor, [
    from ? { label: `All email with ${displayName(latest.from)}`, icon: 'user', run: () => showPerson(latest.from) } : null,
    from ? { label: 'Rules', icon: 'rules', hint: '\u203a', run: () => rulesMenu(anchor, latest.from, t.accountId) } : null,
    from ? { label: blocked ? `Unblock ${from}` : `Block ${from}`, icon: 'spam', run: () => toggleBlock(from) } : null,
    { label: muted ? 'Unmute this conversation' : 'Mute this conversation', icon: 'clock', run: async () => {
      const list = S.settings.mutedThreads || [];
      const key = muteKeyOf(latest);
      await api.call('setSettings', { mutedThreads: muted ? list.filter(x => x !== key) : [...list, key] });
      toast(muted ? 'Conversation unmuted' : 'Conversation muted');
      loadView({ silent: true });
    } },
    '-',
    { label: 'Print', icon: 'external', run: () => api.printMessage(m.html, m.subject).catch(e => toast(cleanErr(e), { error: true })) },
    { label: 'Save as PDF', icon: 'download', run: () => api.savePdf(m.html, m.subject).catch(e => toast(cleanErr(e), { error: true })) },
    { label: 'Export .eml', icon: 'download', run: () => api.exportEml(m.id || t.latestId).catch(e => toast(cleanErr(e), { error: true })) },
    m.id ? { label: 'Forward as attachment', icon: 'attachMail', run: () => openCompose({ mode: 'forwardAttachment', message: m, accountId: m.accountId }) } : null,
    m.labels ? { label: 'Labels…', icon: 'tag', run: () => labelMenu(anchor, t.messageIds, t.accountId, m.labels, renderReader, m) } : null,
    m.id ? { label: 'Show original', icon: 'code', run: () => showOriginal(m) } : null,
    { label: m._showHeaders ? 'Hide headers' : 'Show headers', icon: 'info', run: () => { m._showHeaders = !m._showHeaders; renderReader(); } }
  ].filter(Boolean), { width: 280 });
}

// Right-click on a row (or its ••• button): everything you can do to it, like Mail and Mailbird.
function rowMenu(anchor, t) {
  const threads = S.multi.has(t.id) && S.multi.size > 1 ? selectedThreads() : [t];
  const many = threads.length > 1;
  const latest = S.messages[t.latestId] || {};
  const from = latest.from || {};
  const mine = !from.address || S.accounts.some(a => sameAddress(a.email, from.address));
  const blocked = (S.settings.blockedSenders || []).includes(from.address);
  const inTrash = S.view.box === 'trash';
  const anyUnread = threads.some(x => x.unread);
  const allStarred = threads.every(x => x.flagged);
  const openThen = mode => async () => {
    if (S.selected !== t.id || !S.thread) await openThread(t);
    if (S.selected === t.id) reply(mode);
  };
  popover(anchor, [
    ...(many ? [{ title: `${threads.length} conversations` }] : [
      { label: 'Reply', icon: 'reply', hint: 'R', run: openThen('reply') },
      { label: 'Reply all', icon: 'replyAll', hint: 'A', run: openThen('replyAll') },
      { label: 'Forward', icon: 'forward', hint: 'F', run: openThen('forward') },
      '-']),
    { label: anyUnread ? 'Mark as read' : 'Mark as unread', icon: anyUnread ? 'mailOpen' : 'unread', hint: 'U', run: () => act(anyUnread ? 'read' : 'unread', threads) },
    { label: allStarred ? 'Remove star' : 'Star', icon: allStarred ? 'starFill' : 'star', hint: 'S', run: () => act('star', threads) },
    S.view.box === 'snoozed'
      ? { label: 'Unsnooze', icon: 'inbox', run: () => act('unsnooze', threads) }
      : { label: 'Snooze…', icon: 'clock', hint: 'B', run: () => snoozeMenu(anchor, threads) },
    { label: 'Move to…', icon: 'move', hint: 'V', run: () => moveMenu(anchor, threads) },
    '-',
    { label: 'Archive', icon: 'archive', hint: 'E', run: () => act('archive', threads) },
    { label: 'Junk', icon: 'spam', hint: '!', run: () => act('spam', threads) },
    { label: inTrash ? 'Delete forever' : 'Delete', icon: 'trash', hint: '#', run: () => act(inTrash ? 'deleteForever' : 'trash', threads) },
    ...(many || !from.address ? [] : [
      '-',
      { label: `All email with ${displayName(from)}`, icon: 'user', run: () => showPerson(from) },
      { label: 'Rules', icon: 'rules', hint: '\u203a', run: () => rulesMenu(anchor, from, t.accountId) },
      mine ? null : { label: blocked ? `Unblock ${from.address}` : 'Block this sender', icon: 'spam', run: () => toggleBlock(from.address) }
    ])
  ].filter(Boolean), { width: 270 });
}

const sameAddress = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

function makeRule(person, accountId) {
  openSettings('rules', null, { rule: { field: 'from', contains: person.address, accountId: accountId || '' } });
}

// Right-click › Rules, the way Outlook does it: one click to always move a sender's mail, or the full rule editor.
function rulesMenu(anchor, person, accountId) {
  const name = displayName(person) || person.address;
  popover(anchor, [
    { title: 'Rules' },
    accountId ? { label: `Always move messages from ${name}…`, icon: 'move', run: () => quickMoveRule(anchor, person, accountId) } : null,
    { label: 'Create rule…', icon: 'plus', run: () => makeRule(person, accountId) },
    { label: 'Manage rules…', icon: 'rules', run: () => openSettings('rules') }
  ].filter(Boolean), { width: 290 });
}

async function quickMoveRule(anchor, person, accountId) {
  if (!S.folders[accountId]) await loadFolders(accountId);
  const skip = new Set(['\\Inbox', '\\Drafts', '\\Sent', '\\Flagged', '\\All']);
  const make = async folder => {
    const rule = { id: Date.now().toString(36), field: 'from', contains: person.address, action: 'move', folder, accountId, enabled: true };
    S.settings = await api.call('setSettings', { rules: [...(S.settings.rules || []), rule] });
    let n = 0;
    try { n = await api.call('runRuleNow', rule); } catch (err) { toast(cleanErr(err), { error: true }); }
    toast(`Email from ${displayName(person) || person.address} now goes to ${folder}${n ? `. Moved ${n} from your inbox.` : '.'}`);
    loadView({ silent: true });
  };
  const items = (S.folders[accountId] || []).filter(f => !skip.has(f.specialUse) && f.path !== 'INBOX')
    .map(f => ({ label: folderLabel(f), icon: SPECIAL_ICON[f.specialUse] || 'folder', run: () => make(f.path) }));
  popover(anchor, [{ title: 'Always move to' }, { label: 'New folder…', icon: 'folderPlus', run: () => newFolderDialog({ accountId, onMade: f => make(f.path) }) }, '-', ...items], { width: 260 });
}

async function toggleBlock(address) {
  const list = S.settings.blockedSenders || [];
  const blocked = list.includes(address);
  if (!blocked && !(await api.confirm(`Block ${address}?`, 'Their new email goes straight to Junk. You can unblock them any time.', 'Block'))) return;
  await api.call('setSettings', { blockedSenders: blocked ? list.filter(x => x !== address) : [...list, address] });
  toast(blocked ? `${address} unblocked` : `${address} blocked. Their mail goes to Junk.`);
  loadView({ silent: true });
}

// ---------------------------------------------------------------- one person's mail
// Click a sender's name or picture: every email to or from them, in every account.
export async function showPerson(p) {
  const address = String(p?.address || '').trim();
  if (!address) return;
  closeApp();
  S.person = { address, name: p.name || '' };
  S.listFilter = '';
  S.personInfo = null;
  S.query = `with:${address}`;
  S.selected = null; S.thread = null; S.multi.clear();
  renderList(); renderReader();
  api.call('person', address).then(info => { if (S.person?.address === address) { S.personInfo = info; renderList(); } }).catch(() => {});
  await runSearch(S.query);
  renderReader();
}

function personPanel() {
  const p = S.person;
  const info = S.personInfo || {};
  const name = p.name || info.name || p.address;
  const all = S.threads || [];
  const files = all.filter(t => t.hasAttachments).length;
  const unread = all.filter(t => t.unread).length;
  return h('section', { class: 'person-panel', 'aria-label': `Email with ${name}` },
    h('div', { class: 'pp-head' },
      avatar({ name, address: p.address }, 64),
      h('div', { class: 'pp-id' },
        h('h2', { dir: 'auto' }, name),
        h('div', { class: 'pp-addr' }, p.address),
        h('div', { class: 'pp-stats' },
          h('span', null, `${all.length} conversations`),
          unread ? h('span', null, `${unread} unread`) : null,
          files ? h('span', null, `${files} with files`) : null)),
      h('div', { class: 'pp-actions' },
        h('button', { class: 'btn primary', onclick: () => openCompose({ mode: 'new', to: [{ name: p.name || info.name || '', address: p.address }] }) }, icon('compose'), 'Email'),
        h('button', { class: 'btn', onclick: () => openContacts({ name, address: p.address }) }, icon('book'), info.saved ? 'Contact' : 'Save'),
        h('button', { class: 'btn', title: 'Look this person up on LinkedIn', onclick: () =>
          api.openExternal(`https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(name !== p.address ? name : p.address)}`) },
          icon('external'), 'LinkedIn'))),
    h('div', { class: 'pp-list' },
      S.loading ? h('div', { class: 'empty' }, 'Loading all your email with them…')
        : !all.length ? h('div', { class: 'empty' }, 'No email with this person yet.')
        : all.map(t => {
            const latest = S.messages[t.latestId] || {};
            return h('button', { class: 'pp-row' + (t.unread ? ' unread' : ''), onclick: () => openThread(t) },
              h('span', { class: 'pp-row-main' },
                h('span', { class: 'pp-subj', dir: 'auto' }, t.subject || '(no subject)'),
                h('span', { class: 'pp-prev', dir: 'auto' }, latest.preview || '')),
              t.hasAttachments ? icon('clip') : null,
              t.count > 1 ? h('span', { class: 'count-pill' }, t.count) : null,
              h('span', { class: 'pp-when' }, fmtDate(t.date)));
          })));
}

function personCard() {
  const p = S.person;
  const info = S.personInfo || {};
  const name = p.name || info.name || p.address;
  const all = S.threads || [];
  const files = all.filter(t => t.hasAttachments).length;
  const unread = all.filter(t => t.unread).length;
  const last = all.reduce((n, t) => Math.max(n, t.date || 0), 0);
  const tab = (key, label, n) => h('button', { class: 'ptab' + ((S.listFilter || '') === key ? ' on' : ''), onclick: () => { S.listFilter = key; renderList(); } },
    label, n ? h('span', { class: 'ptab-n' }, n) : null);
  // a contact page like Mailbird's: who they are, what you can do, and your mail with them
  return h('div', { class: 'person-card' },
    h('div', { class: 'person-top' },
      h('div', { class: 'person-photo' }, avatar({ name, address: p.address }, 64)),
      h('div', { class: 'person-id' },
        h('div', { class: 'pname', dir: 'auto' }, name),
        name !== p.address ? h('div', { class: 'paddr' }, p.address) : null,
        h('div', { class: 'pmeta' },
          info.company ? h('span', { dir: 'auto' }, info.company) : null,
          info.phone ? h('span', null, info.phone) : null,
          info.wrote ? h('span', { class: 'pbadge' }, icon('check'), 'You write to each other') : null,
          info.blocked ? h('span', { class: 'pbadge bad' }, icon('spam'), 'Blocked') : null,
          last ? h('span', null, `Last email ${fmtDate(last)}`) : null)),
      h('button', { class: 'icon-btn person-close', title: 'Close', onclick: clearSearch }, icon('x'))),
    h('div', { class: 'person-actions' },
      h('button', { class: 'pact primary', onclick: () => openCompose({ mode: 'new', to: [{ name: p.name || info.name || '', address: p.address }] }) }, icon('compose'), h('span', null, 'Email')),
      h('button', { class: 'pact', onclick: () => { navigator.clipboard.writeText(p.address).then(() => toast('Address copied')).catch(() => {}); } }, icon('clip'), h('span', null, 'Copy')),
      h('button', { class: 'pact', onclick: () => openContacts({ name, address: p.address }) }, icon('book'), h('span', null, info.saved ? 'Contact' : 'Save')),
      h('button', { class: 'pact', onclick: e => rulesMenu(e.currentTarget, p, (all[0] || {}).accountId || '') }, icon('rules'), h('span', null, 'Rules')),
      h('button', { class: 'pact', onclick: () => toggleBlock(p.address).then(() => api.call('person', p.address).then(i => { S.personInfo = i; renderList(); }).catch(() => {})) }, icon('spam'), h('span', null, info.blocked ? 'Unblock' : 'Block'))),
    h('div', { class: 'person-tabs' },
      tab('', 'Emails', all.length || null),
      tab('unread', 'Unread', unread || null),
      tab('files', 'Files', files || null)));
}

function snoozeMenu(anchor, threads) {
  const now = new Date();
  const at = (d, hh, mm = 0) => { const x = new Date(d); x.setHours(hh, mm, 0, 0); return x; };
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  const later = new Date(now.getTime() + 3 * 3600 * 1000);
  const evening = at(now, 18);
  const weekend = new Date(now); weekend.setDate(now.getDate() + ((6 - now.getDay() + 7) % 7 || 7));
  const nextWeek = new Date(now); nextWeek.setDate(now.getDate() + ((1 - now.getDay() + 7) % 7 || 7));
  const opts = [
    { label: 'Later today', when: later, hint: later.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) },
    ...(evening > later ? [{ label: 'This evening', when: evening, hint: '6:00 PM' }] : []),
    { label: 'Tomorrow', when: at(tomorrow, 8), hint: at(tomorrow, 8).toLocaleDateString([], { weekday: 'short' }) + ' 8:00 AM' },
    { label: 'This weekend', when: at(weekend, 9), hint: at(weekend, 9).toLocaleDateString([], { weekday: 'short' }) + ' 9:00 AM' },
    { label: 'Next week', when: at(nextWeek, 8), hint: at(nextWeek, 8).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) }
  ];
  const custom = h('input', { type: 'datetime-local', onchange: e => { const v = new Date(e.target.value); if (v > new Date()) { closePopover(); doSnooze(threads, v); } } });
  popover(anchor, [{ title: 'Snooze until' }, ...opts.map(o => ({ label: o.label, hint: o.hint, icon: 'clock', run: () => doSnooze(threads, o.when) })), '-', { title: 'Pick a date and time' }, { el: custom }], { width: 260 });
}

async function doSnooze(threads, when) {
  removeThreads(threads);
  try {
    await api.call('snooze', idsOf(threads), when.getTime());
    toast(`Snoozed until ${fmtDate(when.getTime(), true)}`);
  } catch (err) { toast(cleanErr(err), { error: true }); loadView({ silent: true }); }
}

async function moveMenu(anchor, threads) {
  const accountId = threads[0].accountId;
  if (!S.folders[accountId]) await loadFolders(accountId);
  const fromPath = S.messages[threads[0].latestId]?.path;
  const items = (S.folders[accountId] || []).filter(f => f.path !== fromPath && f.specialUse !== '\\Flagged' && f.specialUse !== '\\All')
    .map(f => ({ label: folderLabel(f), icon: SPECIAL_ICON[f.specialUse] || 'folder', run: async () => {
      removeThreads(threads);
      try { undoable(`Moved to ${folderLabel(f)}`, await api.call('moveTo', idsOf(threads), f.path)); } catch (err) { toast(cleanErr(err), { error: true }); loadView({ silent: true }); }
    } }));
  for (const other of S.accounts.filter(x => x.id !== accountId)) {
    if (!S.folders[other.id]) await loadFolders(other.id);
    items.push({ title: `Move to ${other.label || other.email}` });
    for (const f of (S.folders[other.id] || []).filter(f => f.specialUse !== '\\Flagged' && f.specialUse !== '\\All')) {
      items.push({ label: folderLabel(f), icon: SPECIAL_ICON[f.specialUse] || 'folder', run: async () => {
        removeThreads(threads);
        try { await api.call('copyToAccount', idsOf(threads), other.id, f.path, true); toast(`Moved to ${folderLabel(f)} in ${other.label || other.email}`); }
        catch (err) { toast(cleanErr(err), { error: true }); loadView({ silent: true }); }
      } });
    }
  }
  popover(anchor, [{ title: 'Move to' }, { label: 'New folder…', icon: 'folderPlus', run: () => newFolderDialog({ accountId, threads }) }, '-', ...items], { width: 260 });
}

export async function refresh() {
  const all = refreshEveryFolder();
  await loadView();
  for (const a of S.accounts) if (S.expanded.has(a.id) || !S.folders[a.id]) loadFolders(a.id);
  await all;
}

// the refresh button also catches up every folder, not only the one on screen
async function refreshEveryFolder() {
  if (S.refreshingAll || !S.accounts.length) return;
  S.refreshingAll = true;
  renderListHead(); renderSidebarFoot();
  try { await api.call('refreshAllFolders'); } catch { /* the view itself still refreshed */ }
  S.refreshingAll = false;
  S.lastSync = Date.now();
  renderListHead(); renderSidebarFoot();
  refreshQuietly();
}

// ---------------------------------------------------------------- keyboard

function move(delta) {
  const list = visibleThreads();
  if (!list.length) return;
  const i = list.findIndex(t => t.id === S.selected);
  const next = list[Math.max(0, Math.min(list.length - 1, i === -1 ? 0 : i + delta))];
  if (next && next.id !== S.selected) {
    const fromList = document.activeElement && document.activeElement.closest && document.activeElement.closest('.row');
    S.multi.clear(); openThread(next);
    if (fromList) requestAnimationFrame(() => rowFor(next.id)?.focus({ preventScroll: true }));
  }
}

function typing(e) {
  const el = e.target;
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closePopover(); if (document.querySelector('.overlay')) return; if (document.querySelector('.tour')) { endTour(); api.call('setSettings', { tourDone: true }).catch(() => {}); return; } if (closeApp()) { renderSidebar(); return; } if (S.multi.size) { S.multi.clear(); renderRows(); renderReader(); } else if (S.settings.readingPane === 'off' && S.selected) closeReader(); return; }
  // ⌘F jumps to search from anywhere, like Outlook and Mailbird
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f' && !document.querySelector('.overlay, .compose')) { const box = $('searchInput'); if (box) { e.preventDefault(); box.focus(); box.select(); return; } }
  // ⌘Z takes back the last send, archive or delete while its Undo is still on screen
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing(e)) { const u = undoToast(); if (u) { e.preventDefault(); u.click(); return; } }
  if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.overlay, .welcome:not(.hidden), .tour')) return;
  // with an app open the email list is hidden, so mail keys would act on mail you can't see
  if (openAppId()) return;
  const sel = selectedThreads();
  const k = e.key;
  const map = {
    j: () => move(1), ArrowDown: () => move(1), k: () => move(-1), ArrowUp: () => move(-1),
    c: () => openCompose({ mode: 'new' }), r: () => reply('reply'), a: () => reply('replyAll'), f: () => reply('forward'),
    e: () => act('archive', sel), '#': () => act('trash', sel), Backspace: () => act('trash', sel), Delete: () => act('trash', sel),
    '!': () => act('spam', sel), s: () => act('star', sel), u: () => act(sel[0] && sel[0].unread ? 'read' : 'unread', sel),
    b: () => sel.length && snoozeMenu(document.querySelector('.row.sel') || $('listHead'), sel),
    v: () => sel.length && moveMenu(document.querySelector('.row.sel') || $('listHead'), sel),
    '/': () => $('searchInput')?.focus(), '?': () => showShortcuts(),
    g: () => setView({ kind: 'unified', box: 'inbox' }),
    N: () => newFolderDialog(sel.length ? { threads: sel } : {})
  };
  if (map[k]) { e.preventDefault(); map[k](); }
});

// ---------------------------------------------------------------- boot

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => S.settings.theme === 'dark' || (S.settings.theme !== 'light' && darkQuery.matches);

export function applySettings(s) {
  const prev = S.settings;
  const paneChanged = (prev.readingPane && prev.readingPane !== s.readingPane) || (prev.newestFirst !== undefined && prev.newestFirst !== s.newestFirst);
  const lookChanged = ['theme', 'palette', 'darkMessages', 'accentColor'].some(k => prev[k] !== undefined && prev[k] !== s[k]);
  S.settings = s;
  if (JSON.stringify(prev.autoReply || {}) !== JSON.stringify(s.autoReply || {}) && $('sidebar')) renderSidebar();
  paintTheme();
  const b = document.body.classList;
  b.toggle('glass', window.barid.platform === 'darwin' && s.glass !== false);
  b.toggle('compact', s.density === 'compact');
  b.toggle('spacious', s.density === 'spacious');
  for (const p of ['right', 'bottom', 'off']) b.toggle('pane-' + p, (s.readingPane || 'right') === p);
  b.toggle('prev-1', s.previewLines === 1);
  b.toggle('prev-0', s.previewLines === 0);
  b.toggle('no-avatars', s.showAvatars === false);
  for (const l of ['barid', 'mailbird', 'outlook']) b.toggle('look-' + l, (s.look || 'barid') === l);
  if ((paneChanged || (lookChanged && S.thread)) && document.getElementById('reader')) renderReader();
}
// Match Mac: follow the system when it switches between light and dark
darkQuery.addEventListener('change', () => { paintTheme(); if (S.thread) renderReader(); });

export function paintTheme() {
  const s = S.settings;
  const dark = isDark();
  const paint = () => applyTheme(s.palette, dark, { accent: s.accentColor, backdrop: s.backdrop, font: s.font, backdropImage: S.backdropImage });
  // switching between light and dark crossfades in about 180ms; with Reduce motion on it just switches
  const was = document.documentElement.dataset.mode;
  const flips = was && was !== (dark ? 'dark' : 'light');
  if (flips && document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches && document.visibilityState === 'visible') {
    const vt = document.startViewTransition(() => { paint(); if (S.thread && $('reader')) renderReader(); });
    // a second switch while one is fading just skips the first fade; that's fine, not an error
    for (const p of [vt.ready, vt.finished, vt.updateCallbackDone]) p.catch(() => {});
  } else paint();
}

function renderAll() { renderSidebar(); renderList(); renderReader(); }

// a call that never answers would leave the window empty, so give up after a while
const withTimeout = (promise, ms, what) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error(`${what} did not answer after ${ms / 1000} seconds`)), ms))]);

/** A window with one email: just the reader, with its toolbar. */
async function bootSolo() {
  document.body.classList.add('solo');
  document.title = SOLO.subject || 'Barid';
  const first = await withTimeout(api.call('settings'), 15000, 'Barid\u2019s mail engine');
  if (first.backdrop === 'custom') S.backdropImage = await window.barid.backdrop.get().catch(() => '');
  applySettings(first);
  S.accounts = await api.call('listAccounts');
  S.view = { kind: 'unified', box: 'inbox' };
  S.threads = [SOLO];
  renderAll();
  api.on('settings', st => applySettings(st));
  await openThread(SOLO);
}

async function boot() {
  if (SOLO) return bootSolo();
  const first = await withTimeout(api.call('settings'), 15000, 'Barid\u2019s mail engine');
  if (first.backdrop === 'custom') S.backdropImage = await window.barid.backdrop.get().catch(() => '');
  applySettings(first);
  await initApps(() => { renderSidebar(); refreshAppPanes(); }).catch(() => {});
  renderAll();
  await reloadAccounts();
  if (S.accounts.length) loadView({ cachedFirst: true });

  api.on('mail-changed', () => refreshQuietly());
  // unread counts for any folder that changed on the server, without asking for the whole list again
  api.on('folders-changed', list => {
    let touched = false;
    for (const c of list || []) {
      const f = (S.folders[c.accountId] || []).find(x => x.path === c.path);
      if (f && (f.unseen !== c.unseen || f.total !== c.total)) { f.unseen = c.unseen; f.total = c.total; touched = true; }
    }
    if (touched) { renderSidebar(); refreshToday(); }
  });
  api.on('folders-progress', p => {
    S.folderSync = p;
    if (!p.running) { S.lastSync = p.at || Date.now(); for (const a of S.accounts) loadFolders(a.id); setTimeout(renderSidebarFoot, 61000); }
    renderSidebarFoot();
  });
  // drafts, templates, auto replies and the like don't change the list, so saving them doesn't redraw it
  const quietKeys = new Set(['composeDraft', 'composeDrafts', 'templates', 'autoReply', 'undoSeconds', 'oauth', 'trackingUrl', 'trackingKey', 'recentSearches', 'savedSearches', 'tourDone', 'rules', 'notify', 'sounds', 'startHidden', 'triedSendLater', 'pickedTheme']);
  let lastSettings = S.settings;
  api.on('settings', s => {
    const changed = Object.keys({ ...lastSettings, ...s }).filter(k => JSON.stringify(lastSettings[k]) !== JSON.stringify(s[k]));
    lastSettings = s;
    applySettings(s);
    if (changed.some(k => !quietKeys.has(k))) renderRows();
    // the Getting started card ticks its steps as they happen (tour done, a signature, a theme)
    if (document.querySelector('#reader .today') && changed.some(k => ['tourDone', 'startHidden', 'triedSendLater', 'pickedTheme', 'palette', 'defaultAccountId'].includes(k))) renderReader();
  });
  api.on('account-status', st => {
    const prev = S.status[st.accountId];
    S.status[st.accountId] = st;
    if (!prev || prev.state !== st.state) renderSidebar();
  });
  api.on('open-message', async id => {
    let t = S.threads.find(x => x.messageIds.includes(id));
    // the email may be in the inbox while another folder is on screen
    if (!t) {
      closeApp();
      if (S.view.kind !== 'unified' || S.view.box !== 'inbox' || S.searchMode) { setView({ kind: 'unified', box: 'inbox' }); }
      await loadView({ silent: true });
      t = S.threads.find(x => x.messageIds.includes(id));
    }
    if (t) openThread(t);
  });
  api.on('mailto', url => handleMailto(url));
  api.on('rules-paused', () => toast('Barid paused a rule that was sending almost every email to Trash. Check Settings › Rules.'));
  api.on('outbox', list => { S.scheduled = list; renderSidebar(); if (S.view.box === 'scheduled') renderRows(); });
  api.on('scheduled-sent', info => (info.rejected && info.rejected.length
    ? toast(`Scheduled email sent: ${info.subject || '(no subject)'}, but ${info.rejected.join(', ')} ${info.rejected.length === 1 ? 'was' : 'were'} refused by the mail server.`, { error: true, ms: 15000 })
    : toast(`Scheduled email sent: ${info.subject || '(no subject)'}`)));
  api.on('auto-replied', info => toast(`Automatic reply sent to ${(info.to || []).slice(0, 2).join(', ')}${info.count > 2 ? ` and ${info.count - 2} more` : ''}`));
  api.call('listScheduled').then(list => { S.scheduled = list; renderSidebar(); }).catch(() => {});
  api.on('command', cmd => {
    const sel = selectedThreads();
    const go = box => setView({ kind: 'unified', box });
    const cmds = {
      compose: () => openCompose({ mode: 'new' }), settings: () => openSettings(), 'add-account': () => openAddAccount(),
      'go-inbox': () => go('inbox'), 'go-unread': () => go('unread'), 'go-flagged': () => go('flagged'), 'go-snoozed': () => go('snoozed'), 'go-sent': () => go('sent'),
      search: () => $('searchInput')?.focus(), refresh: () => refresh(),
      reply: () => reply('reply'), 'reply-all': () => reply('replyAll'), forward: () => reply('forward'),
      archive: () => act('archive', sel), trash: () => act('trash', sel), 'toggle-read': () => act(sel[0] && sel[0].unread ? 'read' : 'unread', sel),
      'toggle-star': () => act('star', sel), 'check-updates': () => checkForUpdates(), snooze: () => sel.length && snoozeMenu($('listHead'), sel), shortcuts: () => showShortcuts()
    };
    if (cmds[cmd]) cmds[cmd]();
  });
  S.update = await window.barid.update.state();
  api.on('update', st => { S.update = st; renderSidebarFoot(); });
  const pending = await api.takeMailto();
  if (pending) handleMailto(pending);

  // a safety net only: the Inbox updates the moment mail arrives and every other folder is
  // checked by the mail engine, so a full look is needed just every few minutes
  setInterval(() => {
    if (!S.accounts.length || S.searchMode) return;
    if (Date.now() - S.lastSync > 4 * 60 * 1000) refreshQuietly();
  }, 60 * 1000);
  // back online after Wi-Fi drops or changes: reconnect straight away
  window.addEventListener('online', () => { renderList(); if (S.accounts.length) api.call('reconnect').then(() => refreshQuietly()).catch(() => {}); });
  window.addEventListener('offline', () => renderList());
  window.addEventListener('focus', () => { if (S.accounts.length && Date.now() - S.lastSync > 60 * 1000 && !S.searchMode) refreshQuietly(); });
}

window.addEventListener('error', e => window.barid.log('error', `${e.message} at ${e.filename || ''}:${e.lineno || ''}`));
window.addEventListener('unhandledrejection', e => window.barid.log('error', `unhandled: ${(e.reason && (e.reason.stack || e.reason.message)) || e.reason}`));

/**
 * Shown instead of an empty window when Barid can't draw: what went wrong and
 * three ways out, so there is always something to click.
 */
function showRescue(err) {
  const message = String((err && (err.message || err)) || 'Unknown problem');
  window.barid.log('error', 'could not open: ' + ((err && err.stack) || message));
  window.__baridDrawn = true;
  document.body.className = '';
  const card = h('div', { class: 'rescue' },
    h('div', { class: 'rescue-card' },
      h('img', { class: 'logo', src: 'logo.svg', alt: '' }),
      h('h1', null, 'Barid couldn\u2019t open its window'),
      h('p', null, 'Your email and accounts are safe. Try again, or open Barid with the standard look.'),
      h('pre', { class: 'rescue-error' }, message),
      h('div', { class: 'rescue-actions' },
        h('button', { class: 'btn primary', onclick: () => location.reload() }, 'Try again'),
        h('button', { class: 'btn', onclick: async () => {
          try { await withTimeout(api.call('setSettings', { glass: false, backdrop: 'none', accentColor: '', font: 'system', palette: 'barid', readingPane: 'right', textSize: 'medium' }), 8000, 'Saving'); } catch { /* reload anyway */ }
          location.reload();
        } }, 'Open with the standard look'),
        h('button', { class: 'btn', onclick: () => window.barid.showLog() }, 'Show the log'))));
  document.body.replaceChildren(card);
}

window.__baridStarted = true;
// the help screen counts as drawn too, so the window isn't reloaded out from under it
boot().then(() => { window.__baridDrawn = true; window.barid.ready(); }).catch(err => { window.__baridDrawn = true; showRescue(err); window.barid.ready(); });


// ---------- contacts ----------

/** Your address book, like Mailbird's Contacts: people you write to, and the ones you add yourself. */
async function openContacts(select) {
  let list = [];
  let current = null; // the contact being edited; { isNew: true } for a new one
  let q = '';
  const search = h('input', { class: 'input', placeholder: 'Search contacts', spellcheck: false, oninput: e => { q = e.target.value; load(); } });
  const listEl = h('div', { class: 'ct-list' });
  const pane = h('div', { class: 'ct-pane' });
  const countEl = h('span', { class: 'ct-count' });
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = e => { if (e.key === 'Escape' && !e.target.closest('input,textarea')) { e.stopPropagation(); close(); } };

  async function load() {
    try { list = await api.call('listContacts', q); } catch (e) { toast(cleanErr(e), { error: true }); list = []; }
    countEl.textContent = `${list.length} ${list.length === 1 ? 'person' : 'people'}`;
    drawList();
  }
  function drawList() {
    fill(listEl, list.length ? list.map(c => h('button', {
      class: 'ct-row' + (current && !current.isNew && current.address === c.address ? ' active' : ''),
      onclick: () => { current = c; drawList(); drawPane(); }
    }, avatar({ name: c.name, address: c.address }, 32),
      h('span', { class: 'ct-who' },
        h('b', { dir: 'auto' }, c.name || c.address),
        h('span', null, c.name ? c.address : (c.company || ''))),
      c.saved ? h('span', { class: 'ct-saved', title: 'You saved this contact' }, icon('book')) : null))
      : h('div', { class: 'empty' }, q ? 'Nobody matches that search.' : 'No contacts yet. People you write to show up here.'));
  }
  function drawPane() {
    if (!current) {
      fill(pane, h('div', { class: 'ct-empty' }, icon('book'), h('b', null, 'Pick someone, or add a new contact'),
        h('span', null, 'Barid adds people you email by itself. Contacts you save here keep the name you give them.')));
      return;
    }
    const c = current;
    const field = (label, key, { tag = 'input', ...attrs } = {}) => {
      const input = h(tag, { class: 'input', dir: 'auto', name: key, ...attrs });
      input.value = c[key] || '';
      return h('label', { class: 'field' }, h('span', null, label), input);
    };
    const err = h('div', { class: 'err-text', role: 'alert' });
    const form = h('form', { class: 'ct-form', onsubmit: async e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      try {
        const saved = await api.call('saveContact', data, c.isNew ? null : c.address);
        toast(`${saved.name || saved.address} saved`);
        current = saved; await load(); if (current === saved) drawPane(); // unless they already moved on
      } catch (e2) { err.textContent = cleanErr(e2); }
    } },
      h('div', { class: 'ct-head' }, avatar({ name: c.name, address: c.address }, 56),
        h('div', null, h('h3', { dir: 'auto' }, c.isNew ? 'New contact' : (c.name || c.address)),
          c.isNew ? null : h('span', { class: 'ct-sub' }, c.count ? `${c.count} email${c.count === 1 ? '' : 's'} together${c.last ? ' · last ' + fmtDate(c.last) : ''}` : 'Saved by you'))),
      field('Name', 'name', { placeholder: 'Full name' }),
      field('Email', 'address', { type: 'email', required: true, placeholder: 'name@company.com' }),
      field('Company', 'company'),
      field('Phone', 'phone', { type: 'tel' }),
      field('Notes', 'note', { tag: 'textarea', rows: 3 }),
      err,
      h('div', { class: 'ct-actions' },
        h('button', { type: 'submit', class: 'btn primary' }, c.isNew ? 'Add contact' : 'Save'),
        c.isNew ? null : h('button', { type: 'button', class: 'btn', onclick: () => { close(); openCompose({ mode: 'new', to: [{ name: c.name, address: c.address }] }); } }, icon('compose'), 'Write email'),
        c.isNew ? null : h('button', { type: 'button', class: 'btn', onclick: () => { close(); showPerson({ name: c.name, address: c.address }); } }, icon('user'), 'All email'),
        h('span', { class: 'grow' }),
        c.isNew ? null : h('button', { type: 'button', class: 'btn danger', onclick: async () => {
          if (!(await api.confirm(`Remove ${c.name || c.address}?`, 'They leave your contacts and stop showing up when you type an address. Their emails stay.', 'Remove'))) return;
          await api.call('deleteContact', c.address);
          toast('Contact removed');
          current = null; await load(); if (current === null) drawPane();
        } }, 'Remove')));
    fill(pane, form);
    // put the cursor in Name, unless you already clicked into another field (the late focus used to steal your typing)
    if (c.isNew) setTimeout(() => { if (form.isConnected && !form.contains(document.activeElement)) form.querySelector('[name=name]').focus(); }, 30);
  }

  const sheet = h('div', { class: 'sheet contacts-sheet' },
    h('div', { class: 'sheet-head' }, icon('book'), h('h2', null, 'Contacts'), countEl,
      h('button', { class: 'icon-btn', title: 'Close', onclick: close }, icon('x'))),
    h('div', { class: 'ct-body' },
      h('div', { class: 'ct-side' },
        h('div', { class: 'ct-tools' }, search,
          h('button', { class: 'btn small primary', onclick: () => { current = { isNew: true, name: '', address: '' }; drawList(); drawPane(); } }, icon('plus'), 'New')),
        listEl),
      pane));
  const overlay = h('div', { class: 'overlay', onclick: e => { if (e.target === overlay) close(); } }, sheet);
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  await load();
  if (select) {
    const addr = String(select.address || select).toLowerCase();
    current = list.find(c => c.address === addr) || { isNew: true, name: select.name && select.name !== addr ? select.name : '', address: addr };
  }
  drawList(); drawPane();
  search.focus();
}

// a new window width changes row heights: redraw the list once resizing settles, keeping the email at the top in place
{
  let t = 0, lastW = 0;
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const list = document.getElementById('list');
      if (!list) return;
      const w = Math.round(list.clientWidth / 40);
      if (w !== lastW) { lastW = w; renderRows(); }
    }, 200);
  });
}
