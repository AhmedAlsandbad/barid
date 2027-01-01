import { h, fill, icon, logo, toast, isEmail } from './util.js';
import { S, reloadAccounts, cleanErr, loadView, applySettings, paintTheme, maybeTour } from './app.js';
import { THEMES, palette, BACKDROPS, FONTS } from './themes.js';
import { appInfo, appTile, closeApp, closeSide, refreshCatalog } from './apps.js';

const api = window.barid;
const COLORS = ['#E8703A', '#3B82F6', '#10B981', '#A855F7', '#EF4444', '#F59E0B', '#14B8A6', '#EC4899'];

const svgMark = inner => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true">${inner}</svg>`;
const TILES = [
  { key: 'gmail', name: 'Gmail', color: '#EA4335', svg: svgMark('<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h15A1.5 1.5 0 0 1 21 6.5v11A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z" fill="#fff"/><path d="M3.5 6 12 13l8.5-7" stroke="#EA4335" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>') },
  { key: 'outlook', name: 'Outlook / Hotmail', color: '#0A64C8', svg: svgMark('<circle cx="12" cy="12" r="7.5" stroke="#fff" stroke-width="2.6"/><path d="M17.5 5.5 21 3v6" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>') },
  { key: 'office365', name: 'Microsoft 365', color: '#D83B01', svg: svgMark('<rect x="4" y="4" width="7.5" height="7.5" rx="1.5" fill="#fff"/><rect x="12.5" y="4" width="7.5" height="7.5" rx="1.5" fill="#fff" opacity=".75"/><rect x="4" y="12.5" width="7.5" height="7.5" rx="1.5" fill="#fff" opacity=".75"/><rect x="12.5" y="12.5" width="7.5" height="7.5" rx="1.5" fill="#fff"/>') },
  { key: 'icloud', name: 'iCloud', color: '#3B82F6', svg: svgMark('<path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 8.2 4.8 4.8 0 0 1 17.5 18.5z" fill="#fff"/>') },
  { key: 'yahoo', name: 'Yahoo', color: '#6001D2', svg: svgMark('<path d="M4 5l6 7.2V19h3.4v-6.8L20 5h-3.6l-4.4 5.4L7.6 5z" fill="#fff"/><circle cx="18.6" cy="18.4" r="1.7" fill="#fff"/>') },
  { key: 'other', name: 'Other (IMAP)', color: '#6B6F76', svg: svgMark('<circle cx="12" cy="12" r="4" stroke="#fff" stroke-width="2.2"/><path d="M16 8.5v4.2a3 3 0 0 0 6 0V12a9 9 0 1 0-3.6 7.2" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>') }
];

// ------------------------------------------------------------ small helpers

function sheet(title, body, { cls = '', onClose } = {}) {
  const box = h('div', { class: 'sheet ' + cls },
    h('div', { class: 'sheet-head' }, h('h2', null, title), h('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: () => close() }, icon('x'))),
    body);
  const overlay = h('div', { class: 'overlay' }, box);
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });
  // Esc closes the top-most sheet, wherever the focus is
  const onKey = e => {
    if (e.key !== 'Escape' || document.querySelector('.popover')) return;
    const all = document.querySelectorAll('.overlay');
    if (all[all.length - 1] === overlay) { e.stopPropagation(); close(); }
  };
  document.addEventListener('keydown', onKey, true);
  overlay.tabIndex = -1;
  document.body.appendChild(overlay);
  setTimeout(() => (box.querySelector('input, button.primary') || overlay).focus(), 30);
  function close() { document.removeEventListener('keydown', onKey, true); overlay.remove(); onClose && onClose(); }
  return { box, overlay, close };
}

