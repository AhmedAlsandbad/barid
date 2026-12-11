'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { detectProvider, guessCustom } = require('../../src/main/presets');
const { decodePreview, parseReferences } = require('../../src/main/account');
const { friendlyError } = require('../../src/main/service');

test('known providers are detected from the address', () => {
  assert.strictEqual(detectProvider('me@gmail.com').key, 'gmail');
  assert.strictEqual(detectProvider('me@hotmail.com').key, 'outlook');
  assert.strictEqual(detectProvider('me@icloud.com').key, 'icloud');
  assert.strictEqual(detectProvider('me@mycompany.ae'), null);
});

test('unknown domains get imap./smtp. guesses', () => {
  const g = guessCustom('me@shop.sa');
  assert.strictEqual(g.imap.host, 'imap.shop.sa');
  assert.strictEqual(g.smtp.host, 'smtp.shop.sa');
});

test('previews decode base64 and quoted-printable in any charset', () => {
  const b64 = Buffer.from('مرحبا بك في بريد').toString('base64');
  assert.strictEqual(decodePreview(b64, { encoding: 'base64', type: 'text/plain', parameters: { charset: 'utf-8' } }), 'مرحبا بك في بريد');
  assert.strictEqual(decodePreview('Caf=C3=A9 =\r\nopen', { encoding: 'quoted-printable', type: 'text/plain' }), 'Café open');
  assert.strictEqual(decodePreview('<style>p{}</style><p>Hi&nbsp;there</p>', { type: 'text/html' }), 'Hi there');
});

test('References header is split into message ids', () => {
  assert.deepStrictEqual(parseReferences('<a@x> <b@y>\r\n <c@z>'), ['a@x', 'b@y', 'c@z']);
});

test('sign-in errors read as plain words', () => {
  const e = Object.assign(new Error('Command failed'), { authenticationFailed: true });
  assert.match(friendlyError(e), /password|sign/i);
});
