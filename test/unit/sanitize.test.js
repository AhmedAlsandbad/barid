'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { sanitizeEmail, textToHtml } = require('../../src/main/sanitize');

test('scripts, iframes, forms and event handlers are removed', () => {
  const { html } = sanitizeEmail('<p onclick="x()">Hi</p><script>alert(1)</script><iframe src="https://e.vil"></iframe><form><input></form><a href="javascript:alert(1)">x</a>');
  assert.ok(html.includes('Hi'));
  for (const bad of ['<script', 'alert(1)</script', '<iframe', '<form', 'onclick', 'javascript:']) assert.ok(!html.includes(bad), bad);
});

test('remote pictures are counted and links open in a new window', () => {
  const r = sanitizeEmail('<img src="https://track.er/p.gif"><a href="https://ok.com">ok</a>');
  assert.strictEqual(r.remoteCount, 1);
  assert.match(r.html, /target="_blank"/);
});

test('inline cid: pictures are embedded', () => {
  const r = sanitizeEmail('<img src="cid:logo1">', [{ cid: 'logo1', contentType: 'image/png', content: Buffer.from('png') }]);
  assert.match(r.html, /src="data:image\/png;base64,/);
  assert.strictEqual(r.remoteCount, 0);
});

test('plain text becomes safe html with links', () => {
  const html = textToHtml('a <b> & https://x.com/y\nnext');
  assert.ok(html.includes('&lt;b&gt;'));
  assert.ok(html.includes('href="https://x.com/y"'));
});