/** One account's connection, in a few words: connected, connecting, offline or a problem, and when it last worked. */
function acctState(st) {
  const when = st.okAt ? new Date(st.okAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  if (st.state === 'online') return when ? `Connected, checked ${when}` : 'Connected';
  if (st.state === 'connecting') return 'Connecting…';
  if (st.state === 'error') return `Needs attention${when ? `, last worked ${when}` : ''}`;
  return navigator.onLine ? 'Waiting to connect' : 'Offline';
}

function field(label, control, help) {
  return h('div', { class: 'field' }, h('label', null, label), control, help ? h('div', { class: 'help' }, help) : null);
}

function input(attrs) { return h('input', { class: 'input', spellcheck: false, autocomplete: 'off', ...attrs }); }

function toggle(label, value, onChange, help) {
  return h('label', { class: 'toggle' },
    h('input', { type: 'checkbox', checked: !!value, onchange: e => onChange(e.target.checked) }),
    h('span', null, label, help ? h('div', { class: 'help', style: { color: 'var(--muted)', fontSize: '12px' } }, help) : null));
}

function seg(options, value, onChange) {
  const wrap = h('div', { class: 'seg' });
  const draw = v => fill(wrap, ...options.map(([k, label]) => h('button', { class: k === v ? 'on' : '', onclick: () => { draw(k); onChange(k); } }, label)));
  draw(value);
  return wrap;
}

function spinBtn(btn, busy, label) {
  btn.disabled = busy;
  fill(btn, ...(busy ? [h('span', { class: 'spinner' }), label] : [label]));
}

function htmlToText(html) {
  const d = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  d.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
  d.querySelectorAll('div, p').forEach(b => b.append('\n'));
  return d.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

function textToHtmlLite(text) {
  return String(text || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/\n/g, '<br>');
}

async function save(patch) {
  const next = await api.call('setSettings', patch);
  applySettings(next);
  return next;
}

// ------------------------------------------------------------ welcome

let welcomeEl = null;

const TILE_HINTS = {
  gmail: 'Sign in in your browser', outlook: 'Sign in in your browser',
  office365: 'Work account, browser sign-in', icloud: 'App-specific password',
  yahoo: 'Sign in in your browser', other: 'Any IMAP mailbox'
};

export function showWelcome() {
  if (welcomeEl) return;
  const welcomeErr = h('div', { class: 'err-text', role: 'alert' });
  welcomeEl = h('div', { class: 'welcome' },
    h('div', { class: 'drag-top' }),
    h('div', { class: 'welcome-shell' },
      h('div', { class: 'welcome-brand' },
        logo(),
        h('h1', null, 'Barid'),
        h('p', { class: 'tagline' }, 'All your email, one calm and friendly inbox.'),
        h('ul', { class: 'welcome-points' },
          h('li', null, icon('inbox'), 'Every account, one unified inbox'),
          h('li', null, icon('search'), 'Search your whole mailbox, fast'),
          h('li', null, icon('clock'), 'Snooze, send later, follow-ups'),
          h('li', null, icon('folderPlus'), 'Your own folders, made in a click')),
        h('p', { class: 'welcome-privacy' }, icon('lock'), 'Your mail and passwords stay on this Mac, locked in your Keychain.')),
      h('div', { class: 'welcome-main' },
        h('h2', null, 'Let\u2019s add your first account'),
        h('p', { class: 'sub' }, 'Pick your provider and we\u2019ll take it from there. Gmail, Outlook and Yahoo sign you in through your browser, no passwords to type.'),
        h('div', { class: 'providers' }, TILES.map(t => providerTile(t, { scope: () => welcomeEl || document, err: welcomeErr }))),
        welcomeErr)));
  document.body.appendChild(welcomeEl);
}

export function hideWelcome() {
  if (welcomeEl) { welcomeEl.remove(); welcomeEl = null; }
}

// ------------------------------------------------------------ add account

const SAMPLE = { gmail: 'you@gmail.com', outlook: 'you@outlook.com', office365: 'you@example.com', icloud: 'you@icloud.com', yahoo: 'you@yahoo.com', other: 'you@example.com' };
const ONE_CLICK = { gmail: 'google', outlook: 'microsoft', yahoo: 'yahoo' };

/** Sign in through the browser and add the account. Barid comes back to the front by itself. */
/** While the browser is open: a bar to open the page again or give up, instead of a 5-minute wait. */
function whileSigningIn(run) {
  const bar = h('div', { class: 'signin-wait', role: 'status' },
    h('span', { class: 'spinner' }),
    h('span', { class: 'grow' }, 'Finish signing in in your browser. Barid comes back by itself.'),
    h('button', { class: 'link-btn', onclick: () => api.call('reopenSignIn').catch(() => {}) }, 'Open the page again'),
    h('button', { class: 'link-btn', onclick: () => api.call('cancelSignIn').catch(() => {}) }, 'Cancel'));
  document.body.appendChild(bar);
  return Promise.resolve().then(run).finally(() => bar.remove());
}

async function browserSignIn(kind, provider, loginHint = '', name = '') {
  const res = await whileSigningIn(() => api.call('oauthSignIn', kind, loginHint));
  return api.call('addAccount', { email: res.email || loginHint, name, provider, oauthToken: res.token });
}

async function accountAdded(acc) {
  hideWelcome();
  await reloadAccounts();
  loadView();
  toast(`${acc.email} added. Getting your mail\u2026`);
}

/**
 * Add account from the sidebar or the menu: pick a provider first. Gmail, Outlook and Yahoo
 * open the browser straight away; the rest go to the form.
 */
// One provider tile. Gmail, Outlook and Yahoo sign in through the browser in one click and come straight back;
// the others open the form for that provider.
function providerTile(t, { scope, err, before = () => {}, after = () => {} }) {
  const kind = ONE_CLICK[t.key];
  const hint = kind ? 'Sign in with your browser' : (TILE_HINTS[t.key] || '');
  const btn = h('button', { class: 'provider' + (kind ? ' one' : ''), 'data-provider': t.key },
    h('span', { class: 'pmark', style: { background: t.color }, innerHTML: t.svg }),
    h('span', { class: 'ptext' }, h('b', null, t.name), h('small', null, hint)),
    kind ? icon('external') : icon('chevron'));
  btn.onclick = async () => {
    if (!kind) { before(); openAddAccount(t.key); return; }
    err.textContent = '';
    const g = await api.call('guessSettings', SAMPLE[t.key]).catch(() => null);
    if (!g || !(g.oauthReady && g.oauthReady[kind])) { before(); openAddAccount(t.key); return; }
    const small = btn.querySelector('small');
    const all = () => scope().querySelectorAll('.provider');
    btn.classList.add('busy');
    all().forEach(b => { b.disabled = true; });
    fill(small, h('span', { class: 'spinner' }), 'Waiting for your browser\u2026');
    try {
      const acc = await browserSignIn(kind, g.provider);
      before();
      accountAdded(acc);
    } catch (e) {
      err.textContent = cleanErr(e);
      fill(small, hint);
    } finally {
      btn.classList.remove('busy');
      all().forEach(b => { b.disabled = false; });
      after();
    }
  };
  return btn;
}

function providerPicker() {
  const err = h('div', { class: 'err-text', role: 'alert' });
  let ui;
  ui = sheet('Add an account', h('div', { class: 'pane picker' },
    h('p', { class: 'sub' }, 'Gmail, Outlook and Yahoo sign you in through your browser, then bring you right back here. No passwords to type.'),
    h('div', { class: 'providers one-click' }, TILES.map(t => providerTile(t, { scope: () => ui.box, err, before: () => ui.close() }))),
    err,
    h('div', { class: 'picker-foot' },
      h('button', { class: 'link-btn', onclick: () => { ui.close(); openAddAccount('email'); } }, icon('key'), 'Use an email address and password instead'))
  ), { cls: 'add-account picker-sheet' });
}

export function openAddAccount(providerKey) {
  if (!providerKey) { providerPicker(); return; }
  if (providerKey === 'email') providerKey = null;
  const tileKey = providerKey && providerKey !== 'other' ? providerKey : null;
  let guess = null;
  let showAdvanced = providerKey === 'other';

  const email = input({ type: 'email', placeholder: 'you@example.com', dir: 'ltr' });
  const name = input({ placeholder: 'Your name, as people will see it' });
  const pass = input({ type: 'password', placeholder: 'Password or app password', autocomplete: 'new-password' });
  const help = h('div', { class: 'note hidden' });
  const err = h('div', { class: 'err-text', role: 'alert' });
  // whenever a problem is shown, bring it into view: with the server settings open it sits below the fold
  new MutationObserver(() => { if (err.textContent) err.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); })
    .observe(err, { childList: true, characterData: true, subtree: true });
  const oauthBox = h('div');
  const passField = field('Password', pass);

  const imapHost = input({ placeholder: 'imap.example.com' }), imapPort = input({ type: 'number', value: 993, style: { width: '90px' } });
  const smtpHost = input({ placeholder: 'smtp.example.com' }), smtpPort = input({ type: 'number', value: 465, style: { width: '90px' } });
  const imapSsl = h('input', { type: 'checkbox', checked: true }), smtpSsl = h('input', { type: 'checkbox', checked: true });
  const username = input({ placeholder: 'Usually your email address' });
  const advanced = h('div', { class: showAdvanced ? '' : 'hidden' },
    h('div', { class: 'row2' }, field('Incoming server (IMAP)', imapHost), field('Port', imapPort), h('label', { class: 'toggle' }, imapSsl, 'SSL')),
    h('div', { class: 'row2' }, field('Outgoing server (SMTP)', smtpHost), field('Port', smtpPort), h('label', { class: 'toggle' }, smtpSsl, 'SSL')),
    field('User name', username, 'Leave empty to use your email address.'));
  const advToggle = h('button', { class: 'link-btn', onclick: () => { showAdvanced = !showAdvanced; advanced.classList.toggle('hidden', !showAdvanced); } }, 'Server settings');

  const addBtn = h('button', { class: 'btn primary', onclick: () => submit() }, 'Add account');

  function fillGuess() {
    const value = email.value.trim();
    const key = tileKey;
    if (!isEmail(value) && !key) { help.classList.add('hidden'); fill(oauthBox); return; }
    api.call('guessSettings', isEmail(value) ? value : `you@${key === 'gmail' ? 'gmail.com' : key === 'outlook' ? 'outlook.com' : key === 'icloud' ? 'icloud.com' : key === 'yahoo' ? 'yahoo.com' : 'example.com'}`).then(g => {
      // a work address on its own domain can still be Microsoft 365 if they picked that tile
      if (tileKey === 'office365' && g.provider !== 'outlook') g = { ...g, provider: 'office365', name: 'Microsoft 365 (work)', imap: { host: 'outlook.office365.com', port: 993, secure: true }, smtp: { host: 'smtp.office365.com', port: 587, secure: false }, auth: ['oauth-microsoft'], help: 'Work accounts sign in with Microsoft. Your company admin may need to allow Barid.' };
      guess = g;
      imapHost.value = g.imap.host; imapPort.value = g.imap.port; imapSsl.checked = g.imap.secure;
      smtpHost.value = g.smtp.host; smtpPort.value = g.smtp.port; smtpSsl.checked = g.smtp.secure;
      fill(help, h('b', null, g.name), ' · ', g.help || 'We filled in the server settings for you.',
        g.appPasswordUrl ? h('div', { style: { marginTop: '6px' } }, h('button', { class: 'link-btn', style: { padding: 0 }, onclick: () => api.openExternal(g.appPasswordUrl) }, 'Make an app password ', icon('external'))) : null);
      help.classList.remove('hidden');
      const usesPassword = g.auth.includes('password');
      passField.classList.toggle('hidden', !usesPassword);
      passField.querySelector('label').textContent = g.appPasswordUrl ? 'App password' : 'Password';
      addBtn.classList.toggle('hidden', !usesPassword);
      drawOauth(g);
    });
  }

  function drawOauth(g) {
    const kinds = g.auth.filter(a => a.startsWith('oauth-')).map(a => a.slice(6));
    fill(oauthBox, ...kinds.map(kind => {
      const ready = !!(g.oauthReady && g.oauthReady[kind]);
      const label = kind === 'google' ? 'Sign in with Google' : kind === 'yahoo' ? 'Sign in with Yahoo' : 'Sign in with Microsoft';
      const btn = h('button', { class: 'btn primary', style: { width: '100%', justifyContent: 'center', marginBottom: '12px' } }, label);
      btn.onclick = async () => {
        if (!ready) {
          err.textContent = '';
          fill(help, h('b', null, `${label} needs one setup step in this build. `),
            `Add a ${kind} app ID in Settings \u203a Sign-in apps once, then this button signs you in through your browser.`,
            h('div', { style: { marginTop: '6px' } }, h('button', { class: 'link-btn', style: { padding: 0 }, onclick: () => { ui.close(); openSettings('signin'); } }, 'Open Sign-in apps')));
          help.classList.remove('hidden');
          return;
        }
        err.textContent = '';
        spinBtn(btn, true, 'Waiting for your browser\u2026');
        try {
          done(await browserSignIn(kind, g.provider, email.value.trim(), name.value.trim()));
        } catch (e) { err.textContent = cleanErr(e); spinBtn(btn, false, label); }
      };
      return h('div', null, btn,
        g.auth.includes('password') ? h('div', { class: 'help', style: { textAlign: 'center', marginBottom: '10px' } }, 'or use an app password below') : null);
    }));
  }

  async function submit() {
    err.textContent = '';
    const em = email.value.trim();
    if (!isEmail(em)) { err.textContent = 'Enter a valid email address.'; email.focus(); return; }
    if (!pass.value) { err.textContent = 'Enter the password or app password.'; pass.focus(); return; }
    spinBtn(addBtn, true, 'Checking…');
    try {
      const acc = await api.call('addAccount', {
        email: em, name: name.value.trim(), password: pass.value.replace(/\s+/g, guess && guess.appPasswordUrl ? '' : ' ').trim(),
        provider: guess ? guess.provider : undefined,
        username: username.value.trim(),
        imap: { host: imapHost.value.trim(), port: Number(imapPort.value) || 993, secure: imapSsl.checked },
        smtp: { host: smtpHost.value.trim(), port: Number(smtpPort.value) || 465, secure: smtpSsl.checked }
      });
      done(acc);
    } catch (e) {
      err.textContent = cleanErr(e);
      spinBtn(addBtn, false, 'Add account');
      if (/server|connect|host/i.test(err.textContent) && !showAdvanced) { showAdvanced = true; advanced.classList.remove('hidden'); }
    }
  }

  async function done(acc) {
    ui.close();
    accountAdded(acc);
  }

  // the browser sign-in button shows up while you type, as soon as the address is a Gmail, Outlook or Yahoo one
  let typing = null;
  email.addEventListener('input', () => { clearTimeout(typing); if (isEmail(email.value.trim())) typing = setTimeout(fillGuess, 350); });
  email.addEventListener('change', fillGuess);
  email.addEventListener('blur', fillGuess);
  email.addEventListener('keydown', e => { if (e.key === 'Enter') { fillGuess(); pass.focus(); } });
  pass.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });

  const tile = TILES.find(t => t.key === providerKey);
  const ui = sheet(tile ? `Add ${tile.name}` : 'Add an account', h('div', { class: 'pane', style: { padding: '4px 24px 20px', overflowY: 'auto' } },
    field('Email address', email),
    field('Name', name),
    help,
    oauthBox,
    passField,
    advToggle,
    advanced,
    err,
    h('div', { class: 'sheet-foot', style: { padding: '14px 0 0' } }, addBtn, h('span', { class: 'grow' }))
  ), { cls: 'add-account' });
  if (tileKey) fillGuess();
}

