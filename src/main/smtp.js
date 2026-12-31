'use strict';

const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');

function transportFor(cfg, auth) {
  const smtpAuth = auth.accessToken
    ? { type: 'OAuth2', user: auth.user, accessToken: auth.accessToken }
    : { user: auth.user, pass: auth.pass };
  return nodemailer.createTransport({
    host: cfg.smtp.host,
    port: Number(cfg.smtp.port) || 465,
    secure: cfg.smtp.secure !== false,
    requireTLS: cfg.smtp.secure === false && !cfg.smtp.allowPlain,
    auth: smtpAuth,
    tls: cfg.smtp.allowSelfSigned ? { rejectUnauthorized: false } : undefined,
    connectionTimeout: 30000
  });
}

/**
 * Pictures pasted into a message (and signature logos) are data: URLs in the editor.
 * Most mail apps hide data: pictures, so they travel inside the email as cid: attachments instead.
 */
function inlineDataUrls(mail) {
  if (!mail.html || !/src\s*=\s*["']data:image\//i.test(mail.html)) return mail;
  const attachments = [...(mail.attachments || [])];
  let n = 0;
  const html = mail.html.replace(/(src\s*=\s*["'])data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)(["'])/gi, (all, pre, type, data, post) => {
    const cid = `pic${++n}.${Date.now().toString(36)}@barid`;
    const ext = (type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*/, '');
    attachments.push({ filename: `picture-${n}.${ext}`, content: Buffer.from(data.replace(/\s+/g, ''), 'base64'), contentType: type, cid, contentDisposition: 'inline' });
    return `${pre}cid:${cid}${post}`;
  });
  return { ...mail, html, attachments };
}

/** Build the RFC 822 message once, so the same bytes are sent and saved to Sent. */
async function buildRaw(input) {
  const mail = inlineDataUrls(input);
  const { keepBcc, ...rest } = mail;
  const node = new MailComposer(rest).compile();
  if (keepBcc) node.keepBcc = true;
  return new Promise((resolve, reject) => node.build((err, msg) => err ? reject(err) : resolve(msg)));
}

/**
 * @param cfg account config  @param auth {user, pass|accessToken}
 * @param draft { from:{name,address}, to, cc, bcc (arrays of {name,address}), subject, html, text, inReplyTo, references, attachments:[{filename,path|content,contentType}] }
 */
async function send(cfg, auth, draft) {
  const mail = {
    from: draft.from,
    to: draft.to, cc: draft.cc, bcc: draft.bcc,
    subject: draft.subject || '',
    text: draft.text,
    html: draft.html,
    inReplyTo: draft.inReplyTo || undefined,
    references: draft.references && draft.references.length ? draft.references : undefined,
    attachments: draft.attachments || [],
    icalEvent: draft.icalEvent || undefined,
    headers: { 'X-Mailer': 'Barid', ...(draft.headers || {}) },
  };
  const raw = await buildRaw(mail);
  const transport = transportFor(cfg, auth);
  try {
    const envelope = {
      from: draft.from.address,
      to: [...(draft.to || []), ...(draft.cc || []), ...(draft.bcc || [])].map(a => a.address)
    };
    const info = await transport.sendMail({ envelope, raw });
    return { raw, info };
  } finally {
    transport.close();
  }
}

async function verify(cfg, auth) {
  const t = transportFor(cfg, auth);
  try { await t.verify(); } finally { t.close(); }
}

module.exports = { send, verify, buildRaw, inlineDataUrls };
