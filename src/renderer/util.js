// Small DOM helpers. Everything from email is set via textContent, never innerHTML.

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'innerHTML') el.innerHTML = v; // static, trusted markup only
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  // Icon-only buttons carry their name in title (the tooltip); mirror it into
  // aria-label so VoiceOver announces the same words. Buttons with visible
  // text already have an accessible name and are left alone.
  if (tag === 'button' && attrs && attrs.title && !attrs['aria-label'] && !el.textContent.trim()) {
    el.setAttribute('aria-label', String(attrs.title).replace(/\s*\([^)]*\)\s*$/, ''));
  }
  return el;
}

/** Replace an element's children; null/false entries are skipped. */
export function fill(el, ...children) {
  el.textContent = '';
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

const ICONS = {
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/><path d="M12 14.6v2.2"/>',
  sparkle: '<path d="M12 3.5l1.9 5 5 1.9-5 1.9-1.9 5-1.9-5-5-1.9 5-1.9z"/><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  crown: '<path d="m3.5 8 4.5 4 4-6.5 4 6.5 4.5-4-1.8 10H5.3z"/>',
  sendLater: '<path d="M21 3.5 10.5 14"/><path d="M21 3.5 15 20l-3.2-5.6"/><path d="M21 3.5 4.5 9.5l4 2.3"/><circle cx="6.5" cy="17.5" r="4"/><path d="M6.5 15.8v1.9l1.2.8"/>',
  template: '<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  unsubscribe: '<path d="M4 6h16v12H4z"/><path d="m4 7 8 6 8-6"/><path d="m15 15 5 5M20 15l-5 5"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  chevLeft: '<path d="m14.5 6-6 6 6 6"/>',
  chevRight: '<path d="m9.5 6 6 6-6 6"/>',
  mapPin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5"/><path d="M15.5 5.6a3 3 0 0 1 0 5.8M17.6 14.8c1.8.6 3 2.1 3.4 4.7"/>',
  popout: '<rect x="3.5" y="6.5" width="13" height="13" rx="2.5"/><path d="M13 3.5h7.5V11M20.5 3.5 11 13"/>',
  question: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.7M12 17h.01"/>',
  layout: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  inbox: '<path d="M3 13h4l2 3h6l2-3h4"/><path d="M5.5 5h13l2.5 8v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z"/>',
  unread: '<path d="M20 12.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h8"/><path d="m4.5 7.5 7.5 5.5 3-2.2"/><circle cx="19" cy="6" r="2.6" fill="currentColor" stroke="none"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
  starFill: '<path fill="currentColor" d="m12 3.5 2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  send: '<path d="M21 3 10 14"/><path d="m21 3-7 18-4-7-7-4z"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5L18 7M10 11v6M14 11v6"/>',
  shield: '<path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6z"/><path d="m9 12 2 2 4-4"/>',
  spam: '<path d="M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z"/><path d="M12 7.5v5.5M12 16.5v.01"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10.5v5M9.5 13h5"/>',
  draft: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  reply: '<path d="M10 8 4 13l6 5"/><path d="M4 13h10a6 6 0 0 1 6 6"/>',
  replyAll: '<path d="M12 8 7 12.5l5 4.5"/><path d="M7.5 8 3 12.5 7.5 17"/><path d="M7 12.5h8a6 6 0 0 1 6 6"/>',
  forward: '<path d="m14 8 6 5-6 5"/><path d="M20 13H10a6 6 0 0 0-6 6"/>',
  compose: '<path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 20v-4h-4"/>',
  clip: '<path d="m21 11.5-8.5 8.5a5 5 0 0 1-7-7L14 4.5a3.3 3.3 0 0 1 4.7 4.7L10.2 17.7a1.7 1.7 0 0 1-2.4-2.4L15.5 7.6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  mailOpen: '<path d="M3 10 12 4l9 6v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19z"/><path d="m3 10 9 6 9-6"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  pin: '<path d="M8.5 3.5h7M10 3.5v5.2L7 12.5v1.5h10v-1.5l-3-3.8V3.5"/><path d="M12 14v6.5"/>',
  pinFill: '<path d="M8.5 3.5h7M10 3.5v5.2L7 12.5v1.5h10v-1.5l-3-3.8V3.5" fill="currentColor"/><path d="M12 14v6.5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
  italic: '<path d="M10 5h8M6 19h8M14 5l-4 14"/>',
  underline: '<path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
  listOl: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 5h1.5v4M3.5 9h3M3.6 14.2c.3-.7 2.9-.9 2.9.6 0 1.2-3 2.2-3 3.2h3"/>',
  textSize: '<path d="M3 19 8.5 5h1L15 19M5 14h8M16 19l3-8 3 8M17 16.5h4"/>',
  eraser: '<path d="m7 21-4-4a2 2 0 0 1 0-2.8L13.2 4a2 2 0 0 1 2.8 0l4 4a2 2 0 0 1 0 2.8L11 20M7 21h13M9 11l5 5"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><path d="M9 9.5h.01M15 9.5h.01" stroke-width="2.4"/>',
  textColor: '<path d="M6 16 11 4h2l5 12M8 11.5h8"/><rect x="4" y="18.5" width="16" height="2.5" rx="1" fill="currentColor" stroke="none"/>',
  important: '<path d="M12 4.5v10"/><circle cx="12" cy="19" r="1.3" fill="currentColor" stroke="none"/>',
  receipt: '<path d="m2.5 12.5 4 4 8-9"/><path d="m11.5 15.5 1 1 8-9"/>',
  tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.5 1.5 0 0 1 0 2.1l-6.1 6.1a1.5 1.5 0 0 1-2.1 0z"/><circle cx="8" cy="8" r="1.4"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 4.5l-3 15"/>',
  todo: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8.5 12.2 2.4 2.4 4.8-5"/>',
  bookOpen: '<path d="M12 6.5C10.4 5.3 8.2 4.7 4 4.7v13.6c4.2 0 6.4.6 8 1.8 1.6-1.2 3.8-1.8 8-1.8V4.7c-4.2 0-6.4.6-8 1.8z"/><path d="M12 6.5v13.6"/>',
  book: '<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3"/><circle cx="12" cy="9" r="2.2"/><path d="M8.5 14.5c.6-1.6 2-2.4 3.5-2.4s2.9.8 3.5 2.4"/>',
  attachMail: '<rect x="3" y="6" width="13" height="10" rx="1.5"/><path d="m3.5 7 6.5 5 6-5"/><path d="M20 10v7a3 3 0 0 1-6 0v-2"/>',
  quote: '<path d="M6 17c-1.5 0-2.5-1.2-2.5-3 0-3 2-6 5-7M16 17c-1.5 0-2.5-1.2-2.5-3 0-3 2-6 5-7"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  more: '<circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="19" cy="12" r="1.3" fill="currentColor"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  userX: '<circle cx="10" cy="8" r="4"/><path d="M3 21a7 7 0 0 1 12.5-4.3"/><path d="m17 15 4 4M21 15l-4 4"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3M17 6l3 3M14 9l2 2"/>',
  palette: '<circle cx="12" cy="12" r="9"/><circle cx="8" cy="10" r="1.2" fill="currentColor"/><circle cx="12" cy="7.5" r="1.2" fill="currentColor"/><circle cx="16" cy="10" r="1.2" fill="currentColor"/><path d="M12 21a2 2 0 0 1 0-4h2a3 3 0 0 0 3-3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/>',
  rules: '<path d="M4 5h16l-6 7.5V19l-4 1.5v-8z"/>',
  apps: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01"/>',
  chat: '<path d="M20 12a8 8 0 0 1-11.8 7L4 20l1-4A8 8 0 1 1 20 12z"/>',
  move: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="m12 11 3 2.5-3 2.5M8 13.5h7"/>'
};

export function icon(name, cls) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', '16');
  s.setAttribute('height', '16');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.7');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('focusable', 'false');
  s.style.flex = "none";
  if (cls) s.setAttribute('class', cls);
  s.innerHTML = ICONS[name] || ''; // static, trusted markup
  return s;
}

