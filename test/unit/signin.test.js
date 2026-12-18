'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const oauth = require('../../src/main/oauth');
const { MailService } = require('../../src/main/service');

const jwt = claims => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;

test('browser sign-in brings Barid back and keeps a refresh token', async t => {
  const realFetch = global.fetch;
  t.after(() => { global.fetch = realFetch; });
  global.fetch = async (url, opts) => {
    if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, opts);
    assert.strictEqual(String(url), oauth.ENDPOINTS.google.token);
    assert.match(String(opts.body), /grant_type=authorization_code/);
    return new Response(JSON.stringify({ access_token: 'A1', refresh_token: 'R1', expires_in: 3600, id_token: jwt({ email: 'me@gmail.com' }) }), { status: 200 });
  };
  let returned = null;
  let page = '';
  const openBrowser = async authUrl => {
    const u = new URL(authUrl);
    assert.strictEqual(u.searchParams.get('access_type'), 'offline', 'asks Google for a lasting sign-in');
    const back = new URL(u.searchParams.get('redirect_uri'));
    back.searchParams.set('state', u.searchParams.get('state'));
    back.searchParams.set('code', 'C1');
    page = await (await realFetch(back)).text();
  };
  const token = await oauth.signIn('google', { clientId: 'id', clientSecret: 's' }, openBrowser, 5000, ok => { returned = ok; });
  assert.strictEqual(returned, true, 'Barid was asked to come to the front');
  assert.strictEqual(token.refreshToken, 'R1');
  assert.strictEqual(token.email, 'me@gmail.com');
  assert.match(page, /You are signed in/);
  assert.match(page, /barid:\/\/signed-in/);
});

test('a cancelled sign-in still brings Barid back and says so', async () => {
  let returned = null;
  const openBrowser = async authUrl => {
    const u = new URL(authUrl);
    const back = new URL(u.searchParams.get('redirect_uri'));
    back.searchParams.set('state', u.searchParams.get('state'));
    back.searchParams.set('error', 'access_denied');
    await fetch(back);
  };
  await assert.rejects(oauth.signIn('microsoft', { clientId: 'id' }, openBrowser, 5000, ok => { returned = ok; }), /access_denied/);
  assert.strictEqual(returned, false);
});

test('connections asking for a new token at once share one refresh', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-refresh-'));
  const svc = new MailService({ dataDir, crypto: { encrypt: s => s, decrypt: s => s } });
  t.after(async () => { await svc.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const realRefresh = oauth.refresh;
  t.after(() => { oauth.refresh = realRefresh; });
  let calls = 0;
  oauth.refresh = async (_p, _app, tok) => {
    calls++;
    await new Promise(r => setTimeout(r, 50));
    return { accessToken: 'NEW', refreshToken: tok.refreshToken + '+', expiresAt: Date.now() + 3600e3 };
  };
  const cfg = { id: 'a1', email: 'me@outlook.com' };
  svc.secrets.set('a1', { type: 'oauth', provider: 'microsoft', accessToken: 'OLD', refreshToken: 'R', expiresAt: Date.now() - 1000 });
  const all = await Promise.all([svc._auth(cfg), svc._auth(cfg), svc._auth(cfg)]);
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(all.map(a => a.accessToken), ['NEW', 'NEW', 'NEW']);
  assert.strictEqual(svc.secrets.get('a1').refreshToken, 'R+', 'the new refresh token is saved for next time');
});

test('a sign-in left waiting can be opened again or cancelled', async () => {
  const opened = [];
  const control = {};
  const p = oauth.signIn('google', { clientId: 'id' }, async url => { opened.push(url); }, 60000, null, control);
  await new Promise(r => setTimeout(r, 50));
  assert.strictEqual(typeof control.reopen, 'function');
  await control.reopen();
  assert.strictEqual(opened.length, 2, 'the same sign-in page opens again');
  assert.strictEqual(opened[0], opened[1]);
  control.cancel();
  await assert.rejects(p, /cancelled/);
});
