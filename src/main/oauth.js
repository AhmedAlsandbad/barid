'use strict';

const http = require('http');
const crypto = require('crypto');
const { googleClientSecret, yahooClientSecret } = require('./oauth-secret');

const ENDPOINTS = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'https://mail.google.com/ openid email profile',
    extra: { access_type: 'offline', prompt: 'consent' }
  },
  yahoo: {
    authorize: 'https://api.login.yahoo.com/oauth2/request_auth',
    token: 'https://api.login.yahoo.com/oauth2/get_token',
    scope: 'openid email profile mail-w',
    extra: {}
  },
  microsoft: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email profile',
    extra: { prompt: 'select_account' }
  }
};

// Barid's own OAuth app registrations, shipped with the app so sign-in is one click
// (like Mailbird) instead of asking every person to register an app themselves.
// Fill these in once Barid is registered with Microsoft (Entra > App registrations,
// public client, redirect http://localhost) and Google (Cloud Console > Desktop app).
// A client ID is not a secret: it is embedded in every copy of the app by design.
// Until a built-in ID is set, Settings > Sign-in apps lets a person use their own.
const BUILTIN_CLIENTS = {
  google: { clientId: '828870984191-0ftehc67ohoca0set9crlhm7b2o8v1oa.apps.googleusercontent.com', clientSecret: googleClientSecret || '' },
  yahoo: {
    authorize: 'https://api.login.yahoo.com/oauth2/request_auth',
    token: 'https://api.login.yahoo.com/oauth2/get_token',
    scope: 'openid email profile mail-w',
    extra: {}
  },
  yahoo: { clientId: 'dj0yJmk9RnhwZ2M4RGN4dVEzJmQ9WVdrOWNHbFFRelF5VkdJbWNHbzlNQT09JnM9Y29uc3VtZXJzZWNyZXQmc3Y9MCZ4PWJk', clientSecret: yahooClientSecret || '' },
  microsoft: { clientId: '5ea58d55-7065-494c-8010-4ebabd59c433' }
};

/** The client to sign in with: the person's own (Settings) wins, else Barid's built-in one. */
function resolveClient(provider, own) {
  const built = BUILTIN_CLIENTS[provider] || {};
  const o = own || {};
  return {
    clientId: (o.clientId || '').trim() || built.clientId || '',
    clientSecret: (o.clientSecret || '').trim() || built.clientSecret || ''
  };
}

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function decodeJwtPayload(token) {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64').toString('utf8')); } catch { return {}; }
}

async function postForm(url, params, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(params).toString()
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error_description || json.error || `Sign-in failed (${res.status})`);
  return json;
}

/**
 * Browser sign-in with PKCE and a loopback redirect (RFC 8252). Opens the system browser.
 * @returns {Promise<{accessToken, refreshToken, expiresAt, email}>}
 */
async function signIn(provider, { clientId, clientSecret, loginHint }, openExternal, timeoutMs = 5 * 60 * 1000) {
  const ep = ENDPOINTS[provider];
  if (!ep) throw new Error(`Unknown provider ${provider}`);
  if (!clientId) throw new Error('Sign-in is not set up in this build yet. Add an app ID in Settings → Sign-in apps, or update Barid.');

  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const stateRand = b64url(crypto.randomBytes(16));
  let state = stateRand;

  const server = http.createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const localRedirect = `http://${provider === 'microsoft' ? 'localhost' : '127.0.0.1'}:${server.address().port}/callback`;
  // Yahoo only accepts https redirect URIs, so its code bounces off the
  // tracking worker back to this loopback listener (port rides in state).
  const redirectUri = provider === 'yahoo' ? 'https://barid-tracking.ahmedalsandbad905.workers.dev/oauth/yahoo' : localRedirect;
  if (provider === 'yahoo') state = `${server.address().port}.${stateRand}`;

  const codePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Sign-in timed out.')), timeoutMs);
    server.on('request', (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset=utf-8><body style="font:16px -apple-system;padding:48px;text-align:center">${ok ? 'Signed in. You can close this tab and go back to Barid.' : 'Sign-in was cancelled.'}</body>`);
      clearTimeout(timer);
      if (ok) resolve(u.searchParams.get('code'));
      else reject(new Error(u.searchParams.get('error_description') || u.searchParams.get('error') || 'Sign-in was cancelled.'));
    });
  });

  const auth = new URL(ep.authorize);
  auth.search = new URLSearchParams({
    client_id: clientId, response_type: 'code', redirect_uri: redirectUri, scope: ep.scope, state,
    code_challenge: challenge, code_challenge_method: 'S256', ...(loginHint ? { login_hint: loginHint } : {}), ...ep.extra
  }).toString();
  await openExternal(auth.toString());

  try {
    const code = await codePromise;
    const params = { client_id: clientId, grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier };
    const headers = {};
    if (provider === 'yahoo' && clientSecret) headers.authorization = 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    else if (clientSecret) params.client_secret = clientSecret;
    const tok = await postForm(ep.token, params, headers);
    const claims = decodeJwtPayload(tok.id_token);
    return {
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token,
      expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
      email: claims.email || claims.preferred_username || ''
    };
  } finally {
    server.close();
  }
}

async function refresh(provider, { clientId, clientSecret }, token) {
  const ep = ENDPOINTS[provider];
  const params = { client_id: clientId, grant_type: 'refresh_token', refresh_token: token.refreshToken };
  if (provider === 'microsoft') params.scope = ep.scope;
  const headers = {};
  if (provider === 'yahoo' && clientSecret) headers.authorization = 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  else if (clientSecret) params.client_secret = clientSecret;
  const tok = await postForm(ep.token, params, headers);
  return {
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token || token.refreshToken,
    expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
    email: token.email
  };
}

module.exports = { signIn, refresh, ENDPOINTS, decodeJwtPayload, BUILTIN_CLIENTS, resolveClient };