export function logo(cls = 'logo') {
  return h('img', { src: 'logo.svg', class: cls, alt: '' });
}

const PALETTE = ['#E2662F', '#3B82F6', '#0EA5A4', '#8B5CF6', '#DB2777', '#16A34A', '#CA8A04', '#0284C7', '#9333EA', '#EA580C'];
export function colorFor(key) {
  let x = 0;
  for (const ch of String(key || '')) x = (x * 31 + ch.codePointAt(0)) >>> 0;
  return PALETTE[x % PALETTE.length];
}

export function initials(name, address) {
  const src = String(name || address || '?').replace(/["'<>]/g, '').trim();
  const parts = src.split(/[\s@._-]+/).filter(Boolean);
  const first = [...(parts[0] || '?')][0];
  const second = parts.length > 1 ? [...parts[1]][0] : '';
  return (first + (/[؀-ۿ]/.test(first) ? '' : second)).toUpperCase();
}

// Sender photos: Gravatar first, then the company's logo for work mail. What we find is kept
// on this Mac for two weeks, looked up only when the row scrolls into view, a few at a time,
// so a long inbox never fires hundreds of requests at once.
const PHOTO_KEY = 'barid.photos.v2'; // v2: shared mail platforms no longer give every sender the platform's logo
const PHOTO_TTL = 14 * 864e5, MISS_TTL = 3 * 864e5;
let photoStore = {};
try { photoStore = JSON.parse(localStorage.getItem(PHOTO_KEY) || '{}') || {}; } catch { photoStore = {}; }
let photoSaveTimer = null;
function rememberPhoto(address, src) {
  photoStore[address] = [src, Date.now()];
  clearTimeout(photoSaveTimer);
  photoSaveTimer = setTimeout(() => {
    const keys = Object.keys(photoStore);
    if (keys.length > 3000) keys.sort((a, b) => photoStore[a][1] - photoStore[b][1]).slice(0, keys.length - 3000).forEach(k => delete photoStore[k]);
    try { localStorage.setItem(PHOTO_KEY, JSON.stringify(photoStore)); } catch { /* storage full: keep it in memory */ }
  }, 1500);
}
function knownPhoto(address) {
  const e = photoStore[address];
  if (!e) return undefined;
  return Date.now() - e[1] < (e[0] ? PHOTO_TTL : MISS_TTL) ? e[0] : undefined;
}
const GENERIC = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|protonmail|proton|pm|gmx|mail|zoho|yandex)\./;
// Mail platforms that send for many different people. Their own logo says nothing about who wrote,
// so a sender there gets the publication's own picture where the address names it, or their initials.
const SHARED = /(^|\.)(substack\.com|beehiiv\.com|ghost\.io|convertkit\.com|kit\.com|mailchimpapp\.com|mcsv\.net|mailerlite\.com|sendgrid\.net|amazonses\.com|mailgun\.org|sendinblue\.com|brevo\.com|revue\.email|buttondown\.email|patreon\.com|linkedin\.com|facebookmail\.com|googlegroups\.com|groups\.io)$/;
export function photoDomain(address) {
  const [local, domain = ''] = String(address || '').toLowerCase().split('@');
  if (!domain || GENERIC.test(domain)) return '';
  // growthack88@substack.com writes from growthack88.substack.com, which has the newsletter's own picture
  if (domain === 'substack.com' && /^[a-z0-9-]+$/.test(local) && !/^(no-?reply|hello|support|info|news)$/.test(local)) return `${local}.substack.com`;
  if (SHARED.test(domain)) return '';
  return domain;
}
function probeImage(src, ms = 6000, minWidth = 2) {
  return new Promise(resolve => {
    const img = new Image();
    const done = ok => { clearTimeout(timer); img.onload = img.onerror = null; resolve(ok); };
    const timer = setTimeout(() => done(null), ms);
    img.onload = () => done(img.naturalWidth >= minWidth);
    img.onerror = () => done(false);
    img.src = src;
  });
}
async function findPhoto(address) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(address));
  const hash = [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const g = `https://www.gravatar.com/avatar/${hash}?s=128&d=404`;
  const ok = await probeImage(g);
  if (ok) return g;
  if (ok === null || !navigator.onLine) return undefined; // offline or slow: try again another time
  const domain = photoDomain(address);
  if (!domain) return '';
  // the icon service answers a 16px globe when a site has no icon: that's not a picture of anyone
  const icon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;
  const got = await probeImage(icon, 6000, 24);
  return got === null ? undefined : got ? icon : "";
}
const photoQueue = [];
const photoInflight = new Map();
let photoActive = 0;
function lookupPhoto(address) {
  if (photoInflight.has(address)) return photoInflight.get(address);
  const p = new Promise(resolve => { photoQueue.push({ address, resolve }); pumpPhotos(); });
  photoInflight.set(address, p);
  return p;
}
function pumpPhotos() {
  while (photoActive < 4 && photoQueue.length) {
    const { address, resolve } = photoQueue.shift();
    photoActive++;
    findPhoto(address).catch(() => undefined).then(src => {
      if (src !== undefined) rememberPhoto(address, src);
      resolve(src);
    }).finally(() => { photoActive--; photoInflight.delete(address); pumpPhotos(); });
  }
}
const photoWatch = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) { photoWatch.unobserve(e.target); e.target._loadPhoto?.(); }
  }, { rootMargin: '300px 0px' })
  : null;

