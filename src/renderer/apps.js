// Apps beside your mail: WhatsApp, Slack and others fill the mail area; a calendar
// can sit on the right while you read. The pages themselves are drawn by Barid's
// main process in sealed-off views; this file only keeps their place on screen.
import { h, fill, icon } from './util.js';

const A = { catalog: [], badges: {}, open: null, side: null, hiddenForOverlay: false };
const bridge = () => window.barid.apps;

export async function initApps(onChange) {
  A.catalog = await bridge().catalog();
  window.barid.on('app-badge', b => { A.badges[b.id] = b; onChange(); });
  // keep the pages lined up with their boxes
  const ro = new ResizeObserver(() => place());
  for (const id of ['appPane', 'sidePane']) ro.observe(document.getElementById(id));
  window.addEventListener('resize', place);
  // native views sit above the page, so tuck them away while a sheet or menu is open
  new MutationObserver(() => {
    const covered = !!document.querySelector('.overlay, .popover');
    if (covered !== A.hiddenForOverlay) { A.hiddenForOverlay = covered; place(); }
  }).observe(document.body, { childList: true, subtree: false });
}

export const appInfo = id => A.catalog.find(a => a.id === id);
export async function refreshCatalog() { A.catalog = await bridge().catalog(); }
export const appBadge = id => A.badges[id] || {};
export const openAppId = () => A.open;
export const sideAppId = () => A.side;

export function appTile(app, size = 20) {
  return h('span', { class: 'app-tile', style: { background: app.color, width: size + 'px', height: size + 'px' } }, icon(app.glyph === 'calendar' ? 'calendar' : app.glyph === 'send' ? 'send' : 'chat'));
}

function hostRect(pane) {
  const host = pane && pane.querySelector('.app-host');
  if (!host || pane.classList.contains('hidden')) return null;
  const r = host.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function place() {
  const show = (id, paneId) => {
    if (!id) return;
    const rect = hostRect(document.getElementById(paneId));
    if (!rect || A.hiddenForOverlay) bridge().hide(id);
    else bridge().show(id, rect);
  };
  show(A.open, 'appPane');
  show(A.side, 'sidePane');
}

function paneHead(app, which) {
  const b = appBadge(app.id);
  return h('div', { class: 'app-head drag' },
    appTile(app, 22),
    h('b', null, app.name),
    b.error ? h('span', { class: 'app-err' }, 'Could not load. Check your connection, then reload.') : null,
    h('span', { class: 'grow' }),
    h('button', { class: 'icon-btn', title: 'Back to the start page', onclick: () => bridge().home(app.id) }, icon('inbox')),
    h('button', { class: 'icon-btn', title: 'Reload', onclick: () => bridge().reload(app.id) }, icon('refresh')),
    h('button', { class: 'icon-btn', title: 'Open in your browser', onclick: () => bridge().browser(app.id) }, icon('external')),
    h('button', { class: 'icon-btn', title: which === 'side' ? 'Close the calendar' : 'Back to mail (Esc)', onclick: () => which === 'side' ? closeSide() : closeApp() }, icon('x')));
}

function drawPane(paneId, id, which) {
  const pane = document.getElementById(paneId);
  const app = id && appInfo(id);
  pane.classList.toggle('hidden', !app);
  if (!app) return fill(pane);
  fill(pane, paneHead(app, which), h('div', { class: 'app-host' },
    h('div', { class: 'app-loading' }, appTile(app, 40), `Opening ${app.name}…`, h('small', null, `The first time, sign in to ${app.name} here. Barid remembers it, and the page can't see your mail.`))));
}

export function openApp(id) {
  if (A.open && A.open !== id) bridge().hide(A.open);
  A.open = id;
  document.body.classList.add('app-open');
  drawPane('appPane', id, 'main');
  requestAnimationFrame(place);
}

export function closeApp() {
  if (!A.open) return false;
  bridge().hide(A.open);
  A.open = null;
  document.body.classList.remove('app-open');
  drawPane('appPane', null);
  requestAnimationFrame(place);
  return true;
}

export function toggleSide(id) {
  if (A.side) return closeSide();
  if (!id) return false;
  A.side = id;
  document.body.classList.add('side-open');
  drawPane('sidePane', id, 'side');
  requestAnimationFrame(place);
  return true;
}

export function closeSide() {
  if (!A.side) return false;
  bridge().hide(A.side);
  A.side = null;
  document.body.classList.remove('side-open');
  drawPane('sidePane', null);
  requestAnimationFrame(place);
  return true;
}

/** Redraw the headers, for example when an app reports an error. */
export function refreshAppPanes() {
  for (const [paneId, id, which] of [['appPane', A.open, 'main'], ['sidePane', A.side, 'side']]) {
    const pane = document.getElementById(paneId);
    if (id && pane.firstChild) pane.replaceChild(paneHead(appInfo(id), which), pane.firstChild);
  }
}
