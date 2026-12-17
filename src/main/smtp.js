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

/** Build the RFC 822 message once, so the same bytes are sent and saved to Sent. */
async function buildRaw(mail) {
  const composer = new MailComposer(mail);
  return new Promise((resolve, reject) => composer.compile().build((err, msg) => err ? reject(err) : resolve(msg)));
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
    headers: { 'X-Mailer': 'Barid', ...(draft.headers || {}) }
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

module.exports = { send, verify, buildRaw };
