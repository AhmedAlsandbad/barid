'use strict';

// Known providers. `auth` lists the sign-in methods that work for each one today.
// Gmail and iCloud need an app password for IMAP; Outlook.com/Microsoft 365 need OAuth.
const PROVIDERS = {
  gmail: {
    name: 'Gmail',
    domains: ['gmail.com', 'googlemail.com'],
    imap: { host: 'imap.gmail.com', port: 993, secure: true },
    smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
    auth: ['oauth-google', 'password'],
    appPasswordUrl: 'https://myaccount.google.com/apppasswords',
    sentIsAutomatic: true,
    help: 'Use a Google app password (needs 2-Step Verification), or Sign in with Google.'
  },
  outlook: {
    name: 'Outlook.com',
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'outlook.sa', 'hotmail.co.uk'],
    imap: { host: 'outlook.office365.com', port: 993, secure: true },
    smtp: { host: 'smtp-mail.outlook.com', port: 587, secure: false },
    auth: ['oauth-microsoft'],
    sentIsAutomatic: true,
    help: 'Microsoft only allows Sign in with Microsoft for these accounts.'
  },
  office365: {
    name: 'Microsoft 365 (work)',
    domains: [],
    imap: { host: 'outlook.office365.com', port: 993, secure: true },
    smtp: { host: 'smtp.office365.com', port: 587, secure: false },
    auth: ['oauth-microsoft'],
    sentIsAutomatic: true,
    help: 'Work accounts sign in with Microsoft. Your company admin may need to allow Barid.'
  },
  icloud: {
    name: 'iCloud Mail',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    imap: { host: 'imap.mail.me.com', port: 993, secure: true },
    smtp: { host: 'smtp.mail.me.com', port: 587, secure: false },
    auth: ['password'],
    appPasswordUrl: 'https://account.apple.com/account/manage',
    sentIsAutomatic: false,
    help: 'Use an app-specific password from your Apple Account page.'
  },
  yahoo: {
    name: 'Yahoo Mail',
    domains: ['yahoo.com', 'ymail.com', 'rocketmail.com'],
    imap: { host: 'imap.mail.yahoo.com', port: 993, secure: true },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true },
    auth: ['oauth-yahoo', 'password'],
    appPasswordUrl: 'https://login.yahoo.com/account/security',
    sentIsAutomatic: true,
    help: 'Sign in with Yahoo in your browser, or use an app password if your account offers one.'
  },
  zoho: {
    name: 'Zoho Mail',
    domains: ['zoho.com', 'zohomail.com'],
    imap: { host: 'imap.zoho.com', port: 993, secure: true },
    smtp: { host: 'smtp.zoho.com', port: 465, secure: true },
    auth: ['password'],
    sentIsAutomatic: false,
    help: 'Turn on IMAP access in Zoho settings first.'
  }
};

function domainOf(email) {
  const at = String(email || '').lastIndexOf('@');
  return at === -1 ? '' : String(email).slice(at + 1).trim().toLowerCase();
}

/** Guess a provider from an email address. Returns { key, ...preset } or null for custom domains. */
function detectProvider(email) {
  const domain = domainOf(email);
  if (!domain) return null;
  for (const [key, p] of Object.entries(PROVIDERS)) {
    if (p.domains.includes(domain)) return { key, ...p };
  }
  return null;
}

/** A best guess for a custom domain: imap.<domain> / smtp.<domain>. */
function guessCustom(email) {
  const domain = domainOf(email);
  return {
    key: 'custom',
    name: domain || 'Other',
    imap: { host: domain ? `imap.${domain}` : '', port: 993, secure: true },
    smtp: { host: domain ? `smtp.${domain}` : '', port: 465, secure: true },
    auth: ['password'],
    sentIsAutomatic: false,
    help: 'Check your provider for IMAP/SMTP server names.'
  };
}

module.exports = { PROVIDERS, detectProvider, guessCustom, domainOf };
