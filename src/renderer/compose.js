import { h, fill, icon, toast, popover, closePopover, parseAddressList, isEmail, fmtDate, fmtSize, displayName } from './util.js';
import { S, cleanErr } from './app.js';

const api = window.barid;

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function sigHtml(account) {
  if (!account || (!account.signature && !account.signatureImage)) return '';
  const img = account.signatureImage ? `<br><img src="${account.signatureImage}" alt="" style="max-width:220px;max-height:80px">` : '';
  return `<div class="sig" data-sig="1"><br>-- <br>${escapeHtml(account.signature || '').replace(/\n/g, '<br>')}${img}</div>`;
}

/** Make the original message safe to show inside the editor: no styles that leak, no remote pictures. */
function quoteableHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  doc.querySelectorAll('style, link, meta, script, iframe, object, embed').forEach(n => n.remove());
  doc.querySelectorAll('img').forEach(img => { if (!/^data:/i.test(img.getAttribute('src') || '')) img.remove(); });
  doc.querySelectorAll('[style]').forEach(n => { if (/position\s*:\s*(fixed|absolute|sticky)/i.test(n.getAttribute('style'))) n.removeAttribute('style'); });
  return doc.body.innerHTML;
}

/** One of your own addresses: any account's main address or one of its aliases, whatever the case. */
function mine(address) {
  const x = String(address || '').trim().toLowerCase();
  return !!x && S.accounts.some(a => [a.email, ...(a.aliases || [])].some(e => String(e || '').trim().toLowerCase() === x));
}

function uniq(list) {
  const seen = new Set();
  return list.filter(a => a && a.address && !seen.has(a.address.toLowerCase()) && seen.add(a.address.toLowerCase()));
}

export function buildFromMessage(mode, m) {
  const subj = m.subject || '';
  if (mode === 'forwardAttachment') {
    // the whole email goes along as a file, the way Outlook's "Forward as attachment" does
    const name = (subj.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'message') + '.eml';
    return { to: [], cc: [], subject: /^fwd?:/i.test(subj) ? subj : 'Fwd: ' + subj, quoted: '', inReplyTo: null, references: [], replyToId: null, forward: null, forwardEml: [{ id: m.id, filename: name }] };
  }
  const people = (m.replyTo && m.replyTo.length ? m.replyTo : [m.from]).filter(Boolean);
  let to = [], cc = [];
  if (mode === 'reply' || mode === 'replyAll') {
    // replying to something you sent goes back to the same people
    to = mine(m.from && m.from.address) ? (m.to || []) : people;
    if (mode === 'replyAll') {
      cc = [...(m.to || []), ...(m.cc || [])].filter(a => !mine(a.address));
      to = to.filter(a => !mine(a.address));
      cc = cc.filter(a => !to.some(t => t.address.toLowerCase() === a.address.toLowerCase()));
    }
  }
  const prefix = mode === 'forward' ? 'Fwd: ' : 'Re: ';
  const subject = new RegExp(`^${prefix.trim()}`, 'i').test(subj) ? subj : prefix + subj;
  const when = fmtDate(m.date, true);
  const fromText = m.from ? `${m.from.name ? m.from.name + ' ' : ''}&lt;${escapeHtml(m.from.address)}&gt;` : '';
  let quoted;
  if (mode === 'forward') {
    quoted = `<br><br><div>---------- Forwarded message ----------<br>From: ${fromText}<br>Date: ${escapeHtml(when)}<br>Subject: ${escapeHtml(subj)}<br>To: ${escapeHtml((m.to || []).map(a => a.address).join(', '))}<br><br></div>${quoteableHtml(m.html)}`;
  } else {
    quoted = `<br><br><div>On ${escapeHtml(when)}, ${fromText} wrote:</div><blockquote>${quoteableHtml(m.html)}</blockquote>`;
  }
  const refs = [...(m.references || []), m.messageId].filter(Boolean);
  return {
    to: uniq(to), cc: uniq(cc), subject, quoted,
    inReplyTo: mode === 'forward' ? null : m.messageId,
    references: mode === 'forward' ? [] : refs,
    replyToId: mode === 'forward' ? null : m.id,
    forward: mode === 'forward' && m.attachments && m.attachments.length ? { id: m.id, attachments: m.attachments } : null
  };
}

export function handleMailto(url) {
  try {
    const u = new URL(url);
    const to = parseAddressList(decodeURIComponent(u.pathname || ''));
    const q = u.searchParams;
    openCompose({ mode: 'new', to: [...to, ...parseAddressList(q.get('to'))], cc: parseAddressList(q.get('cc')), bcc: parseAddressList(q.get('bcc')), subject: q.get('subject') || '', body: q.get('body') || '' });
  } catch { openCompose({ mode: 'new' }); }
}