export function avatar(person, size) {
  const key = (person && (person.address || person.name)) || '?';
  const el = h('div', { class: 'avatar', style: { background: colorFor(key), ...(size ? { width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.38) + 'px' } : {}) } }, initials(person && person.name, person && person.address));
  const address = String((person && person.address) || '').trim().toLowerCase();
  if (!address.includes('@')) return el;
  const show = (src, fade) => {
    if (!src) return;
    const img = h('img', { class: 'avatar-photo' + (fade ? ' fade' : ''), alt: '', src, decoding: 'async', draggable: false });
    img.addEventListener('error', () => img.remove());
    el.appendChild(img);
  };
  const known = knownPhoto(address);
  if (known !== undefined) { show(known, false); return el; }
  el._loadPhoto = () => lookupPhoto(address).then(src => show(src, true));
  if (photoWatch) photoWatch.observe(el); else el._loadPhoto();
  return el;
}

export function displayName(p) {
  if (!p) return '';
  return p.name || p.address || '';
}

export function fmtDate(ms, long = false) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (long) return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }) + ' at ' + time;
  if (sameDay) return time;
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  if (now - d < 6 * 86400000) return d.toLocaleDateString([], { weekday: 'short' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: '2-digit' });
}

export function fmtSize(n) {
  if (!n) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

/** Read a short message out to VoiceOver without showing anything. Errors interrupt; the rest wait their turn. */
export function announce(text, { assertive = false } = {}) {
  const box = document.getElementById(assertive ? 'srAlert' : 'srPolite');
  if (!box || !text) return;
  // empty it first so the same words said twice are still read twice
  box.textContent = '';
  setTimeout(() => { box.textContent = text; }, 60);
}

/** The newest message on screen that can still be taken back with ⌘Z. */
export function undoToast() {
  const box = document.getElementById('toasts');
  return box ? [...box.querySelectorAll('.toast:not(.leaving) button.undo')].pop() || null : null;
}

const lessMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Take a toast away. It shrinks out over a moment so the ones under it slide up instead of jumping. */
export function dismissToast(el) {
  if (!el || !el.isConnected || el.classList.contains('leaving')) return;
  clearTimeout(el.timer);
  if (lessMotion()) { el.remove(); return; }
  el.style.maxHeight = el.offsetHeight + 'px';
  el.classList.add('leaving');
  el.addEventListener('animationend', () => el.remove(), { once: true });
  setTimeout(() => el.remove(), 400); // in case the animation never runs
}

export function toast(text, { error = false, action, onAction, ms = 4000, spoken } = {}) {
  const box = document.getElementById('toasts');
  const el = h('div', { class: 'toast' + (error ? ' err' : '') }, h('span', null, text),
    action ? h('button', { class: action === 'Undo' ? 'undo' : null, onclick: () => { onAction && onAction(); dismissToast(el); announce(action === 'Undo' ? 'Undone.' : ''); } }, action) : null);
  box.appendChild(el);
  // keep the pile short: the oldest messages make way for new ones
  const shown = () => [...box.children].filter(x => !x.classList.contains('leaving'));
  while (shown().length > 3) dismissToast(shown()[0]);
  el.timer = setTimeout(() => dismissToast(el), error ? Math.max(ms, 7000) : ms);
  // the screen shows a countdown; VoiceOver hears it once, with how to take it back
  el.setText = t => { el.firstChild.textContent = t; };
  el.close = () => dismissToast(el);
  announce((spoken || text) + (action === 'Undo' ? '. Press Command Z to undo.' : ''), { assertive: error });
  return el;
}

let openPop = null;
export function closePopover() { if (openPop) { openPop.remove(); openPop = null; } }
export function popover(anchor, items, { width } = {}) {
  closePopover();
  const pop = h('div', { class: 'popover', style: width ? { width: width + 'px' } : null });
  for (const it of items) {
    if (!it) continue;
    if (it === '-') pop.appendChild(h('hr'));
    else if (it.title) pop.appendChild(h('div', { class: 'pop-title' }, it.title));
    else if (it.el) pop.appendChild(it.el);
    else pop.appendChild(h('button', { onclick: () => { closePopover(); it.run(); } }, it.icon ? icon(it.icon) : null, it.dot ? h('span', { class: 'dot', style: { background: it.dot } }) : null, h('span', null, it.label), it.hint ? h('span', { class: 'hint' }, it.hint) : null));
  }
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  // a menu taller than the window scrolls inside itself instead of running off the edge
  if (pop.offsetHeight > window.innerHeight - 16) { pop.style.maxHeight = (window.innerHeight - 16) + 'px'; pop.style.overflowY = 'auto'; }
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - pw - 8);
  let top = r.bottom + 4;
  if (top + ph > window.innerHeight - 8) top = Math.max(8, Math.min(r.top - ph - 4, window.innerHeight - ph - 8));
  pop.style.left = Math.max(8, left) + 'px';
  pop.style.top = top + 'px';
  openPop = pop;
  setTimeout(() => document.addEventListener('mousedown', function off(e) {
    // a menu that opens another menu (Snooze…, Move to…) must not let the old listener close the new one
    if (openPop !== pop) { document.removeEventListener('mousedown', off); return; }
    if (!pop.contains(e.target)) { closePopover(); document.removeEventListener('mousedown', off); }
  }), 0);
  return pop;
}