// ------------------------------------------------------------ settings

const TABS = [
  ['accounts', 'Accounts', 'user'],
  ['appearance', 'Appearance', 'palette'],
  ['reading', 'Reading', 'mailOpen'],
  ['writing', 'Writing', 'compose'],
  ['autoreply', 'Automatic replies', 'reply'],
  ['rules', 'Rules', 'rules'],
  ['apps', 'Apps', 'apps'],
  ['notifications', 'Notifications', 'bell'],
  ['signin', 'Sign-in apps', 'key'],
  ['about', 'About', 'info']
];

export function openSettings(tab = 'accounts', accountId = null, opts = {}) {
  let current = tab;
  let ruleDraft = opts.rule || null; // filled in from an email's "Make a rule"
  const nav = h('nav');
  const pane = h('div', { class: 'pane' });
  // a tab that saves while you type finishes saving before another tab replaces it
  let leaveHooks = [];
  const leave = () => { const hooks = leaveHooks; leaveHooks = []; hooks.forEach(f => { try { f(); } catch { /* ignore */ } }); };
  const drawNav = () => fill(nav, ...TABS.map(([k, label, ic]) => h('button', { class: 'nav-item' + (k === current ? ' active' : ''), 'aria-current': k === current ? 'page' : null, dataset: { tab: k }, onclick: () => {
    current = k; accountId = null; drawNav(); draw();
    nav.querySelector(`[data-tab="${k}"]`)?.focus(); // focus stays on the tab you picked, not on the page
  } }, icon(ic), h('span', { class: 'label' }, label))));
  const draw = () => {
    leave();
    const fn = { accounts: accountId ? () => accountPane(accountId) : accountsPane, appearance: appearancePane, reading: readingPane, writing: writingPane, autoreply: autoReplyPane, rules: rulesPane, apps: appsPane, notifications: notificationsPane, signin: signinPane, about: aboutPane }[current];
    fill(pane, ...[].concat(fn()));
    pane.scrollTop = 0; // every section opens at its top
  };

  function accountsPane() {
    return [
      h('h3', null, 'Accounts'),
      ...S.accounts.map((a, i) => h('div', { class: 'acct-card', role: 'button', tabindex: 0, 'aria-label': `Edit ${a.label}, ${a.email}`,
        onclick: () => { accountId = a.id; draw(); pane.querySelector('h3, input, button')?.focus(); },
        onkeydown: e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.currentTarget.click(); } } },
        h('span', { class: 'dot', style: { background: a.color, width: '10px', height: '10px', borderRadius: '50%' } }),
        h('div', { class: 'grow' }, h('div', null, h('b', null, a.label), S.settings.defaultAccountId === a.id ? h('span', { class: 'help' }, ' · default for new mail') : null), h('div', { class: 'em' }, `${a.email} · ${acctState(S.status[a.id] || a.status || {})}`)),
        h('button', { class: 'icon-btn', title: 'Move up', disabled: i === 0, onclick: async e => { e.stopPropagation(); await api.call('reorderAccount', a.id, -1); await reloadAccounts(); draw(); } }, '↑'),
        h('button', { class: 'icon-btn', title: 'Move down', disabled: i === S.accounts.length - 1, onclick: async e => { e.stopPropagation(); await api.call('reorderAccount', a.id, 1); await reloadAccounts(); draw(); } }, '↓'),
        icon('chevron'))),
      field('Default account for new mail', h('select', { class: 'input', style: { maxWidth: '320px' }, onchange: e => save({ defaultAccountId: e.target.value }) },
        h('option', { value: '' }, 'First account'),
        ...S.accounts.map(a => h('option', { value: a.id, selected: S.settings.defaultAccountId === a.id }, a.email)))),
      h('button', { class: 'btn', onclick: () => { ui.close(); openAddAccount(); } }, icon('plus'), 'Add account')
    ];
  }

  function accountPane(id) {
    const a = S.accounts.find(x => x.id === id);
    if (!a) { accountId = null; return accountsPane(); }
    const st = S.status[a.id] || a.status || {};
    const label = input({ value: a.label });
    const nm = input({ value: a.name });
    const sig = h('textarea', { dir: 'auto' }, a.signature || '');
    const aliases = input({ value: (a.aliases || []).join(', '), placeholder: 'sales@yourdomain.com, support@yourdomain.com' });
    let sigImage = a.signatureImage || '';
    const sigImgBox = h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } });
    const drawSigImg = () => fill(sigImgBox,
      sigImage ? h('img', { src: sigImage, style: { maxWidth: '180px', maxHeight: '60px', borderRadius: '6px' } }) : h('span', { class: 'help', style: { color: 'var(--muted)' } }, 'No logo yet'),
      h('label', { class: 'btn small', style: { cursor: 'pointer' } }, sigImage ? 'Change logo' : 'Add logo or photo',
        h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif', style: { display: 'none' }, onchange: e => {
          const file = e.target.files[0];
          if (!file) return;
          if (file.size > 400 * 1024) { toast('That image is over 400 KB. A smaller logo keeps emails light.', { error: true }); return; }
          const reader = new FileReader();
          reader.onload = () => { sigImage = reader.result; drawSigImg(); };
          reader.readAsDataURL(file);
        } })),
      sigImage ? h('button', { class: 'btn small danger', onclick: () => { sigImage = ''; drawSigImg(); } }, 'Remove') : null);
    drawSigImg();
    let color = a.color;
    const colors = h('div', { class: 'colors' });
    const drawColors = () => fill(colors, ...COLORS.map(c => h('button', { class: c === color ? 'on' : '', style: { background: c }, title: c, onclick: () => { color = c; drawColors(); } })));
    drawColors();
    const err = h('div', { class: 'err-text', role: 'alert' });
    const saveBtn = h('button', { class: 'btn primary' }, 'Save');
    const isOauth = a.authType === 'oauth';
    const imapHost = input({ value: a.imap.host }), imapPort = input({ type: 'number', value: a.imap.port, style: { width: '90px' } });
    const smtpHost = input({ value: a.smtp.host }), smtpPort = input({ type: 'number', value: a.smtp.port, style: { width: '90px' } });
    const user = input({ value: a.username, placeholder: a.email });
    const pw = input({ type: 'password', placeholder: isOauth ? 'Signed in with your provider' : 'Leave empty to keep the current one', disabled: isOauth, autocomplete: 'new-password' });
    const server = h('details', { open: st.state === 'error' },
      h('summary', { style: { cursor: 'pointer', fontWeight: 600, margin: '6px 0 12px' } }, 'Server and password'),
      h('div', { class: 'row2' }, field('Incoming server (IMAP)', imapHost), field('Port', imapPort)),
      h('div', { class: 'row2' }, field('Outgoing server (SMTP)', smtpHost), field('Port', smtpPort)),
      field('User name', user),
      field(a.provider === 'gmail' || a.provider === 'icloud' || a.provider === 'yahoo' ? 'New app password' : 'New password', pw));
    saveBtn.onclick = async () => {
      err.textContent = '';
      const patch = { label: label.value.trim() || a.email, name: nm.value.trim() || a.name, signature: sig.value, signatureImage: sigImage, color, aliases: aliases.value.split(',').map(x => x.trim().toLowerCase()).filter(x => isEmail(x) && x !== a.email) };
      const changed = imapHost.value.trim() !== a.imap.host || Number(imapPort.value) !== a.imap.port || smtpHost.value.trim() !== a.smtp.host || Number(smtpPort.value) !== a.smtp.port || user.value.trim() !== a.username || pw.value;
      if (changed) {
        patch.imap = { host: imapHost.value.trim(), port: Number(imapPort.value) };
        patch.smtp = { host: smtpHost.value.trim(), port: Number(smtpPort.value) };
        patch.username = user.value.trim();
        if (pw.value) patch.password = pw.value.replace(/\s+/g, a.provider === 'gmail' ? '' : ' ').trim();
      }
      spinBtn(saveBtn, true, changed ? 'Checking…' : 'Saving…');
      try {
        await api.call('updateAccount', a.id, patch);
        await reloadAccounts();
        loadView({ silent: true });
        toast('Saved');
        accountId = null; draw();
      } catch (e) { err.textContent = cleanErr(e); spinBtn(saveBtn, false, 'Save'); }
    };
    const removeBtn = h('button', { class: 'btn danger', onclick: async () => {
      const pending = await api.call('pendingForAccount', a.id).catch(() => 0);
      const waiting = pending ? ` ${pending} scheduled email${pending === 1 ? '' : 's'} from it will stop and stay in Scheduled, so you can open and send ${pending === 1 ? 'it' : 'them'} from another account.` : '';
      if (!(await api.confirm(`Remove ${a.email} from Barid?`, `Your mail stays on the server. Only this Mac forgets the account and the mail it saved here.${waiting}`, 'Remove'))) return;
      await api.call('removeAccount', a.id);
      await reloadAccounts();
      if (S.accounts.length) loadView();
      toast(`${a.email} removed`);
      if (!S.accounts.length) ui.close(); else { accountId = null; draw(); }
    } }, icon('trash'), 'Remove account');
    return [
      h('button', { class: 'link-btn', style: { padding: 0, marginBottom: '10px' }, onclick: () => { accountId = null; draw(); } }, '‹ All accounts'),
      h('h3', null, a.email),
      st.state === 'error' ? h('div', { class: 'note', style: { color: 'var(--danger)' } }, st.error) : null,
      field('Account name', label, 'Shown in the sidebar.'),
      field('Your name', nm, 'People see this when you send mail.'),
      field('Colour', colors),
      field('Signature', sig, 'Added under new messages from this account.'),
      field('Signature logo', sigImgBox, 'Your company logo or photo under the signature. Keep it small.'),
      field('Send-as aliases', aliases, 'Other addresses on this account you can send from, separated by commas.'),
      isOauth ? h('div', { style: { margin: '10px 0' } },
        h('button', { class: 'btn', onclick: async e => {
          spinBtn(e.currentTarget, true, 'Waiting for your browser\u2026');
          try { await whileSigningIn(() => api.call('reauthAccount', a.id)); await reloadAccounts(); loadView({ silent: true }); toast('Signed in again'); accountId = null; draw(); }
          catch (err2) { err.textContent = cleanErr(err2); spinBtn(e.currentTarget, false, 'Sign in again'); }
        } }, 'Sign in again'),
        h('div', { class: 'help' }, 'Use this if the provider signed Barid out.')) : null,
      folderManager(a),
      server,
      err,
      h('div', { class: 'sheet-foot', style: { padding: '8px 0 0' } }, saveBtn, h('span', { class: 'grow' }), removeBtn)
    ];
  }

  function folderManager(a) {
    const box = h('div');
    const drawFolders = async () => {
      let folders = [];
      try { folders = await api.call('folders', a.id); } catch { /* offline: show nothing */ }
      const nameInput = input({ placeholder: 'New folder name' });
      fill(box,
        h('h3', { style: { fontSize: '13px', marginTop: '18px' } }, 'Folders'),
        ...folders.filter(f => !f.specialUse).map(f => h('div', { class: 'acct-card', style: { cursor: 'default', padding: '6px 12px' } },
          h('span', { class: 'grow' }, f.path),
          h('button', { class: 'btn small', onclick: async () => {
            const renameInput = input({ value: f.path });
            fill(box, h('h3', { style: { fontSize: '13px' } }, `Rename ${f.path}`), field('New name', renameInput),
              h('button', { class: 'btn primary', onclick: async () => {
                try { await api.call('renameFolder', a.id, f.path, renameInput.value.trim()); toast('Folder renamed'); await reloadAccounts(); drawFolders(); }
                catch (e) { toast(cleanErr(e), { error: true }); }
              } }, 'Rename'), ' ',
              h('button', { class: 'btn', onclick: drawFolders }, 'Cancel'));
          } }, 'Rename'),
          h('button', { class: 'btn small danger', onclick: async () => {
            if (!(await api.confirm(`Delete folder ${f.path}?`, 'The folder and the mail in it are deleted on the server.', 'Delete folder'))) return;
            try { await api.call('deleteFolder', a.id, f.path); toast('Folder deleted'); await reloadAccounts(); drawFolders(); }
            catch (e) { toast(cleanErr(e), { error: true }); }
          } }, 'Delete'))),
        h('div', { class: 'rule-line', style: { marginTop: '8px' } }, nameInput,
          h('button', { class: 'btn', onclick: async () => {
            if (!nameInput.value.trim()) return;
            try { await api.call('createFolder', a.id, nameInput.value.trim()); toast('Folder created'); await reloadAccounts(); drawFolders(); }
            catch (e) { toast(cleanErr(e), { error: true }); }
          } }, 'Create folder')));
    };
    drawFolders();
    return box;
  }

  function appearancePane() {
    const s = S.settings;
    const dark = document.documentElement.style.colorScheme === 'dark';
    const grid = h('div', { class: 'theme-grid' });
    const drawThemes = () => fill(grid, ...THEMES.map(t => {
      const p = palette(t.id, dark);
      const on = (S.settings.palette || 'barid') === t.id;
      const line = (w, c) => h('i', { class: 'mline', style: { maxWidth: w, background: c } });
      const row = (avatar, w1, strong) => h('div', { class: 'mrow' }, h('i', { class: 'mav', style: { background: avatar } }),
        h('div', { style: { flex: 1, display: 'flex', flexDirection: 'column', gap: '3px' } }, line(w1, strong ? p.text : p.muted), line('85%', p.border)));
      return h('button', { class: 'theme-card' + (on ? ' on' : ''), title: t.name, onclick: async () => { await save({ palette: t.id, pickedTheme: true }); drawThemes(); } },
        h('div', { class: 'mini', style: { background: p.bg } },
          h('div', { class: 'msb', style: { background: p.sidebar, borderRight: `1px solid ${p['sb-border']}` } },
            h('i', { class: 'mbtn', style: { background: p.accent } }),
            h('i', { class: 'mnav', style: { background: p['sb-active'] } }),
            h('i', { class: 'mnav', style: { background: p['sb-faint'], opacity: .5, width: '80%' } }),
            h('i', { class: 'mnav', style: { background: p['sb-faint'], opacity: .5, width: '65%' } })),
          h('div', { class: 'mlist', style: { background: p.panel } },
            row(p.accent, '60%', true), row('#8a94a6', '45%'), row(p.star, '55%'))),
        h('div', { class: 'name' }, t.name, on ? icon('check') : null),
        h('div', { class: 'tnote' }, t.note));
    }));
    drawThemes();

    const layouts = h('div', { class: 'layout-grid' });
    const shape = {
      right: { gridTemplateColumns: '22% 34% 1fr', cells: ['', '', 'a'] },
      bottom: { gridTemplateColumns: '22% 1fr', gridTemplateRows: '45% 1fr', cells: ['', '', 'a'] },
      off: { gridTemplateColumns: '22% 1fr', cells: ['', ''] }
    };
    const drawLayouts = () => fill(layouts, ...[['right', 'Reading pane on the right'], ['bottom', 'Reading pane below'], ['off', 'No reading pane']].map(([k, label]) => {
      const sh = shape[k];
      const cells = sh.cells.map((c, i) => h('i', { class: c, style: k === 'bottom' && i === 0 ? { gridRow: '1 / 3' } : {} }));
      return h('button', { class: 'layout-card' + ((S.settings.readingPane || 'right') === k ? ' on' : ''), onclick: async () => { await save({ readingPane: k }); drawLayouts(); } },
        h('div', { class: 'lp', style: { gridTemplateColumns: sh.gridTemplateColumns, gridTemplateRows: sh.gridTemplateRows || '1fr' } }, cells), label);
    }));
    drawLayouts();

    // accent colour: the theme's own, a few quick picks, or any colour
    const accents = h('div', { class: 'accent-row' });
    const QUICK = ['#e2662f', '#0f6cbd', '#0f9d6e', '#7357ff', '#d6336c', '#c28a00', '#0aa5b8', '#3d4450'];
    const drawAccents = () => {
      const cur = S.settings.accentColor || '';
      const picker = h('input', { type: 'color', title: 'Pick any colour', value: cur || palette(S.settings.palette, dark).accent });
      picker.addEventListener('change', () => save({ accentColor: picker.value }).then(drawAccents));
      fill(accents,
        h('button', { class: 'btn small' + (cur ? '' : ' primary'), onclick: () => save({ accentColor: '' }).then(drawAccents) }, 'Theme colour'),
        ...QUICK.map(c => h('button', { class: 'accent-dot' + (cur.toLowerCase() === c ? ' on' : ''), title: c, style: { background: c }, onclick: () => save({ accentColor: c }).then(drawAccents) })),
        picker);
    };
    drawAccents();

    // background behind the sidebar
    const backdrops = h('div', { class: 'backdrop-grid' });
    const drawBackdrops = () => fill(backdrops, ...BACKDROPS.map(b => {
      const on = (S.settings.backdrop || 'none') === b.id;
      const art = b.id === 'custom' ? (S.backdropImage ? `url("${S.backdropImage}") center / cover` : 'none') : (b.css || 'none');
      return h('button', { class: 'backdrop-card' + (on ? ' on' : ''), onclick: async () => {
        if (b.id === 'custom') {
          const img = await window.barid.backdrop.pick();
          if (!img && !S.backdropImage) return;
          if (img) S.backdropImage = img;
        }
        await save({ backdrop: b.id });
        paintTheme();
        drawBackdrops();
      } },
      h('div', { class: 'swatch', style: { background: art === 'none' ? 'var(--sidebar)' : `${art}, var(--sidebar)` } }),
      b.id === 'custom' && on ? 'Change picture…' : b.name);
    }));
    drawBackdrops();

    const font = h('select', { class: 'input font-pick', onchange: e => save({ font: e.target.value }) },
      ...FONTS.map(f => h('option', { value: f.id, selected: (s.font || 'system') === f.id, style: { fontFamily: f.css } }, f.name)));

    // the whole feel of the app in one pick: Barid's own, or close to Mailbird or Outlook
    const LOOKS = [
      { id: 'barid', name: 'Barid', note: 'Warm and roomy', palette: 'barid' },
      { id: 'mailbird', name: 'Mailbird style', note: 'Colourful icons, rounded cards', palette: 'mailbird' },
      { id: 'outlook', name: 'Outlook style', note: 'Clean, blue, square', palette: 'outlook' }
    ];
    const looks = h('div', { class: 'look-grid' });
    const drawLooks = () => fill(looks, ...LOOKS.map(l => {
      const on = (S.settings.look || 'barid') === l.id;
      return h('button', { class: 'look-card look-' + l.id + (on ? ' on' : ''), 'data-look': l.id, onclick: async () => { await save({ look: l.id, palette: l.palette, accentColor: '' }); drawLooks(); drawThemes(); } },
        h('div', { class: 'lk-mini' },
          h('div', { class: 'lk-sb' }, h('i', { class: 'lk-btn' }), h('i', { class: 'lk-nav on' }), h('i', { class: 'lk-nav' }), h('i', { class: 'lk-nav' })),
          h('div', { class: 'lk-list' }, [0, 1, 2].map(i => h('div', { class: 'lk-row' + (i === 0 ? ' unread' : '') }, h('i', { class: 'lk-av' }), h('div', { class: 'lk-lines' }, h('i'), h('i'))))),
          h('div', { class: 'lk-read' }, h('i'), h('i'), h('i'))),
        h('div', { class: 'name' }, l.name, on ? icon('check') : null),
        h('div', { class: 'tnote' }, l.note));
    }));
    drawLooks();

    return [
      h('h3', null, 'Appearance'),
      field('Style', looks, 'Changes the shape and feel of the whole app. You can still pick any theme colours below.'),
      field('Mode', seg([['system', 'Match Mac'], ['light', 'Light'], ['dark', 'Dark']], s.theme, v => save({ theme: v }).then(() => setTimeout(drawThemes, 60)))),
      field('Theme', grid, 'Every theme has a light and a dark version.'),
      field('Accent colour', accents, 'Buttons, links and the selected email use this colour.'),
      field('Sidebar background', backdrops),
      window.barid.platform === 'darwin' ? toggle('Frosted glass sidebar', s.glass !== false, v => save({ glass: v }), 'Lets your desktop show softly through the sidebar.') : null,
      field('Font', font),
      field('Layout', layouts),
      field('Text size', seg([['small', 'Small'], ['medium', 'Default'], ['large', 'Large'], ['xlarge', 'Larger']], s.textSize || 'medium', v => save({ textSize: v }))),
      field('List density', seg([['compact', 'Compact'], ['comfortable', 'Comfortable'], ['spacious', 'Spacious']], s.density, v => save({ density: v }))),
      field('Message preview', seg([['2', 'Two lines'], ['1', 'One line'], ['0', 'None']], String(s.previewLines ?? 2), v => save({ previewLines: Number(v) }))),
      toggle('Show sender pictures in the list', s.showAvatars !== false, v => save({ showAvatars: v })),
      toggle('Group messages into conversations', s.conversationView, v => save({ conversationView: v }).then(() => loadView({ silent: true }))),
      toggle('Newest message on top in a conversation', s.newestFirst !== false, v => save({ newestFirst: v }))
    ];
  }

  function appsPane() {
    const list = h('div', { class: 'rule-list' });
    const drawApps = async () => {
      const catalog = await window.barid.apps.catalog();
      const on = new Set(S.settings.apps || []);
      fill(list, ...catalog.filter(a => a.kind === 'chat' || a.kind === 'app').map(a => h('div', { class: 'rule-card' },
        appTile(a, 30),
        h('div', { class: 'grow' }, h('div', null, h('b', null, a.name)), h('div', { class: 'help' }, a.host)),
        h('button', { class: 'btn small', title: `Sign out of ${a.name} in Barid and forget its data`, onclick: async () => {
          const ok = await window.barid.confirm(`Sign out of ${a.name} in Barid?`, `Barid forgets the ${a.name} sign-in and everything the page saved. Your ${a.name} account itself is not touched.`, 'Sign out');
          if (!ok) return;
          closeApp();
          await window.barid.apps.forget(a.id);
          toast(`Signed out of ${a.name} in Barid`);
        } }, 'Sign out'),
        h('label', { class: 'switch', title: on.has(a.id) ? 'Hide from the sidebar' : 'Show in the sidebar' },
          h('input', { type: 'checkbox', checked: on.has(a.id), onchange: e => {
            const next = e.target.checked ? [...on, a.id] : [...on].filter(x => x !== a.id);
            if (!e.target.checked) closeApp();
            save({ apps: catalog.filter(c => next.includes(c.id)).map(c => c.id) }).then(drawApps);
          } })))));
    };
    drawApps();
    const cal = h('select', { class: 'input', style: { maxWidth: '280px' }, onchange: e => { closeSide(); save({ calendarApp: e.target.value }); } },
      h('option', { value: '' }, 'No calendar button'),
      ...['gcal', 'outlookcal', 'outlookcal-personal'].map(id => appInfo(id)).filter(Boolean).map(a => h('option', { value: a.id, selected: S.settings.calendarApp === a.id }, a.name)));
    const customName = input({ placeholder: 'App name, e.g. CRM' });
    const customUrl = input({ placeholder: 'https://…' });
    const addCustom = h('button', { class: 'btn', onclick: async () => {
      const name = customName.value.trim();
      let url = customUrl.value.trim();
      if (!name || !url) { toast('Give the app a name and its web address.', { error: true }); return; }
      if (!/^https:\/\//.test(url)) url = 'https://' + url;
      const id = 'custom-' + Date.now();
      await save({ customApps: [...(S.settings.customApps || []), { id, name, url }], apps: [...(S.settings.apps || []), id] });
      await refreshCatalog();
      customName.value = ''; customUrl.value = '';
      drawApps();
      toast(`${name} added beside your mail`);
    } }, icon('plus'), 'Add custom app');
    return [
      h('h3', null, 'Apps'),
      h('p', { class: 'help', style: { marginTop: 0 } }, 'Keep your chats and tools next to your mail. Each app runs on its own: it signs in separately, and it cannot see your email.'),
      list,
      h('h3', { style: { marginTop: '22px' } }, 'Your own app'),
      h('p', { class: 'help', style: { marginTop: 0 } }, 'Any website can sit beside your mail — your CRM, a dashboard, an internal tool.'),
      h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, customName, customUrl, addCustom),
      ...(S.settings.customApps || []).map(a => h('div', { class: 'acct-card', style: { cursor: 'default', padding: '6px 12px', marginTop: '6px' } },
        h('div', { class: 'grow' }, h('div', null, a.name), h('div', { class: 'em' }, a.url)),
        h('button', { class: 'btn small danger', onclick: async () => {
          closeApp();
          await save({ customApps: (S.settings.customApps || []).filter(x => x.id !== a.id), apps: (S.settings.apps || []).filter(x => x !== a.id) });
          await refreshCatalog(); draw();
        } }, 'Remove'))),
      field('Calendar beside your mail', cal, 'The calendar button above your email list opens it on the right, so you can check your day while you read. Work accounts on Outlook use “Outlook Calendar”; Hotmail and Outlook.com use “Outlook.com Calendar”.')
    ];
  }

  function rulesPane() {
    const FIELD = { from: 'From', to: 'To', subject: 'Subject' };
    const ACTION = { archive: 'Archive it', move: 'Move it to a folder', read: 'Mark it as read', star: 'Star it', trash: 'Move it to Trash' };
    const acctName = id => (S.accounts.find(a => a.id === id) || {}).email || 'any account';
    const list = h('div', { class: 'rule-list' });
    const saveRules = rules => save({ rules });
    const drawList = () => {
      const rules = S.settings.rules || [];
      fill(list, ...(rules.length ? rules.map(r => h('div', { class: 'rule-card' + (r.enabled === false ? ' off' : '') },
        h('label', { class: 'switch', title: r.enabled === false ? 'Turn on' : 'Turn off' },
          h('input', { type: 'checkbox', checked: r.enabled !== false, onchange: e => saveRules(S.settings.rules.map(x => x.id === r.id ? { ...x, enabled: e.target.checked, pausedReason: e.target.checked ? undefined : x.pausedReason } : x)).then(drawList) })),
        h('div', { class: 'grow' },
          h('div', null, 'When ', h('b', null, FIELD[r.field] || 'From'), ' has ', h('b', null, `“${r.contains}”`)),
          h('div', { class: 'help' }, (r.action === 'move' ? `Move it to ${r.folder}` : ACTION[r.action]) + ' · ' + acctName(r.accountId)),
          r.pausedReason === 'too-broad' && r.enabled === false ? h('div', { class: 'help warn' }, 'Paused by Barid: it sent almost every new email to Trash. Make it more specific before you turn it on.') : null),
        h('button', { class: 'btn small', title: 'Do this to the matching email already in your inbox', onclick: async e => {
          const ok = await window.barid.confirm('Run this rule on your inbox now?', 'It will also act on email that is already in your inbox, not only on new email.', 'Run now');
          if (!ok) return;
          spinBtn(e.currentTarget, true, 'Running');
          try { const n = await api.call('runRuleNow', r); toast(n ? `Done: ${n} email${n === 1 ? '' : 's'}` : 'No email in your inbox matches this rule'); loadView({ silent: true }); }
          catch (err) { toast(cleanErr(err)); }
          spinBtn(e.currentTarget, false, 'Run now');
        } }, 'Run now'),
        h('button', { class: 'icon-btn', title: 'Delete rule', onclick: () => saveRules(S.settings.rules.filter(x => x.id !== r.id)).then(drawList) }, icon('trash'))))
        : [h('div', { class: 'help', style: { color: 'var(--muted)' } }, 'No rules yet.')]));
    };
    drawList();

    // the form for a new rule
    const fieldSel = h('select', { class: 'input' }, ...Object.entries(FIELD).map(([k, v]) => h('option', { value: k }, v)));
    const text = input({ placeholder: 'e.g. salla.sa or Invoice' });
    const action = h('select', { class: 'input' }, ...Object.entries(ACTION).map(([k, v]) => h('option', { value: k }, v)));
    const account = h('select', { class: 'input' }, h('option', { value: '' }, 'Any account'), ...S.accounts.map(a => h('option', { value: a.id }, a.email)));
    const folder = h('select', { class: 'input hidden' });
    const note = h('div', { class: 'help' });
    const syncForm = async () => {
      const move = action.value === 'move';
      if (move && !account.value && S.accounts[0]) account.value = S.accounts[0].id;
      folder.classList.toggle('hidden', !move);
      note.textContent = move ? 'Folders belong to one account, so pick the account first.' : '';
      if (move && account.value) {
        const folders = await api.call('folders', account.value).catch(() => []);
        fill(folder, ...folders.filter(f => !['\\Inbox', '\\Drafts', '\\Sent'].includes(f.specialUse)).map(f => h('option', { value: f.path }, f.path)));
      }
    };
    action.addEventListener('change', syncForm);
    account.addEventListener('change', syncForm);
    if (ruleDraft) {
      fieldSel.value = ruleDraft.field || 'from';
      text.value = ruleDraft.contains || '';
      if (ruleDraft.accountId) account.value = ruleDraft.accountId;
      if (ruleDraft.action) action.value = ruleDraft.action;
      ruleDraft = null;
      syncForm();
      setTimeout(() => { text.closest('.rule-form')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); text.focus(); text.select(); }, 60);
    }
    const add = h('button', { class: 'btn primary', onclick: async () => {
      if (!text.value.trim()) { text.focus(); return toast('Type what the email should contain'); }
      if (action.value === 'move' && !folder.value) return toast('Pick a folder');
      const q = text.value.trim().toLowerCase();
      if (action.value === 'trash' && (q.length < 3 || ['@', '.com', 'com', 'gmail', 'gmail.com', 'mail', 'www'].includes(q) || (fieldSel.value === 'to' && S.accounts.some(a => String(a.email || '').toLowerCase().includes(q))))) {
        text.focus();
        return toast('That would send almost every email to Trash. Use a longer sender, word or address.');
      }
      const rule = { id: Date.now().toString(36), field: fieldSel.value, contains: text.value.trim(), action: action.value, folder: action.value === 'move' ? folder.value : '', accountId: account.value, enabled: true };
      await saveRules([...(S.settings.rules || []), rule]);
      text.value = '';
      drawList();
      toast('Rule added. It works on new email from now on.');
    } }, icon('plus'), 'Add rule');

    return [
      h('h3', null, 'Rules'),
      h('p', { class: 'help', style: { marginTop: 0 } }, 'Sort new email by itself as it arrives, for example move every Salla order to a Store folder.'),
      list,
      h('div', { class: 'rule-form' },
        h('div', { class: 'rule-line' }, h('span', null, 'When'), fieldSel, h('span', null, 'has'), text),
        h('div', { class: 'rule-line' }, h('span', null, 'then'), action, account, folder),
        note,
        h('div', null, add))
    ];
  }

  function swipeSel(key, value) {
    const opts = [['archive', 'Archive'], ['trash', 'Delete'], ['read', 'Read / unread'], ['star', 'Star'], ['none', 'Nothing']];
    return h('select', { class: 'input', onchange: e => save({ [key]: e.target.value }) }, ...opts.map(([k, l]) => h('option', { value: k, selected: k === value }, l)));
  }

  function readingPane() {
    const s = S.settings;
    const list = h('div');
    const drawTrusted = () => fill(list, ...(S.settings.trustedSenders.length ? S.settings.trustedSenders.map(addr => h('div', { class: 'acct-card', style: { cursor: 'default', padding: '6px 12px' } },
      h('div', { class: 'grow' }, addr),
      h('button', { class: 'icon-btn', title: 'Remove', onclick: async () => { await save({ trustedSenders: S.settings.trustedSenders.filter(x => x !== addr) }); drawTrusted(); } }, icon('x')))) : [h('div', { class: 'help', style: { color: 'var(--muted)' } }, 'None yet. Use “Always show from this sender” on a message.')]));
    drawTrusted();
    return [
      h('h3', null, 'Reading'),
      toggle('Mark as read when opened', s.markReadOnOpen, v => save({ markReadOnOpen: v })),
      toggle('Offer to send read receipts', s.readReceipts !== 'never', v => save({ readReceipts: v ? 'ask' : 'never' }), 'When a sender asks to know you read their email, Barid shows a bar so you can send it or not. Nothing is sent unless you click Send receipt.'),
      toggle('Smart Inbox', s.smartInbox !== false, v => save({ smartInbox: v }), 'People first, then notifications and newsletters grouped below, like Spark.'),
      toggle('Gatekeeper', !!(s.gatekeeper && s.gatekeeper.on), async v => { await api.call('setGatekeeper', v); const st = await api.call('settings'); S.settings = st; draw(); }, 'New senders wait in the Gatekeeper box until you approve them. Everyone already in your inbox is approved when you turn it on.'),
      field('Swipe with two fingers on an email', h('div', { class: 'rule-line' },
        h('span', null, 'Left'), swipeSel('swipeLeft', s.swipeLeft ?? 'archive'),
        h('span', null, 'Right'), swipeSel('swipeRight', s.swipeRight ?? 'read')), 'On a trackpad or Magic Mouse, like Mail on the Mac.'),
      toggle('Dark background for emails in dark mode', s.darkMessages !== false, v => save({ darkMessages: v }), 'Turn off to always see emails on white, the way the sender designed them.'),
      toggle('Show pictures from the internet in every email', s.loadRemoteImages, v => save({ loadRemoteImages: v }), 'Off is safer: senders can tell when you open their email if pictures load.'),
      s.loadRemoteImages ? null : toggle('Always show pictures from people you write to', s.picturesFromPeopleYouWrite !== false, v => save({ picturesFromPeopleYouWrite: v }), 'People you have sent email to are trusted, so their pictures load by themselves.'),
      field('Senders whose pictures always show', list),
      h('h3', { style: { marginTop: '22px' } }, 'Open tracking'),
      h('div', { class: 'help', style: { color: 'var(--muted)', marginBottom: '8px' } },
        'Know when a client opens your email. Needs your own tiny tracking server (free on Cloudflare, 5 minutes to deploy — see tracking-worker/README.md in the Barid repo). Tracking is off unless you tick Track opens while writing.'),
      field('Tracking server URL', h('input', { class: 'input', placeholder: 'https://track.yourdomain.com', value: s.trackingUrl || '', onchange: e => save({ trackingUrl: e.target.value.trim() }) })),
      field('Tracking key', h('input', { class: 'input', type: 'password', placeholder: 'The TRACKING_KEY you set on the server', value: s.trackingKey || '', onchange: e => save({ trackingKey: e.target.value.trim() }) })),
      h('div', { style: { margin: '6px 0 12px' } }, h('button', { class: 'btn small', onclick: async () => {
        try { await api.call('testTracking'); toast('Tracking server is up and the key matches'); }
        catch (e) { toast(cleanErr(e), { error: true }); }
      } }, 'Test connection')),
      field('Tracked emails', (() => {
        const box = h('div', null, h('div', { class: 'help', style: { color: 'var(--muted)' } }, 'Loading…'));
        api.call('listTracked').then(list => {
          if (!list.length) { box.replaceChildren(h('div', { class: 'help', style: { color: 'var(--muted)' } }, 'None yet. Tick Track opens while writing.')); return; }
          box.replaceChildren(...list.map(t => h('div', { class: 'acct-card', style: { cursor: 'default', padding: '6px 12px' } },
            h('div', { class: 'grow' }, h('div', null, t.subject || '(no subject)'),
              h('div', { class: 'em' }, `To ${(t.to || []).join(', ')} · sent ${new Date(t.sentAt).toLocaleString()}`)),
            h('b', null, t.opens && t.opens.length ? `Opened ${t.opens.length}× · last ${new Date(t.opens[t.opens.length - 1].at).toLocaleString()}` : 'Not opened yet'))));
        }).catch(() => box.replaceChildren(h('div', { class: 'help' }, 'Could not load.')));
        return box;
      })()),
      field('Blocked senders', h('div', null,
        ...(S.settings.blockedSenders || []).length
          ? (S.settings.blockedSenders || []).map(addr => h('div', { class: 'acct-card', style: { cursor: 'default', padding: '6px 12px' } },
              h('span', { class: 'grow' }, addr),
              h('button', { class: 'btn small', onclick: async () => { await save({ blockedSenders: (S.settings.blockedSenders || []).filter(x => x !== addr) }); draw(); } }, 'Unblock')))
          : [h('div', { class: 'help', style: { color: 'var(--muted)' } }, 'None. Block a sender from the More menu on a message.')]))
    ];
  }

  function writingPane() {
    const s = S.settings;
    const list = h('div');
    const drawTemplates = () => fill(list, ...(S.settings.templates || []).map(t => {
      const name = input({ value: t.name, placeholder: 'Template name' });
      const body = h('textarea', { class: 'input', placeholder: 'What the template says', style: { height: '74px', padding: '8px 10px' } });
      body.value = htmlToText(t.html);
      const commit = () => save({ templates: S.settings.templates.map(x => x.id === t.id ? { ...x, name: name.value.trim() || 'Untitled', html: textToHtmlLite(body.value) } : x) });
      name.addEventListener('change', commit);
      body.addEventListener('change', commit);
      return h('div', { class: 'tpl-card' },
        h('div', { class: 'tpl-head' }, name, h('button', { class: 'icon-btn', title: 'Delete template', onclick: async () => { await save({ templates: S.settings.templates.filter(x => x.id !== t.id) }); drawTemplates(); } }, icon('trash'))),
        body);
    }), h('button', { class: 'btn', onclick: async () => { await save({ templates: [...(S.settings.templates || []), { id: 't' + Date.now(), name: 'New template', html: '' }] }); drawTemplates(); } }, icon('plus'), 'Add template'));
    drawTemplates();
    const snippetList = h('div');
    const drawSnippets = () => fill(snippetList, ...(S.settings.snippets || []).map(sn => {
      const name = input({ value: sn.name, placeholder: 'Snippet name' });
      const to = input({ value: sn.to || '', placeholder: 'To: name@company.com, …' });
      const subject = input({ value: sn.subject || '', placeholder: 'Subject' });
      const body = h('textarea', { class: 'input', placeholder: 'What it says', style: { height: '64px', padding: '8px 10px' } });
      body.value = sn.body || '';
      const commit = () => save({ snippets: S.settings.snippets.map(x => x.id === sn.id ? { ...x, name: name.value.trim() || 'Untitled', to: to.value.trim(), subject: subject.value, body: body.value } : x) });
      [name, to, subject, body].forEach(el => el.addEventListener('change', commit));
      return h('div', { class: 'tpl-card' },
        h('div', { class: 'tpl-head' }, name, h('button', { class: 'icon-btn', title: 'Delete snippet', onclick: async () => { await save({ snippets: S.settings.snippets.filter(x => x.id !== sn.id) }); drawSnippets(); } }, icon('trash'))),
        to, subject, body);
    }), h('button', { class: 'btn', onclick: async () => { await save({ snippets: [...(S.settings.snippets || []), { id: 's' + Date.now(), name: 'New snippet', to: '', subject: '', body: '' }] }); drawSnippets(); } }, icon('plus'), 'Add snippet'));
    drawSnippets();
    return [
      h('h3', null, 'Writing'),
      field('Undo send', seg([['0', 'Off'], ['5', '5 seconds'], ['10', '10 seconds'], ['20', '20 seconds'], ['30', '30 seconds']], String(s.undoSeconds ?? 10), v => save({ undoSeconds: Number(v) })), 'How long you have to take a message back after pressing Send.'),
      field('Templates', list, 'Insert one from the template button while writing. Saving a message as a template adds it here.'),
      h('h3', { style: { marginTop: '22px' } }, 'Snippets'),
      h('p', { class: 'help', style: { marginTop: 0 } }, 'A whole email ready in one click: recipients, subject and text. Snippets appear in the sidebar; click one and just press Send.'),
      snippetList
    ];
  }

  function autoReplyPane() {
    const ar = { on: false, start: null, end: null, subject: '', message: '', accountIds: [], onlyContacts: false, everyDays: 4, ...(S.settings.autoReply || {}) };
    const put = patch => { Object.assign(ar, patch); return save({ autoReply: patch }); };
    const pad = n => String(n).padStart(2, '0');
    const local = ms => { if (!ms) return ''; const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    const fromLocal = v => (v ? new Date(v).getTime() : null);
    const status = h('div', { class: 'ar-status' });
    const drawStatus = () => {
      const now = Date.now();
      const msg = !ar.on ? ['off', 'Automatic replies are off.']
        : !String(ar.message || '').trim() ? ['warn', 'Write a message below, or nothing is sent.']
        : ar.start && now < ar.start ? ['wait', `Replies start ${new Date(ar.start).toLocaleString()}.`]
        : ar.end && now > ar.end ? ['warn', 'The end date has passed, so nothing is being sent.']
        : ['on', ar.end ? `On. People who write to you get your reply until ${new Date(ar.end).toLocaleString()}.` : 'On. People who write to you get your reply until you turn it off.'];
      status.className = 'ar-status ' + msg[0];
      fill(status, icon(msg[0] === 'on' ? 'check' : msg[0] === 'off' ? 'reply' : 'clock'), h('span', null, msg[1]));
    };
    const start = input({ type: 'datetime-local', value: local(ar.start), onchange: async e => { await put({ start: fromLocal(e.target.value) }); drawStatus(); } });
    const end = input({ type: 'datetime-local', value: local(ar.end), onchange: async e => { await put({ end: fromLocal(e.target.value) }); drawStatus(); } });
    const dates = h('div', { class: 'ar-dates' + (ar.start || ar.end ? '' : ' hidden') }, h('label', null, 'Start', start), h('label', null, 'End', end));
    const period = seg([['always', 'Until I turn them off'], ['dates', 'Only between two dates']], ar.start || ar.end ? 'dates' : 'always', async v => {
      dates.classList.toggle('hidden', v !== 'dates');
      if (v === 'always') { start.value = ''; end.value = ''; await put({ start: null, end: null }); }
      else if (!ar.end) { const d = new Date(); d.setDate(d.getDate() + 7); d.setHours(9, 0, 0, 0); end.value = local(d.getTime()); await put({ end: d.getTime() }); }
      drawStatus();
    });
    let timer = null;
    // fields typed one after another are saved together, so a quick switch from Subject to Message keeps both
    let pending = {};
    const flush = async () => { clearTimeout(timer); const patch = pending; pending = {}; if (Object.keys(patch).length) { await save({ autoReply: patch }); drawStatus(); } };
    const later = patch => { clearTimeout(timer); Object.assign(ar, patch); Object.assign(pending, patch); timer = setTimeout(flush, 400); };
    leaveHooks.push(flush);
    const subject = input({ value: ar.subject || '', placeholder: 'Automatic reply: (their subject)', dir: 'auto', oninput: e => later({ subject: e.target.value }) });
    const message = h('textarea', { class: 'input ar-message', dir: 'auto', placeholder: 'Hi, thanks for your email. I\u2019m out of the office until Sunday with limited access to email. I\u2019ll reply as soon as I\u2019m back.', oninput: e => later({ message: e.target.value }) }, ar.message || '');
    const samples = [
      ['Out of office', 'Hi, thanks for your email. I\u2019m out of the office with limited access to email and will reply as soon as I\u2019m back.'],
      ['On holiday', 'Hi, thanks for your message. I\u2019m on holiday and back on [date]. For anything urgent, please contact [name] at [email].'],
      ['\u0628\u0627\u0644\u0639\u0631\u0628\u064a', '\u0623\u0647\u0644\u0627\u064b\u060c \u0634\u0643\u0631\u0627\u064b \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u062a\u0643. \u0623\u0646\u0627 \u062e\u0627\u0631\u062c \u0627\u0644\u0645\u0643\u062a\u0628 \u062d\u0627\u0644\u064a\u0627\u064b\u060c \u0648\u0633\u0623\u0631\u062f \u0639\u0644\u064a\u0643 \u0641\u0648\u0631 \u0639\u0648\u062f\u062a\u064a.']
    ];
    const sampleRow = h('div', { class: 'ar-samples' }, h('span', { class: 'help' }, 'Start from:'), ...samples.map(([label, text]) => h('button', { class: 'chip', dir: 'auto', onclick: () => { message.value = text; later({ message: text }); message.focus(); } }, label)));
    const allIds = S.accounts.map(a => a.id);
    const acctBox = h('div', { class: 'ar-accounts' }, ...S.accounts.map(a => h('label', { class: 'toggle' },
      h('input', { type: 'checkbox', checked: !ar.accountIds.length || ar.accountIds.includes(a.id), onchange: async () => {
        const picked = [...acctBox.querySelectorAll('input')].map((el, i) => (el.checked ? allIds[i] : null)).filter(Boolean);
        await put({ accountIds: picked.length === allIds.length ? [] : picked });
      } }), h('span', null, a.email))));
    drawStatus();
    return [
      h('h3', null, 'Automatic replies'),
      h('p', { class: 'help', style: { marginTop: 0 } }, 'Let people know you\u2019re away, like Out of office in Outlook. Each person gets your reply once, not on every email.'),
      toggle('Send automatic replies', ar.on, async v => { await put({ on: v }); drawStatus(); }),
      status,
      field('When', h('div', null, period, dates)),
      field('Subject', subject, 'Leave it empty to use \u201cAutomatic reply:\u201d and their subject.'),
      field('Message', h('div', null, message, sampleRow)),
      S.accounts.length > 1 ? field('Accounts', acctBox, 'Only email that reaches these accounts gets a reply.') : null,
      toggle('Only reply to people I\u2019ve emailed before', ar.onlyContacts, v => put({ onlyContacts: v }), 'Strangers and cold emails get no reply.'),
      field('Reply to the same person again after', seg([['1', '1 day'], ['4', '4 days'], ['7', '7 days']], String(ar.everyDays || 4), v => put({ everyDays: Number(v) }))),
      h('div', { class: 'help ar-note' }, icon('info'), h('span', null, 'Barid sends these while it\u2019s open on your Mac, even hidden in the menu bar. Newsletters, mailing lists, automatic emails, no-reply addresses, and mail without your address in To or Cc (like forwarded mail or Bcc), never get one.'))
    ];
  }

  function notificationsPane() {
    const s = S.settings;
    const defBtn = h('button', { class: 'btn' }, 'Make Barid my default mail app');
    api.isDefaultMail().then(yes => { if (yes) { defBtn.disabled = true; defBtn.textContent = 'Barid is your default mail app'; } });
    defBtn.onclick = async () => { await api.makeDefaultMail(); defBtn.disabled = true; defBtn.textContent = 'Barid is your default mail app'; };
    return [
      h('h3', null, 'Notifications'),
      toggle('Notify me about new mail in the inbox', s.notifications, v => save({ notifications: v })),
      toggle('Show the first line of the email', s.notificationPreview !== false, v => save({ notificationPreview: v }), 'Turn off to see only who it is from, for example when you share your screen.'),
      window.barid.platform === 'darwin' ? toggle('Open Barid when you log in', !!s.openAtLogin, v => save({ openAtLogin: v }), 'It opens in the background, so new mail and notifications arrive from the start of your day.') : null,
      window.barid.platform === 'darwin' ? toggle('Show Barid in the menu bar', s.menuBar !== false, v => save({ menuBar: v }), 'A small envelope at the top of the screen with your unread count, the newest unread email and New Message.') : null,
      h('div', { class: 'note' }, 'Barid also puts the unread count on its Dock icon, and lets you know when snoozed mail comes back.'),
      h('h3', { style: { marginTop: '22px' } }, 'Quiet hours'),
      (() => {
        const q = s.quietHours || {};
        const hourSel = (val, onchange) => h('select', { class: 'input', style: { width: 'auto' }, onchange },
          h('option', { value: '' }, 'Off'),
          ...Array.from({ length: 24 }, (_, i) => h('option', { value: i, selected: val === i }, `${String(i).padStart(2, '0')}:00`)));
        let from = q.from, to = q.to;
        const commit = () => save({ quietHours: (from == null || to == null || from === '' || to === '') ? null : { from: Number(from), to: Number(to) } });
        return h('div', { class: 'rule-line' }, 'No notifications from ',
          hourSel(from, e => { from = e.target.value; commit(); }), ' to ',
          hourSel(to, e => { to = e.target.value; commit(); }));
      })(),
      h('h3', { style: { marginTop: '22px' } }, 'Accounts'),
      ...S.accounts.map(a => toggle(`Notify me about ${a.email}`, !(s.mutedAccounts || []).includes(a.id), v => {
        const list = s.mutedAccounts || [];
        save({ mutedAccounts: v ? list.filter(x => x !== a.id) : [...list, a.id] });
      })),
      h('h3', { style: { marginTop: '22px' } }, 'Mail links'),
      field('When you click an email link on a website', defBtn)
    ];
  }

  function signinPane() {
    const o = S.settings.oauth || {};
    const gId = input({ value: (o.google || {}).clientId || '', placeholder: '…apps.googleusercontent.com' });
    const gSecret = input({ type: 'password', value: (o.google || {}).clientSecret || '', placeholder: 'Client secret (for Desktop apps)' });
    const mId = input({ value: (o.microsoft || {}).clientId || '', placeholder: '00000000-0000-0000-0000-000000000000' });
    const ySecret = input({ type: 'password', value: (o.yahoo || {}).clientSecret || '', placeholder: 'Consumer Secret from your Yahoo app page' });
    const btn = h('button', { class: 'btn primary', onclick: async () => {
      await save({ oauth: { google: { clientId: gId.value.trim(), clientSecret: gSecret.value.trim() }, microsoft: { clientId: mId.value.trim() }, yahoo: { clientId: (o.yahoo || {}).clientId || '', clientSecret: ySecret.value.trim() } } });
      toast('Saved. Browser sign-in is ready.');
    } }, 'Save');
    return [
      h('h3', null, 'Sign-in apps'),
      h('div', { class: 'note' }, 'Barid signs you in through your browser, like Mailbird. ',
        'Google and Microsoft sign-in are built in and open your browser, like Mailbird. Nothing to paste here; these fields only override Barid\u2019s own app IDs if you registered your own.'),
      h('h3', { style: { fontSize: '13px' } }, 'Google'),
      field('Client ID', gId),
      field('Client secret', gSecret),
      h('h3', { style: { fontSize: '13px', marginTop: '18px' } }, 'Microsoft'),
      field('Application (client) ID', mId, 'Register it as a public app with the redirect address http://localhost'),
      h('h3', { style: { fontSize: '13px', marginTop: '18px' } }, 'Yahoo'),
      field('Client secret', ySecret, 'Paste the Consumer Secret from developer.yahoo.com/apps once. Yahoo mail access also needs Yahoo\u2019s approval of the developer access request.'),
      btn
    ];
  }

  function aboutPane() {
    const s = S.settings;
    const ver = h('span', null, '');
    api.info().then(i => { ver.textContent = `Version ${i.version}${i.demo ? ' · demo mode' : ''}`; });
    return [
      h('div', { style: { textAlign: 'center', paddingTop: '30px' } },
        logo(), h('h3', { style: { fontSize: '20px', margin: '10px 0 4px' } }, 'Barid'), h('div', { style: { color: 'var(--muted)' } }, ver),
        h('p', { style: { color: 'var(--muted)', maxWidth: '380px', margin: '16px auto' } }, 'Barid talks straight to your mail servers. Your mail and passwords stay on this Mac.'),
        h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center' } },
          h('button', { class: 'btn', onclick: async e => {
            const b = e.currentTarget; b.disabled = true; b.textContent = 'Checking…';
            const st = await api.update.check();
            b.disabled = false;
            b.textContent = { current: 'Up to date', ready: 'Update ready: restart Barid', unsupported: 'Updates work in the installed app', error: 'Couldn\'t check, try again' }[st.state] || 'Check for updates';
          } }, 'Check for updates'),
          h('button', { class: 'btn', onclick: () => { ui.close(); showShortcuts(); } }, 'Keyboard shortcuts'),
          h('button', { class: 'btn', onclick: () => { ui.close(); maybeTour(true); } }, 'Show the tour'))),
      h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '14px' } },
        h('button', { class: 'btn', onclick: async () => { if (await window.barid.exportBackup()) toast('Backup saved (settings only, no passwords)'); } }, 'Export settings backup'),
        h('button', { class: 'btn', onclick: async () => {
          try { const r = await window.barid.importBackup(); if (r) toast('Settings imported. Add your accounts again to sign in.'); }
          catch (e) { toast(cleanErr(e), { error: true }); }
        } }, 'Import backup')),
      h('div', { style: { maxWidth: '420px', margin: '18px auto 0' } },
        toggle('Update Barid automatically', s.autoUpdate !== false, v => save({ autoUpdate: v }), 'New versions download quietly in the background. Restart Barid when you see "Restart to update".'))
    ];
  }

  drawNav();
  draw();
  const ui = sheet('Settings', h('div', { class: 'cols' }, nav, pane), { cls: 'settings', onClose: leave });
}

// ------------------------------------------------------------ shortcuts

export function showShortcuts() {
  const rows = [
    ['New message', 'C'], ['Reply', 'R'], ['Reply all', 'A'], ['Forward', 'F'],
    ['Archive', 'E'], ['Delete', '#'], ['Junk', '!'], ['Snooze', 'B'],
    ['Star', 'S'], ['Read / unread', 'U'], ['Move to folder', 'V'], ['New folder', 'Shift N'], ['Next / previous', 'J / K'],
    ['Search', '/'], ['Send', '⌘ ↩'], ['Inbox', 'G'], ['Settings', '⌘ ,'],
    ['Close', 'Esc'], ['This list', '?']
  ];
  sheet('Keyboard shortcuts', h('div', { style: { padding: '4px 24px 22px' } },
    h('div', { class: 'shortcuts-grid' }, rows.map(([label, keys]) => h('div', null, h('span', null, label), h('span', null, ...keys.split(' ').map(k => h('kbd', null, k))))))), { cls: 'shortcuts' });
}
