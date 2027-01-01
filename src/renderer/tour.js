// A short first-run tour: a few spotlights on what makes Barid different.
import { h, icon } from './util.js';

const STEPS = [
  { at: '.nav', title: 'All your inboxes in one place', text: 'Every account lands in one Inbox. Open an account below to see its own folders.', side: 'right' },
  { at: '#list', title: 'Clear mail fast', text: 'Point at an email to archive, star or snooze it. On a trackpad, swipe left with two fingers to archive.', side: 'right',
    // you learn it by doing it: the step moves on by itself once you have
    try: { hint: 'Try it: press J to open the next email', check: st => { const id = document.querySelector('#list .row.sel')?.dataset.id || ''; if (st.start === undefined) st.start = id; return id !== st.start; } } },
  { at: '.compose-btn', title: 'Write, schedule, undo', text: 'Press C to write. Send later from the arrow next to Send, and you get a few seconds to undo.', side: 'right',
    try: { hint: 'Try it: press C, then Esc to put it away', check: st => { const open = !!document.querySelector('.compose'); if (open) st.seen = true; return st.seen && !open; } } },
  { at: '.list-head [title*="beside your mail"]', title: 'Your calendar, beside your mail', text: 'Check your day while you read. Pick Google or Outlook in Settings, Apps.', side: 'left' },
  { at: '.nav-item.app-item, .nav h6:last-of-type', title: 'Chats next to your email', text: 'WhatsApp and other chat apps open right here, each signed in on its own.', side: 'right' },
  { at: '[title^="Settings"]', title: 'Make it yours', text: 'Themes, your own colour, a background, fonts and mail rules are all in Settings.', side: 'right' }
];

let el = null;
let tryTimer = 0;

export function endTour() {
  clearInterval(tryTimer);
  if (!el) return;
  el.remove();
  document.querySelectorAll('.tour-target').forEach(t => t.classList.remove('tour-target'));
  el = null;
}

/** Show the tour; onDone runs when it's finished or skipped. */
export function startTour(onDone) {
  endTour();
  const steps = STEPS.filter(s => document.querySelector(s.at));
  if (!steps.length) return;
  let i = 0;
  el = h('div', { class: 'tour', role: 'dialog' });
  document.body.appendChild(el);
  const finish = () => { endTour(); onDone && onDone(); };
  const show = () => {
    const s = steps[i];
    document.querySelectorAll('.tour-target').forEach(t => t.classList.remove('tour-target'));
    const target = document.querySelector(s.at);
    if (!target) { i++; return i < steps.length ? show() : finish(); }
    target.classList.add('tour-target');
    clearInterval(tryTimer);
    const tryBox = s.try ? h('div', { class: 'tour-try', role: 'status' }, icon('sparkle'), h('span', null, s.try.hint)) : null;
    if (s.try) {
      const st = {}, at = i;
      s.try.check(st);
      tryTimer = setInterval(() => {
        if (!el || i !== at) { clearInterval(tryTimer); return; }
        if (!s.try.check(st)) return;
        clearInterval(tryTimer);
        tryBox.classList.add('done');
        tryBox.replaceChildren(icon('check'), h('span', null, 'Nice, that\u2019s it.'));
        setTimeout(() => { if (el && i === at) { i++; i < steps.length ? show() : finish(); } }, 900);
      }, 250);
    }
    el.replaceChildren(
      h('div', { class: 'tour-step' }, `${i + 1} of ${steps.length}`),
      h('b', null, s.title),
      h('p', null, s.text),
      tryBox,
      h('div', { class: 'tour-foot' },
        h('button', { class: 'link-btn', onclick: finish }, 'Skip tour'),
        h('span', { class: 'grow' }),
        i ? h('button', { class: 'btn small', onclick: () => { i--; show(); } }, 'Back') : null,
        h('button', { class: 'btn small primary', onclick: () => { i++; i < steps.length ? show() : finish(); } }, i === steps.length - 1 ? 'Done' : 'Next', i === steps.length - 1 ? icon('check') : null)));
    const r = target.getBoundingClientRect();
    const w = 300;
    const clampX = x => Math.max(12, Math.min(window.innerWidth - w - 12, x));
    let left = s.side === 'left' ? r.left - w - 14 : r.right + 14;
    let top = Math.max(12, Math.min(window.innerHeight - 190, r.top + Math.min(r.height, 120) / 2 - 40));
    // no room beside it: put the card underneath
    if (left < 12 || left + w > window.innerWidth - 12) { left = clampX(r.left + r.width / 2 - w / 2); top = Math.min(window.innerHeight - 190, r.bottom + 12); }
    Object.assign(el.style, { left: left + 'px', top: top + 'px', width: w + 'px' });
    el.classList.toggle('from-left', s.side === 'left');
  };
  show();
}
