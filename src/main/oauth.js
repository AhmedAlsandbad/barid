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

/** The page the browser shows after sign-in. Barid comes to the front by itself; the button is a fallback. */
function returnPage(ok) {
  const title = ok ? 'You are signed in' : 'Sign-in was cancelled';
  const text = ok ? 'Barid is open again and stays signed in. You can close this tab.' : 'Nothing was changed. You can close this tab and try again in Barid.';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Barid \u00b7 ${title}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f5f6f8; color: #1d1f23; }
  @media (prefers-color-scheme: dark) { body { background: #17181b; color: #e9eaee; } .card { background: #222327; } p { color: #a7a9b0; } }
  .card { background: #fff; border-radius: 16px; padding: 40px 44px; text-align: center; max-width: 380px; box-shadow: 0 10px 40px rgba(0,0,0,.08); }
  .mark { width: 56px; height: 56px; border-radius: 50%; margin: 0 auto 18px; display: grid; place-items: center; font-size: 28px; color: #fff; background: ${ok ? '#22a565' : '#8a8d95'}; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { margin: 0 0 22px; color: #5d6068; }
  a.btn { display: inline-block; padding: 9px 22px; border-radius: 9px; background: #2f6fed; color: #fff; text-decoration: none; font-weight: 600; }
</style></head><body><div class="card"><div class="mark">${ok ? '\u2713' : '\u00d7'}</div><h1>${title}</h1><p>${text}</p><a class="btn" href="barid://signed-in">Open Barid</a></div></body></html>`;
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
async function signIn(provider, { clientId, clientSecret, loginHint }, openExternal, timeoutMs = 5 * 60 * 1000, onReturn = null, control = null) {
  const ep = ENDPOINTS[provider];
  if (!ep) throw new Error(`Unknown provider ${provider}`);
  if (!clientId) throw new Error('Sign-in is not set up in this build yet. Add an app ID in Settings → Sign-in apps, or update Barid.');

  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const stateRand = b64url(crypto.randomBytes(16));
  let state = stateRand;

  const server = http.createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  // Microsoft's registered redirect is exactly http://localhost (any port, no path);
  // personal accounts reject /callback, so Microsoft returns to the root.
  const localRedirect = provider === 'microsoft'
    ? `http://localhost:${server.address().port}`
    : `http://127.0.0.1:${server.address().port}/callback`;
  // Yahoo only accepts https redirect URIs, so its code bounces off the
  // tracking worker back to this loopback listener (port rides in state).
  const redirectUri = provider === 'yahoo' ? 'https://barid-tracking.ahmedalsandbad905.workers.dev/oauth/yahoo' : localRedirect;
  if (provider === 'yahoo') state = `${server.address().port}.${stateRand}`;

  const codePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Sign-in timed out. Try again.')), timeoutMs);
    // the person can give up (closed the tab, picked the wrong account) without waiting for the timeout
    if (control) control.cancel = () => { clearTimeout(timer); reject(new Error('Sign-in was cancelled.')); };
    server.on('request', (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/callback' && !(provider === 'microsoft' && u.pathname === '/')) { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get('state') === state && !!u.searchParams.get('code');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(returnPage(ok));
      clearTimeout(timer);
      // bring Barid back to the front, so the person lands in the app, not on a browser tab
      if (onReturn) { try { onReturn(!!ok); } catch { /* ignore */ } }
      if (ok) resolve(u.searchParams.get('code'));
      else reject(new Error(u.searchParams.get('error_description') || u.searchParams.get('error') || 'Sign-in was cancelled.'));
    });
  });

  // the browser can answer before openExternal returns: don't let an early cancel go unhandled
  codePromise.catch(() => {});

  const auth = new URL(ep.authorize);
  auth.search = new URLSearchParams({
    client_id: clientId, response_type: 'code', redirect_uri: redirectUri, scope: ep.scope, state,
    code_challenge: challenge, code_challenge_method: 'S256', ...(loginHint ? { login_hint: loginHint } : {}), ...ep.extra
  }).toString();
  // "Open the page again" for a browser tab that was closed or never came up
  if (control) control.reopen = () => openExternal(auth.toString());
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

module.exports = { signIn, refresh, returnPage, ENDPOINTS, decodeJwtPayload, BUILTIN_CLIENTS, resolveClient };