function recipientField(label, initial, onChange) {
  let list = [...initial];
  const wrap = h('div', { class: 'recips' });
  const input = h('input', { placeholder: '', spellcheck: false, autocomplete: 'off', 'aria-label': `${label} recipients` });
  let sugg = [], hl = 0;
  const commit = text => {
    const added = parseAddressList(text);
    if (!added.length) return false;
    list = uniq([...list, ...added]);
    input.value = '';
    closePopover();
    draw();
    onChange(list);
    return true;
  };
  const showSuggest = async () => {
    const q = input.value.trim();
    if (q.length < 1) { closePopover(); return; }
    sugg = await api.call('suggestContacts', q);
    if (!sugg.length || input.value.trim() !== q) { closePopover(); return; }
    hl = 0;
    const pop = popover(input, sugg.map(s => ({ label: s.name ? `${s.name} <${s.address}>` : s.address, icon: 'user', run: () => { commit(s.name ? `${s.name} <${s.address}>` : s.address); input.focus(); } })), { width: 340 });
    pop.firstChild && pop.firstChild.classList.add('hl');
  };
  input.addEventListener('input', () => {
    if (/[,;]$/.test(input.value)) { commit(input.value.replace(/[,;]$/, '')); return; }
    showSuggest();
  });
  input.addEventListener('keydown', e => {
    const pop = document.querySelector('.popover');
    if (pop && sugg.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const btns = pop.querySelectorAll('button');
      btns[hl] && btns[hl].classList.remove('hl');
      hl = (hl + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length;
      btns[hl].classList.add('hl');
      return;
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && input.value.trim()) {
      e.preventDefault();
      if (pop && sugg[hl]) commit(sugg[hl].name ? `${sugg[hl].name} <${sugg[hl].address}>` : sugg[hl].address);
      else commit(input.value);
    }
    if (e.key === 'Backspace' && !input.value && list.length) { list.pop(); draw(); onChange(list); }
  });
  input.addEventListener('blur', () => setTimeout(() => { if (input.value.trim() && !document.querySelector('.popover:hover')) commit(input.value); }, 150));
  input.addEventListener('paste', e => {
    const text = e.clipboardData.getData('text');
    if (/[,;\n]/.test(text)) { e.preventDefault(); commit(text); }
  });
  function draw() {
    fill(wrap, ...list.map((a, i) => h('span', { class: 'rchip' + (isEmail(a.address) ? '' : ' bad'), title: a.address },
      h('span', null, a.name || a.address),
      h('button', { title: 'Remove', onclick: () => { list.splice(i, 1); draw(); onChange(list); } }, icon('x')))), input);
  }
  draw();
  const row = h('div', { class: 'c-field', onclick: e => { if (e.target === row || e.target === wrap) input.focus(); } }, h('label', null, label), wrap);
  row.focusInput = () => input.focus();
  row.flush = () => { if (input.value.trim()) commit(input.value); return list; };
  return row;
}

// how many times a draft was saved on this Mac, and the compose windows open now, by draft
const localSaveGen = new Map(); // draft id -> how many times it was saved on this Mac
const liveDrafts = new Map();

export function openCompose(opts = {}) {
  if (!S.accounts.length) { toast('Add an account first.'); return; }
  // reopen the autosaved draft when starting a fresh message
  // reopen the newest draft kept on this Mac that no other window has open
  const kept = Object.values(S.settings.composeDrafts || {}).filter(d => !liveDrafts.has(d.draftId)).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))[0]
    || (S.settings.composeDraft && !liveDrafts.has(S.settings.composeDraft.draftId) ? S.settings.composeDraft : null);
  if (!opts.restore && !opts.message && !opts.to && !opts.subject && !opts.body && kept) {
    opts = { ...opts, restore: kept };
  }
  closePopover();
  const opener = document.activeElement;
  const appEl = document.getElementById('app');
  const trap = on => { if (appEl) appEl.inert = on; };
  const restoreFocus = () => { trap(false); if (opener && opener.isConnected && opener.focus) opener.focus(); };
  const startAccount = S.accounts.find(a => a.id === opts.accountId) ||
    S.accounts.find(a => a.id === (S.view.kind === 'folder' ? S.view.accountId : S.accountFilter)) ||
    S.accounts.find(a => a.id === S.settings.defaultAccountId) || S.accounts[0];
  const base = opts.message ? buildFromMessage(opts.mode, opts.message) : { to: opts.to || [], cc: opts.cc || [], subject: opts.subject || '', quoted: '' };
  const draft = {
    accountId: startAccount.id, fromAddress: startAccount.email, to: base.to, cc: base.cc || [], bcc: opts.bcc || [], subject: base.subject,
    inReplyTo: base.inReplyTo, references: base.references, replyToId: base.replyToId, attachments: [],
    forward: base.forward ? base.forward.attachments.map(a => ({ ...a, from: base.forward.id })) : [],
    forwardEml: base.forwardEml || [],
    followUpDays: 0, serverDraftId: null, trackOpens: false, important: false, readReceipt: false,
    draftId: Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
  };
  const back = opts.restore;
  if (back) {
    Object.assign(draft, {
      accountId: S.accounts.some(a => a.id === back.accountId) ? back.accountId : draft.accountId,
      fromAddress: back.fromAddress || draft.fromAddress,
      to: back.to || [], cc: back.cc || [], bcc: back.bcc || [], subject: back.subject || '',
      inReplyTo: back.inReplyTo, references: back.references, replyToId: back.replyToId,
      attachments: (back.attachments || []).map(a => ({ ...a })),
      forward: (back.forwardAttachments || []).map(a => ({ from: a.fromMessage, index: a.index, filename: a.filename })),
      forwardEml: (back.forwardMessages || []).map(a => ({ id: a.id, filename: a.filename })),
      important: !!back.important, readReceipt: !!back.readReceipt,
      followUpDays: Number(back.followUpDays) || 0, trackOpens: !!back.trackOpens,
      serverDraftId: back.serverDraftId || null, draftId: back.draftId || draft.draftId
    });
  }
  let showCc = draft.cc.length > 0 || draft.bcc.length > 0;
  let sending = false, closing = false;
  let dirty = false;

  const editor = h('div', { class: 'editor', contentEditable: 'true', 'data-placeholder': 'Write your message…', spellcheck: true, dir: 'auto' });
  const bodyText = opts.body ? escapeHtml(opts.body).replace(/\n/g, '<br>') : '';
  editor.innerHTML = back ? (back.bodyHtml || escapeHtml(back.text || '').replace(/\n/g, '<br>')) : `<div>${bodyText || '<br>'}</div>${sigHtml(startAccount)}${base.quoted || ''}`;
  let draftTimer = null;
  // every save of the draft on this Mac gets a number; an answer that comes back late for an older
  // save never replaces what you wrote since
  const bump = () => { const g = (localSaveGen.get(draft.draftId) || 0) + 1; localSaveGen.set(draft.draftId, g); return g; };
  // each draft is saved and removed under its own id, so one email's send never wipes another email's draft
  const saveLocal = p => { const gen = bump(); return api.call('saveComposeDraft', p).then(() => gen); };
  const saveDraft = () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      if (!dirty) return;
      try { saveLocal(payload()).catch(() => {}); } catch { /* payload not ready yet */ }
    }, 1200);
  };
  const clearDraft = () => { clearTimeout(draftTimer); bump(); if (liveDrafts.get(draft.draftId) === draft) liveDrafts.delete(draft.draftId); api.call('clearComposeDraft', draft.draftId).catch(() => {}); };
  // one door for every change: words, recipients, sender, files, priority, receipt, follow-up, tracking
  function changed() { dirty = true; saveDraft(); }
  liveDrafts.set(draft.draftId, draft);
  editor.addEventListener('input', () => { changed(); });

  const fromId = 'cf-' + Math.random().toString(36).slice(2, 8), subjectId = fromId + 's';
  const fromSel = h('select', { id: fromId, 'aria-label': 'From',
    onchange: e => {
      const old = S.accounts.find(a => a.id === draft.accountId);
      const [acctId, addr] = e.target.value.split('|');
      draft.accountId = acctId;
      draft.fromAddress = addr;
      const acc = S.accounts.find(a => a.id === draft.accountId);
      const sig = editor.querySelector('[data-sig]');
      const html = sigHtml(acc);
      if (sig) { if (html) sig.outerHTML = html; else sig.remove(); }
      else if (html && old) editor.firstChild.insertAdjacentHTML('afterend', html);
      changed(); // the saved draft follows the sender you picked at once
    }
  }, S.accounts.flatMap(a => [a.email, ...(a.aliases || [])].map(addr => h('option', { value: `${a.id}|${addr}`, selected: a.id === draft.accountId && addr === draft.fromAddress }, `${a.name} <${addr}>`))));
  if (back) dirty = true;

  const toRow = recipientField('To', draft.to, l => { draft.to = l; changed(); });
  const ccRow = recipientField('Cc', draft.cc, l => { draft.cc = l; changed(); });
  const bccRow = recipientField('Bcc', draft.bcc, l => { draft.bcc = l; changed(); });
  const subject = h('input', { id: subjectId, value: draft.subject, placeholder: 'Subject', oninput: e => { draft.subject = e.target.value; changed(); }, dir: 'auto' });
  const attBox = h('div', { class: 'c-atts' });
  const errBox = h('div', { class: 'err-text', role: 'alert', style: { padding: '0 20px' } });
  const sendBtn = h('button', { class: 'btn primary split-main', onclick: () => doSend() }, icon('send'), 'Send');
  const laterBtn = h('button', { class: 'btn primary split-more', title: 'Send later', onclick: () => laterMenu() }, icon('down'));

  function toggleBtn(key, label, title, ic) {
    const b = h('button', { class: 'btn small toggle' + (draft[key] ? ' on' : ''), title, 'aria-pressed': String(!!draft[key]), 'data-opt': key, onclick: () => {
      draft[key] = !draft[key]; changed();
      b.classList.toggle('on', draft[key]); b.setAttribute('aria-pressed', String(draft[key]));
    } }, icon(ic), label);
    return b;
  }

  function drawAtts() {
    const all = [...draft.forwardEml.map((a, i) => ({ ...a, kind: 'eml', i })), ...draft.forward.map((a, i) => ({ ...a, kind: 'fwd', i })), ...draft.attachments.map((a, i) => ({ ...a, kind: 'new', i }))];
    const listOf = { eml: draft.forwardEml, fwd: draft.forward, new: draft.attachments };
    fill(attBox, ...all.map(a => h('span', { class: 'rchip' + (a.kind === 'eml' ? ' eml' : ''), title: a.kind === 'eml' ? 'The whole email goes along as a file' : '' }, icon(a.kind === 'eml' ? 'attachMail' : 'clip'), h('span', null, `${a.filename}${a.size ? ' · ' + fmtSize(a.size) : ''}`),
      h('button', { title: 'Remove', onclick: () => { listOf[a.kind].splice(a.i, 1); drawAtts(); changed(); } }, icon('x')))));
  }
  drawAtts();

  async function addFiles() {
    const files = await api.pickFiles();
    draft.attachments.push(...files);
    drawAtts(); if (files.length) changed();
  }

  const fmt = (cmd, arg) => () => { editor.focus(); document.execCommand(cmd, false, arg); };
  // keep the caret where it was while a menu is open
  let savedRange = null;
  const keepCaret = () => { const sel = window.getSelection(); if (sel.rangeCount && editor.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange(); };
  const restoreCaret = () => { editor.focus(); if (savedRange) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(savedRange); } };
  const sizeMenu = anchor => {
    keepCaret();
    popover(anchor, [['Small', '2'], ['Normal', '3'], ['Large', '5'], ['Huge', '6']].map(([label, v]) => ({ label, run: () => { restoreCaret(); document.execCommand('fontSize', false, v); changed(); } })), { width: 150 });
  };
  const colorMenu = anchor => {
    keepCaret();
    const colors = ['#1f2328', '#6b7280', '#d93025', '#e8710a', '#f9ab00', '#188038', '#1a73e8', '#7c3aed', '#c2185b'];
    popover(anchor, [{ title: 'Text colour' }, { el: h('div', { class: 'swatches' }, colors.map(c => h('button', { class: 'swatch', title: c, style: { background: c }, onclick: () => { closePopover(); restoreCaret(); document.execCommand('foreColor', false, c); changed(); } }))) },
      { title: 'Highlight' }, { el: h('div', { class: 'swatches' }, ['#fff3a3', '#c7f0d1', '#cfe3ff', '#ffd6e0', 'transparent'].map(c => h('button', { class: 'swatch', title: c === 'transparent' ? 'No highlight' : c, style: { background: c, border: '1px solid var(--border)' }, onclick: () => { closePopover(); restoreCaret(); document.execCommand('hiliteColor', false, c); changed(); } }))) }], { width: 230 });
  };
  const EMOJI = '\u{1F600} \u{1F642} \u{1F60A} \u{1F602} \u{1F609} \u{1F60D} \u{1F914} \u{1F64F} \u{1F44D} \u{1F44F} \u{1F44B} \u{1F91D} \u{1F4AA} \u{1F525} \u{2728} \u{1F389} \u{2705} \u{274C} \u{26A0}\u{FE0F} \u{1F4CC} \u{1F4CE} \u{1F4C5} \u{23F0} \u{1F4DE} \u{1F4E7} \u{1F4B0} \u{1F4C8} \u{1F680} \u{2764}\u{FE0F} \u{1F339} \u{2615} \u{1F31F}'.split(' ');
  const emojiMenu = anchor => {
    keepCaret();
    popover(anchor, [{ el: h('div', { class: 'emoji-grid' }, EMOJI.map(e => h('button', { onclick: () => { closePopover(); restoreCaret(); document.execCommand('insertText', false, e); changed(); } }, e))) }], { width: 260 });
  };
  // pictures go into the message itself, and are sent inside it so every mail app shows them
  const insertPicture = file => new Promise(resolve => {
    if (!file || !/^image\//.test(file.type)) return resolve(false);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let url = reader.result;
        const max = 1400;
        if (img.width > max || file.size > 1.5e6) {
          const scale = Math.min(1, max / img.width);
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          url = c.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.85);
        }
        restoreCaret();
        document.execCommand('insertHTML', false, `<img src="${url}" alt="" style="max-width:100%;height:auto">`);
        changed();
        resolve(true);
      };
      img.onerror = () => resolve(false);
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
  const pickPicture = () => {
    keepCaret();
    const f = h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' } });
    f.onchange = async () => { for (const file of f.files) await insertPicture(file); f.remove(); };
    document.body.appendChild(f);
    f.click();
  };
  editor.addEventListener('paste', async e => {
    const files = [...(e.clipboardData && e.clipboardData.files || [])].filter(x => /^image\//.test(x.type));
    if (!files.length) return;
    e.preventDefault();
    keepCaret();
    for (const file of files) await insertPicture(file);
  });
  const ccRows = h('div', { class: showCc ? '' : 'hidden' }, ccRow, bccRow);
  const sheet = h('div', { class: 'sheet compose' },
    h('div', { class: 'sheet-head' },
      h('h2', null, opts.mode === 'reply' ? 'Reply' : opts.mode === 'replyAll' ? 'Reply all' : opts.mode === 'forward' || opts.mode === 'forwardAttachment' ? 'Forward' : 'New message'),
      h('button', { class: 'icon-btn', title: 'Bigger', onclick: () => sheet.classList.toggle('full') }, icon('expand')),
      h('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: () => close() }, icon('x'))),
    h('div', { class: 'c-field' }, h('label', { for: fromId }, 'From'), fromSel),
    (() => { const r = toRow; r.appendChild(h('button', { class: 'c-toggle', onclick: () => { showCc = !showCc; ccRows.classList.toggle('hidden', !showCc); } }, 'Cc Bcc')); return r; })(),
    ccRows,
    h('div', { class: 'c-field' }, h('label', { for: subjectId }, 'Subject'), subject),
    h('div', { class: 'fmt' },
      h('button', { class: 'icon-btn', title: 'Bold (⌘B)', onclick: fmt('bold') }, icon('bold')),
      h('button', { class: 'icon-btn', title: 'Italic (⌘I)', onclick: fmt('italic') }, icon('italic')),
      h('button', { class: 'icon-btn', title: 'Underline (⌘U)', onclick: fmt('underline') }, icon('underline')),
      h('button', { class: 'icon-btn', title: 'Text size', onclick: e => sizeMenu(e.currentTarget) }, icon('textSize')),
      h('button', { class: 'icon-btn', title: 'Text colour', onclick: e => colorMenu(e.currentTarget) }, icon('textColor')),
      h('span', { class: 'sep' }),
      h('button', { class: 'icon-btn', title: 'Bulleted list', onclick: fmt('insertUnorderedList') }, icon('list')),
      h('button', { class: 'icon-btn', title: 'Numbered list', onclick: fmt('insertOrderedList') }, icon('listOl')),
      h('button', { class: 'icon-btn', title: 'Quote', onclick: fmt('formatBlock', 'blockquote') }, icon('quote')),
      h('button', { class: 'icon-btn', title: 'Clear formatting', onclick: fmt('removeFormat') }, icon('eraser')),
      h('span', { class: 'sep' }),
      h('button', { class: 'icon-btn', title: 'Insert a picture', onclick: pickPicture }, icon('image')),
      h('button', { class: 'icon-btn', title: 'Emoji', onclick: e => emojiMenu(e.currentTarget) }, icon('smile')),
      h('button', { class: 'icon-btn', title: 'Link' }, icon('link')),
      h('button', { class: 'icon-btn', title: 'Attach files', onclick: addFiles }, icon('clip')),
      h('span', { class: 'sep' }),
      h('button', { class: 'icon-btn', title: 'Templates', onclick: e => templatesMenu(e.currentTarget) }, icon('template'))),
    editor,
    attBox,
    errBox,
    h('div', { class: 'sheet-foot' },
      h('div', { class: 'split' }, sendBtn, laterBtn),
      toggleBtn('important', 'Important', 'Mark as important: it shows with a red ! for the other person', 'important'),
      toggleBtn('readReceipt', 'Receipt', 'Ask for a read receipt: the other person\u2019s mail app asks them to tell you they read it', 'receipt'),
      S.settings.trackingUrl
        ? h('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: 'var(--muted)' }, title: 'Get notified when this email is opened' },
            h('input', { type: 'checkbox', checked: !!draft.trackOpens, onchange: e => { draft.trackOpens = e.target.checked; changed(); } }), 'Track opens')
        : null,
      h('select', { class: 'input', style: { width: 'auto', fontSize: '12px' }, title: 'Remind me if nobody replies', onchange: e => { draft.followUpDays = Number(e.target.value); changed(); } },
        // a restored draft shows the reminder it really has
        ...[...new Set([0, 2, 3, 7, Number(draft.followUpDays) || 0])].sort((a, b) => a - b).map(d => h('option', { value: d, selected: d === (Number(draft.followUpDays) || 0) },
          d === 0 ? 'No follow-up reminder' : d === 7 ? 'Remind me in a week if no reply' : `Remind me in ${d} day${d === 1 ? '' : 's'} if no reply`))),
      h('span', { class: 'kbd-hint', style: { color: 'var(--muted)' } }, h('kbd', null, '⌘'), ' ', h('kbd', null, '↩'), ' to send'),
      h('span', { class: 'grow' }),
      h('button', { class: 'icon-btn', title: 'Attach files', onclick: addFiles }, icon('clip')),
      h('button', { class: 'icon-btn', title: 'Discard', onclick: () => close(true) }, icon('trash')))
  );
  // prompt() isn't available in Electron, so links use a small popover
  const linkBtn = sheet.querySelector('[title="Link"]');
  linkBtn.onclick = () => {
    const sel = window.getSelection();
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    const input = h('input', { class: 'input', placeholder: 'https://', style: { margin: '6px', width: 'calc(100% - 12px)' } });
    popover(linkBtn, [{ title: 'Add a link' }, { el: input }], { width: 300 });
    input.focus();
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const url = input.value.trim();
      closePopover();
      if (!/^(https?:\/\/|mailto:)/i.test(url)) return;
      editor.focus();
      if (range) { sel.removeAllRanges(); sel.addRange(range); }
      document.execCommand(range && !range.collapsed ? 'createLink' : 'insertHTML', false, range && !range.collapsed ? url : `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`);
    });
  };

  const overlay = h('div', { class: 'overlay' }, sheet);
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });
  sheet.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doSend(); }
  });
  const onKey = e => {
    if (e.key !== 'Escape' || document.querySelector('.popover')) return;
    const all = document.querySelectorAll('.overlay');
    if (all[all.length - 1] === overlay) { e.stopPropagation(); close(); }
  };
  document.addEventListener('keydown', onKey, true);
  // drag and drop files
  let dropHint = null;
  sheet.addEventListener('dragover', e => { e.preventDefault(); if (!dropHint) { dropHint = h('div', { class: 'drop-hint' }, 'Drop files to attach'); sheet.style.position = 'relative'; sheet.appendChild(dropHint); } });
  sheet.addEventListener('dragleave', e => { if (!sheet.contains(e.relatedTarget) && dropHint) { dropHint.remove(); dropHint = null; } });
  sheet.addEventListener('drop', async e => {
    e.preventDefault();
    if (dropHint) { dropHint.remove(); dropHint = null; }
    for (const f of [...e.dataTransfer.files]) {
      const got = await api.dropFile(f);
      if (got) draft.attachments.push(got);
    }
    drawAtts(); changed();
  });

  document.body.appendChild(overlay);
  trap(true);
  setTimeout(() => {
    if (!draft.to.length) toRow.focusInput();
    else {
      editor.focus();
      // a draft with an empty body has no first line: put the caret in the editor itself
      const r = document.createRange(); r.setStart(editor.firstChild || editor, 0); r.collapse(true);
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    }
  }, 30);

  // a draft is worth keeping when anything in it is yours: words, a recipient, a subject or a file
  const hasContent = () => {
    const body = editor.cloneNode(true);
    body.querySelectorAll('[data-sig], blockquote').forEach(n => n.remove());
    return !!(body.innerText.trim() || draft.to.length || draft.cc.length || draft.bcc.length || draft.subject.trim() ||
      draft.attachments.length || draft.forward.length || draft.forwardEml.length);
  };

  async function close(discard = false) {
    if (sending || closing) return;
    draft.to = toRow.flush(); draft.cc = ccRow.flush(); draft.bcc = bccRow.flush();
    const keep = dirty && hasContent();
    if (discard && keep && !(await api.confirm('Discard this message?', 'What you wrote will be lost.', 'Discard'))) return;
    const shut = () => { closePopover(); document.removeEventListener('keydown', onKey, true); overlay.remove(); restoreFocus(); if (liveDrafts.get(draft.draftId) === draft) liveDrafts.delete(draft.draftId); };
    if (discard) { shut(); clearDraft(); return; }
    if (!keep) { shut(); return; }
    clearTimeout(draftTimer);
    closing = true;
    const p = payload();
    // save on this Mac and to the account's Drafts before the window goes, so a failure can't lose anything
    let gen = 0, localErr = null;
    try { gen = await saveLocal(p); } catch (e) { localErr = e; }
    const before = draft.serverDraftId;
    const toServer = () => api.call('saveServerDraft', p, before);
    if (localErr) {
      // nothing on this Mac: the window waits for the Drafts copy, and stays open if that fails too
      let id = null, serverErr = null;
      try { id = await toServer(); } catch (e) { serverErr = e; }
      closing = false;
      if (!id) {
        errBox.textContent = '';
        errBox.append(
          h('span', null, `This draft couldn't be saved${serverErr ? `: ${cleanErr(serverErr)}` : ''}. It's still here.`), ' ',
          h('button', { class: 'link-btn', onclick: () => close() }, 'Try again'), ' ',
          h('button', { class: 'link-btn', onclick: () => { navigator.clipboard.writeText([draft.subject, editor.innerText].filter(Boolean).join('\n\n')).then(() => toast('Copied the message')); } }, 'Copy text'));
        toast('This draft couldn\'t be saved, so the message is still open.', { error: true });
        return;
      }
      shut();
      draft.serverDraftId = id;
      toast('Draft saved to Drafts.');
      return;
    }
    // safe on this Mac: the window goes now, and the Drafts copy follows
    closing = false;
    shut();
    try {
      const id = await toServer();
      if (!id) { toast('Draft kept on this Mac. This account has no Drafts folder to save it to.'); return; }
      draft.serverDraftId = id;
      const carried = before && p.forwardAttachments.some(f => f.fromMessage === before);
      // a window opened again on this draft takes the new Drafts copy; this older save never overwrites newer words
      const live = liveDrafts.get(draft.draftId);
      if (live) live.serverDraftId = id;
      else if (gen === localSaveGen.get(draft.draftId)) await (carried ? api.call('clearComposeDraft', draft.draftId) : saveLocal({ ...p, serverDraftId: id })).catch(() => {});
      toast('Draft saved to Drafts.');
    } catch (err) {
      toast(`Draft kept on this Mac. It couldn't be saved to Drafts: ${cleanErr(err)}`, { error: true });
    }
  }

  function payload() {
    return {
      draftId: draft.draftId, accountId: draft.accountId, fromAddress: draft.fromAddress, followUpDays: draft.followUpDays || 0, serverDraftId: draft.serverDraftId, trackOpens: !!draft.trackOpens,
      to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject,
      html: `<div dir="auto" style="font-family:-apple-system,'Segoe UI',sans-serif;font-size:14px">${editor.innerHTML}</div>`,
      text: editor.innerText, bodyHtml: editor.innerHTML,
      inReplyTo: draft.inReplyTo, references: draft.references, replyToId: draft.replyToId,
      attachments: draft.attachments.map(a => ({ path: a.path, filename: a.filename, size: a.size })),
      forwardAttachments: draft.forward.map(a => ({ fromMessage: a.from, index: a.index, filename: a.filename })),
      forwardMessages: draft.forwardEml.map(a => ({ id: a.id, filename: a.filename })),
      important: !!draft.important, readReceipt: !!draft.readReceipt
    };
  }

  /** Checks before anything goes out. Returns false when the person wants to fix something. */
  async function ready() {
    draft.to = toRow.flush(); draft.cc = ccRow.flush(); draft.bcc = bccRow.flush();
    const bad = [...draft.to, ...draft.cc, ...draft.bcc].filter(a => !isEmail(a.address));
    if (bad.length) { errBox.textContent = `Check these addresses: ${bad.map(a => a.address).join(', ')}`; return false; }
    if (!draft.to.length && !draft.cc.length && !draft.bcc.length) { errBox.textContent = 'Add at least one recipient.'; toRow.focusInput(); return false; }
    if (!draft.subject.trim() && !(await api.confirm('Send without a subject?', '', 'Send'))) return false;
    const wordsAttach = /\b(attach(ed|ment|ing)?|enclosed)\b|مرفق|مرفقات/i.test(editor.innerText.split(/On .* wrote:|---------- Forwarded/)[0]);
    if (wordsAttach && !draft.attachments.length && !draft.forward.length && !draft.forwardEml.length && !(await api.confirm('Send without an attachment?', 'Your message mentions an attachment, but nothing is attached.', 'Send anyway'))) return false;
    errBox.textContent = '';
    return true;
  }

  const recipientText = () => {
    const first = draft.to[0] || draft.cc[0] || draft.bcc[0];
    return `${displayName(first)}${draft.to.length + draft.cc.length + draft.bcc.length > 1 ? ' and others' : ''}`;
  };
  const hide = () => { closePopover(); document.removeEventListener('keydown', onKey, true); overlay.style.display = 'none'; trap(false); };
  const show = () => { overlay.style.display = ''; trap(true); document.addEventListener('keydown', onKey, true); sending = false; sendBtn.disabled = false; fill(sendBtn, icon('send'), 'Send'); };

  async function doSend() {
    // locked before the checks and their questions, so a second click or ⌘↩ can't start a second send
    if (sending || closing) return;
    sending = true;
    if (!(await ready())) { sending = false; return; }
    const wait = Number(S.settings.undoSeconds ?? 10);
    if (wait > 0) {
      // Undo send: hold the message for a few seconds before it leaves. It is saved first, so quitting
      // Barid during the wait keeps it as a draft
      clearTimeout(draftTimer);
      saveLocal(payload()).catch(() => {});
      hide();
      let left = wait;
      const t = toast(`Sending in ${left}s…`, { action: 'Undo', spoken: `Sending in ${left} seconds`, ms: (wait + 1) * 1000, onAction: () => { clearInterval(tick); show(); editor.focus(); } });
      const tick = setInterval(() => {
        left -= 1;
        if (left > 0) { t.setText(`Sending in ${left}s…`); return; }
        clearInterval(tick); t.close();
        reallySend(true);
      }, 1000);
      return;
    }
    reallySend(false);
  }

  async function reallySend(hidden) {
    if (!hidden) { sendBtn.disabled = true; fill(sendBtn, h('span', { class: 'spinner' }), 'Sending…'); }
    try {
      const p = payload();
      const res = await api.call('send', p) || {};
      if (draft.serverDraftId) api.call('deleteForever', [draft.serverDraftId]).catch(() => {});
      clearDraft();
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      restoreFocus();
      const refused = res.rejected || [];
      if (refused.length) {
        // some servers take the email for most people and refuse a few: say who, and offer to try just them again
        // each refused person is tried again in the field they were in, so a Bcc stays hidden
        const pick = list => list.filter(a => refused.includes(String(a.address).toLowerCase()));
        toast(`Sent, but ${refused.join(', ')} ${refused.length === 1 ? 'was' : 'were'} refused by the mail server.`, {
          error: true, action: 'Try them again', ms: 15000,
          onAction: () => api.call('send', { ...p, to: pick(p.to), cc: pick(p.cc), bcc: pick(p.bcc), noLearn: true })
            .then(r => toast(r && r.rejected && r.rejected.length ? `Still refused: ${r.rejected.join(', ')}` : 'Sent to them too.', { error: !!(r && r.rejected && r.rejected.length) }))
            .catch(e => toast(cleanErr(e), { error: true }))
        });
      } else toast(`Sent to ${recipientText()}`);
    } catch (err) {
      const msg = cleanErr(err);
      // only a missing connection waits for later; a server that refused the email says so now
      if (!navigator.onLine || (!(Number(err && err.responseCode) >= 400) && /offline|internet|did not answer|find that mail server|network/i.test(msg))) {
        try {
          await api.call('queueSend', payload());
          clearDraft();
          document.removeEventListener('keydown', onKey, true);
          overlay.remove(); restoreFocus();
          toast('You are offline. Barid will send this as soon as you are back.');
          return;
        } catch { /* fall through to the error below */ }
      }
      show();
      errBox.textContent = msg;
      if (hidden) toast('Your message was not sent. It\'s open again so you can try once more.', { error: true });
    }
  }

  function laterMenu() {
    const at = (days, hour) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.getTime(); };
    const now = new Date();
    const nextMonday = (() => { const d = new Date(); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); d.setHours(8, 0, 0, 0); return d.getTime(); })();
    const options = [];
    if (now.getHours() < 17) options.push({ label: 'This evening', hint: '6:00 PM', when: at(0, 18) });
    options.push({ label: 'Tomorrow morning', hint: fmtDate(at(1, 8), true), when: at(1, 8) });
    options.push({ label: 'Tomorrow afternoon', hint: fmtDate(at(1, 13), true), when: at(1, 13) });
    options.push({ label: 'Monday morning', hint: fmtDate(nextMonday, true), when: nextMonday });
    const pick = h('input', { type: 'datetime-local', min: new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16) });
    const go = h('button', { class: 'btn primary', style: { margin: '0 10px 8px', width: 'calc(100% - 20px)', justifyContent: 'center' }, onclick: () => { if (pick.value) { closePopover(); schedule(new Date(pick.value).getTime()); } } }, 'Schedule');
    popover(laterBtn, [{ title: 'Send later' }, ...options.map(o => ({ label: o.label, hint: o.hint, icon: 'clock', run: () => schedule(o.when) })), '-', { title: 'Pick a date and time' }, { el: pick }, { el: go }], { width: 340 });
  }

  async function schedule(when) {
    if (sending || closing) return;
    if (when < Date.now() + 30e3) { errBox.textContent = 'Pick a time in the future.'; return; }
    sending = true;
    if (!(await ready())) { sending = false; return; }
    try {
      const res = await api.call('scheduleSend', payload(), when);
      if (!S.settings.triedSendLater) api.call('setSettings', { triedSendLater: true }).catch(() => {});
      clearDraft();
      document.removeEventListener('keydown', onKey, true);
      overlay.remove(); restoreFocus();
      toast(`Scheduled for ${fmtDate(res.at, true)}`, { action: 'Undo', ms: 8000, onAction: async () => { const d = await api.call('cancelScheduled', res.id); if (d) openCompose({ mode: 'new', restore: d, accountId: d.accountId }); } });
    } catch (err) {
      sending = false;
      errBox.textContent = cleanErr(err);
    }
  }

  function templatesMenu(anchor) {
    const list = S.settings.templates || [];
    const insert = html => {
      editor.focus();
      const sel = window.getSelection();
      if (!sel.rangeCount || !editor.contains(sel.anchorNode)) { const r = document.createRange(); r.setStart(editor.firstChild || editor, 0); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
      document.execCommand('insertHTML', false, html);
      changed();
    };
    const saveCurrent = async () => {
      const body = editor.cloneNode(true);
      body.querySelectorAll('[data-sig], blockquote').forEach(n => n.remove());
      const html = body.innerHTML.split(/<div>On .* wrote:<\/div>|---------- Forwarded/)[0].trim();
      if (!body.innerText.trim()) { toast('Write something first, then save it as a template.'); return; }
      const name = (draft.subject || body.innerText.trim().split('\n')[0]).slice(0, 40);
      await api.call('setSettings', { templates: [...list, { id: 't' + Date.now(), name, html }] });
      toast(`Saved “${name}” as a template. Rename it in Settings › Writing.`);
    };
    popover(anchor, [
      { title: 'Templates' },
      ...(list.length ? list.map(t => ({ label: t.name, icon: 'template', run: () => insert(t.html) })) : [{ el: h('div', { class: 'hint', style: { padding: '4px 10px 8px', color: 'var(--muted)' } }, 'No templates yet.') }]),
      '-',
      { label: 'Save this message as a template', icon: 'plus', run: saveCurrent }
    ], { width: 300 });
  }
}