export function extColor(name) {
  const ext = (String(name).split('.').pop() || '').toLowerCase();
  if (['pdf'].includes(ext)) return '#D6453D';
  if (['doc', 'docx', 'pages'].includes(ext)) return '#2B6CD8';
  if (['xls', 'xlsx', 'csv', 'numbers'].includes(ext)) return '#1F9D6B';
  if (['ppt', 'pptx', 'key'].includes(ext)) return '#E2662F';
  if (['png', 'jpg', 'jpeg', 'gif', 'heic', 'webp', 'svg'].includes(ext)) return '#8B5CF6';
  if (['zip', 'rar', '7z', 'gz'].includes(ext)) return '#7A6A58';
  return '#6B6F76';
}

export function parseAddressList(text) {
  // "Name <a@b.c>, x@y.z" -> [{name, address}]
  const out = [];
  for (const part of String(text || '').split(/[,;\n]+/)) {
    const s = part.trim();
    if (!s) continue;
    const m = s.match(/^(.*)<([^>]+)>$/);
    if (m) out.push({ name: m[1].trim().replace(/^"|"$/g, ''), address: m[2].trim().toLowerCase() });
    else out.push({ name: '', address: s.toLowerCase() });
  }
  return out;
}

export const isEmail = a => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(a || ''));
